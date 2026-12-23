// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title DataCleanRoomEscrow
/// @notice Multi-party enterprise Data Clean Room escrow enforcing role-based access,
///         approved algorithm allowlists, minimum k-anonymity cohort thresholds, and
///         automatic settlement into an FTDP `FtdpAdminSplitter` beneficiary.
///         Zero raw rows or PII are ever stored on-chain.
contract DataCleanRoomEscrow is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant ROLE_CONTRIBUTOR = 1;
    uint8 public constant ROLE_ANALYST = 2;
    uint8 public constant ROLE_AUDITOR = 4;
    uint32 public constant MIN_ALLOWED_COHORT = 10;

    enum RoomJobStatus {
        OPEN,
        COMPLETED,
        REFUNDED
    }

    struct CleanRoom {
        address admin;
        address splitterBeneficiary;
        address paymentToken; // address(0) for native ETH, or ERC-20 (e.g. USDC)
        uint32 minCohortSize;
        uint16 maxEpsilonBps; // e.g. 50000 = 5.0 epsilon DP ceiling (0 = DP disabled/unbounded)
        bytes32 policyHash;
        bool active;
        uint64 createdAt;
    }

    struct RoomJob {
        uint256 id;
        bytes32 roomId;
        address analyst;
        bytes32 algorithmHash;
        bytes32 queryParamsHash;
        address paymentToken;
        uint256 paymentAmount;
        address beneficiary;
        uint256 deadline;
        bytes32 resultCidHash;
        bytes32 attestationHash;
        uint32 cohortSize;
        RoomJobStatus status;
    }

    uint256 public nextJobId = 1;
    mapping(address => bool) public authorizedWorkers;
    mapping(bytes32 => CleanRoom) public rooms;
    mapping(bytes32 => mapping(address => uint8)) public participantRoles;
    mapping(bytes32 => mapping(bytes32 => bool)) public approvedAlgorithms;
    mapping(uint256 => RoomJob) public jobs;

    event WorkerAuthorized(address indexed worker, bool authorized);
    event CleanRoomCreated(
        bytes32 indexed roomId,
        address indexed admin,
        address indexed splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint16 maxEpsilonBps,
        bytes32 policyHash
    );
    event ParticipantUpdated(bytes32 indexed roomId, address indexed participant, uint8 roleMask);
    event AlgorithmApprovalUpdated(bytes32 indexed roomId, bytes32 indexed algorithmHash, bool approved);
    event RoomActiveUpdated(bytes32 indexed roomId, bool active);
    event MinCohortSizeUpdated(bytes32 indexed roomId, uint32 minCohortSize);
    event RoomJobSubmitted(
        uint256 indexed jobId,
        bytes32 indexed roomId,
        address indexed analyst,
        bytes32 algorithmHash,
        bytes32 queryParamsHash,
        address paymentToken,
        uint256 paymentAmount,
        uint256 deadline
    );
    event RoomJobCompleted(
        uint256 indexed jobId,
        bytes32 indexed roomId,
        address indexed worker,
        bytes32 resultCidHash,
        bytes32 attestationHash,
        uint32 cohortSize,
        address beneficiary,
        uint256 paidAmount
    );
    event RoomJobRefunded(uint256 indexed jobId, bytes32 indexed roomId, address indexed analyst, uint256 refundedAmount);

    error ZeroAddress();
    error InvalidParams();
    error RoomAlreadyExists(bytes32 roomId);
    error RoomNotFound(bytes32 roomId);
    error RoomInactive(bytes32 roomId);
    error Unauthorized();
    error CohortBelowMinimum(uint32 provided, uint32 minimum);
    error AlgorithmNotApproved(bytes32 roomId, bytes32 algorithmHash);
    error CohortTooSmall(uint32 cohortSize, uint32 minCohortSize);
    error FeeOnTransferNotSupported(uint256 expected, uint256 received);
    error InsufficientNativePayment(uint256 required, uint256 provided);
    error JobNotOpen(uint256 jobId);
    error DeadlineNotReached(uint256 nowTs, uint256 deadline);
    error TransferFailed();

    modifier onlyRoomAdmin(bytes32 roomId) {
        CleanRoom storage room = rooms[roomId];
        if (room.admin == address(0)) revert RoomNotFound(roomId);
        if (msg.sender != room.admin) revert Unauthorized();
        _;
    }

    constructor(address initialOwner) Ownable(initialOwner) {}

    function setAuthorizedWorker(address worker, bool authorized) external onlyOwner {
        if (worker == address(0)) revert ZeroAddress();
        authorizedWorkers[worker] = authorized;
        emit WorkerAuthorized(worker, authorized);
    }

    function createCleanRoom(
        bytes32 roomId,
        address splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint16 maxEpsilonBps,
        bytes32 policyHash
    ) external {
        if (roomId == bytes32(0)) revert InvalidParams();
        if (splitterBeneficiary == address(0)) revert ZeroAddress();
        if (rooms[roomId].admin != address(0)) revert RoomAlreadyExists(roomId);
        if (minCohortSize < MIN_ALLOWED_COHORT) {
            revert CohortBelowMinimum(minCohortSize, MIN_ALLOWED_COHORT);
        }

        rooms[roomId] = CleanRoom({
            admin: msg.sender,
            splitterBeneficiary: splitterBeneficiary,
            paymentToken: paymentToken,
            minCohortSize: minCohortSize,
            maxEpsilonBps: maxEpsilonBps,
            policyHash: policyHash,
            active: true,
            createdAt: uint64(block.timestamp)
        });

        uint8 fullRole = ROLE_CONTRIBUTOR | ROLE_ANALYST | ROLE_AUDITOR;
        participantRoles[roomId][msg.sender] = fullRole;

        emit CleanRoomCreated(
            roomId,
            msg.sender,
            splitterBeneficiary,
            paymentToken,
            minCohortSize,
            maxEpsilonBps,
            policyHash
        );
        emit ParticipantUpdated(roomId, msg.sender, fullRole);
    }

    function setParticipant(
        bytes32 roomId,
        address participant,
        uint8 roleMask
    ) external onlyRoomAdmin(roomId) {
        if (participant == address(0)) revert ZeroAddress();
        participantRoles[roomId][participant] = roleMask;
        emit ParticipantUpdated(roomId, participant, roleMask);
    }

    function setParticipantsBatch(
        bytes32 roomId,
        address[] calldata participants,
        uint8[] calldata roleMasks
    ) external onlyRoomAdmin(roomId) {
        if (participants.length != roleMasks.length) revert InvalidParams();
        for (uint256 i = 0; i < participants.length; i++) {
            address participant = participants[i];
            if (participant == address(0)) revert ZeroAddress();
            participantRoles[roomId][participant] = roleMasks[i];
            emit ParticipantUpdated(roomId, participant, roleMasks[i]);
        }
    }

    function setApprovedAlgorithm(
        bytes32 roomId,
        bytes32 algorithmHash,
        bool approved
    ) external onlyRoomAdmin(roomId) {
        if (algorithmHash == bytes32(0)) revert InvalidParams();
        approvedAlgorithms[roomId][algorithmHash] = approved;
        emit AlgorithmApprovalUpdated(roomId, algorithmHash, approved);
    }

    function setRoomActive(bytes32 roomId, bool active) external onlyRoomAdmin(roomId) {
        rooms[roomId].active = active;
        emit RoomActiveUpdated(roomId, active);
    }

    function updateMinCohortSize(bytes32 roomId, uint32 newMinCohortSize) external onlyRoomAdmin(roomId) {
        if (newMinCohortSize < MIN_ALLOWED_COHORT) {
            revert CohortBelowMinimum(newMinCohortSize, MIN_ALLOWED_COHORT);
        }
        rooms[roomId].minCohortSize = newMinCohortSize;
        emit MinCohortSizeUpdated(roomId, newMinCohortSize);
    }

    function hasRoomRole(bytes32 roomId, address account, uint8 roleBit) external view returns (bool) {
        return (participantRoles[roomId][account] & roleBit) == roleBit;
    }

    function submitRoomJob(
        bytes32 roomId,
        bytes32 algorithmHash,
        bytes32 queryParamsHash,
        uint256 paymentAmount,
        uint256 deadline
    ) external payable nonReentrant returns (uint256 jobId) {
        CleanRoom storage room = rooms[roomId];
        if (room.admin == address(0)) revert RoomNotFound(roomId);
        if (!room.active) revert RoomInactive(roomId);
        if ((participantRoles[roomId][msg.sender] & ROLE_ANALYST) == 0) revert Unauthorized();
        if (!approvedAlgorithms[roomId][algorithmHash]) {
            revert AlgorithmNotApproved(roomId, algorithmHash);
        }
        if (paymentAmount == 0 || deadline <= block.timestamp) revert InvalidParams();

        _lockPayment(room.paymentToken, paymentAmount);

        jobId = nextJobId++;
        jobs[jobId] = RoomJob({
            id: jobId,
            roomId: roomId,
            analyst: msg.sender,
            algorithmHash: algorithmHash,
            queryParamsHash: queryParamsHash,
            paymentToken: room.paymentToken,
            paymentAmount: paymentAmount,
            beneficiary: room.splitterBeneficiary,
            deadline: deadline,
            resultCidHash: bytes32(0),
            attestationHash: bytes32(0),
            cohortSize: 0,
            status: RoomJobStatus.OPEN
        });

        emit RoomJobSubmitted(
            jobId,
            roomId,
            msg.sender,
            algorithmHash,
            queryParamsHash,
            room.paymentToken,
            paymentAmount,
            deadline
        );
    }

    /// @notice Authorized compute worker, room admin, or contract owner settles a job after verifying
    ///         k-anonymity (`cohortSize >= room.minCohortSize`), transferring funds to the room splitter.
    function completeRoomJob(
        uint256 jobId,
        bytes32 resultCidHash,
        bytes32 attestationHash,
        uint32 cohortSize
    ) external nonReentrant {
        RoomJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != RoomJobStatus.OPEN) revert JobNotOpen(jobId);
        if (resultCidHash == bytes32(0)) revert InvalidParams();

        CleanRoom storage room = rooms[job.roomId];
        if (!authorizedWorkers[msg.sender] && msg.sender != room.admin && msg.sender != owner()) {
            revert Unauthorized();
        }
        if (cohortSize < room.minCohortSize) {
            revert CohortTooSmall(cohortSize, room.minCohortSize);
        }

        job.status = RoomJobStatus.COMPLETED;
        job.resultCidHash = resultCidHash;
        job.attestationHash = attestationHash;
        job.cohortSize = cohortSize;

        _payout(job.paymentToken, job.beneficiary, job.paymentAmount);

        emit RoomJobCompleted(
            jobId,
            job.roomId,
            msg.sender,
            resultCidHash,
            attestationHash,
            cohortSize,
            job.beneficiary,
            job.paymentAmount
        );
    }

    function refundExpiredRoomJob(uint256 jobId) external nonReentrant {
        RoomJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != RoomJobStatus.OPEN) revert JobNotOpen(jobId);
        if (block.timestamp < job.deadline) revert DeadlineNotReached(block.timestamp, job.deadline);

        job.status = RoomJobStatus.REFUNDED;
        _payout(job.paymentToken, job.analyst, job.paymentAmount);

        emit RoomJobRefunded(jobId, job.roomId, job.analyst, job.paymentAmount);
    }

    function _lockPayment(address paymentToken, uint256 paymentAmount) internal {
        if (paymentToken == address(0)) {
            if (msg.value < paymentAmount) revert InsufficientNativePayment(paymentAmount, msg.value);
            if (msg.value > paymentAmount) {
                (bool refundOk, ) = payable(msg.sender).call{value: msg.value - paymentAmount}("");
                if (!refundOk) revert TransferFailed();
            }
        } else {
            if (msg.value != 0) revert InvalidParams();
            uint256 balBefore = IERC20(paymentToken).balanceOf(address(this));
            IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), paymentAmount);
            uint256 received = IERC20(paymentToken).balanceOf(address(this)) - balBefore;
            if (received != paymentAmount) revert FeeOnTransferNotSupported(paymentAmount, received);
        }
    }

    function _payout(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok, ) = payable(to).call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
