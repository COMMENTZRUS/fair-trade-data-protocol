// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title DataCleanRoomEscrow
/// @notice Multi-party enterprise Data Clean Room escrow enforcing role-based access,
///         approved algorithm allowlists, minimum k-anonymity cohort thresholds, and
///         automatic settlement into an FTDP `FtdpAdminSplitter` beneficiary.
///         Zero raw rows or PII are ever stored on-chain.
/// @dev Trust boundary: settlement relies on `authorizedWorkers[msg.sender]` to attest cohort sizes,
///      epsilon usage, and result hashes honestly. Negative-rebasing ERC-20 tokens are unsupported.
contract DataCleanRoomEscrow is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant ROLE_CONTRIBUTOR = 1;
    uint8 public constant ROLE_ANALYST = 2;
    uint8 public constant ROLE_AUDITOR = 4;
    uint8 public constant ALL_ROLES_MASK = ROLE_CONTRIBUTOR | ROLE_ANALYST | ROLE_AUDITOR;
    uint32 public constant MIN_ALLOWED_COHORT = 10;
    uint32 public constant MAX_ALLOWED_EPSILON_BPS = 100_000;

    enum RoomJobStatus {
        OPEN,
        COMPLETED,
        REFUNDED
    }

    struct CleanRoom {
        address admin;
        address pendingAdmin;
        address splitterBeneficiary;
        address paymentToken; // address(0) for native ETH, or ERC-20 (e.g. USDC)
        uint32 minCohortSize;
        uint32 maxEpsilonBps; // e.g. 50000 = 5.0 epsilon DP ceiling (0 = DP disabled)
        uint64 epsilonSpentBps;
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
        uint32 minCohortSize;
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
    mapping(address => uint256) public pendingNativeRefunds;

    event WorkerAuthorized(address indexed worker, bool authorized);
    event CleanRoomCreated(
        bytes32 indexed roomId,
        address indexed admin,
        address indexed splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint32 maxEpsilonBps,
        bytes32 policyHash
    );
    event ParticipantUpdated(bytes32 indexed roomId, address indexed participant, uint8 roleMask);
    event AlgorithmApprovalUpdated(bytes32 indexed roomId, bytes32 indexed algorithmHash, bool approved);
    event RoomActiveUpdated(bytes32 indexed roomId, bool active);
    event MinCohortSizeUpdated(bytes32 indexed roomId, uint32 minCohortSize);
    event RoomAdminTransferStarted(bytes32 indexed roomId, address indexed currentAdmin, address indexed pendingAdmin);
    event RoomAdminTransferCancelled(bytes32 indexed roomId, address indexed currentAdmin, address indexed cancelledPendingAdmin);
    event RoomAdminTransferred(bytes32 indexed roomId, address indexed previousAdmin, address indexed newAdmin);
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
        uint32 epsilonUsedBps,
        uint64 epsilonSpentBps,
        address beneficiary,
        uint256 paidAmount
    );
    event RoomJobRefunded(uint256 indexed jobId, bytes32 indexed roomId, address indexed analyst, uint256 refundedAmount);
    event NativeRefundCredited(address indexed recipient, uint256 amount);
    event NativeRefundClaimed(address indexed recipient, address indexed to, uint256 amount);

    error ZeroAddress();
    error InvalidParams();
    error InvalidSplitter();
    error InvalidRoleMask(uint8 roleMask);
    error RoomAlreadyExists(bytes32 roomId);
    error RoomNotFound(bytes32 roomId);
    error RoomInactive(bytes32 roomId);
    error Unauthorized();
    error NotPendingRoomAdmin();
    error CohortBelowMinimum(uint32 provided, uint32 minimum);
    error AlgorithmNotApproved(bytes32 roomId, bytes32 algorithmHash);
    error CohortTooSmall(uint32 cohortSize, uint32 minCohortSize);
    error EpsilonBudgetExceeded(uint64 attemptedTotal, uint32 maxEpsilonBps);
    error FeeOnTransferNotSupported(uint256 expected, uint256 received);
    error InsufficientNativePayment(uint256 required, uint256 provided);
    error JobNotOpen(uint256 jobId);
    error JobExpired(uint256 jobId, uint256 deadline, uint256 nowTs);
    error DeadlineNotReached(uint256 nowTs, uint256 deadline);
    error NothingToClaim();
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

    function predictRoomId(address creator, bytes32 salt) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(creator, salt));
    }

    /// @notice Create a clean room with on-chain differential privacy strictly required (`maxEpsilonBps > 0`).
    function createCleanRoomWithDP(
        bytes32 salt,
        address splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint32 maxEpsilonBps,
        bytes32 policyHash
    ) external returns (bytes32 roomId) {
        if (maxEpsilonBps == 0 || maxEpsilonBps > MAX_ALLOWED_EPSILON_BPS) revert InvalidParams();
        return _createCleanRoom(salt, splitterBeneficiary, paymentToken, minCohortSize, maxEpsilonBps, policyHash);
    }

    /// @notice Create a clean room. Setting `maxEpsilonBps = 0` explicitly disables on-chain DP budget checks;
    ///         use `createCleanRoomWithDP` to enforce a positive DP ceiling.
    function createCleanRoom(
        bytes32 salt,
        address splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint32 maxEpsilonBps,
        bytes32 policyHash
    ) external returns (bytes32 roomId) {
        return _createCleanRoom(salt, splitterBeneficiary, paymentToken, minCohortSize, maxEpsilonBps, policyHash);
    }

    function _createCleanRoom(
        bytes32 salt,
        address splitterBeneficiary,
        address paymentToken,
        uint32 minCohortSize,
        uint32 maxEpsilonBps,
        bytes32 policyHash
    ) internal returns (bytes32 roomId) {
        if (salt == bytes32(0)) revert InvalidParams();
        if (splitterBeneficiary == address(0)) revert ZeroAddress();
        if (splitterBeneficiary == address(this) || splitterBeneficiary.code.length == 0) revert InvalidSplitter();
        if (maxEpsilonBps > MAX_ALLOWED_EPSILON_BPS) revert InvalidParams();
        if (minCohortSize < MIN_ALLOWED_COHORT) {
            revert CohortBelowMinimum(minCohortSize, MIN_ALLOWED_COHORT);
        }
        roomId = keccak256(abi.encodePacked(msg.sender, salt));
        if (rooms[roomId].admin != address(0)) revert RoomAlreadyExists(roomId);

        rooms[roomId] = CleanRoom({
            admin: msg.sender,
            pendingAdmin: address(0),
            splitterBeneficiary: splitterBeneficiary,
            paymentToken: paymentToken,
            minCohortSize: minCohortSize,
            maxEpsilonBps: maxEpsilonBps,
            epsilonSpentBps: 0,
            policyHash: policyHash,
            active: true,
            createdAt: uint64(block.timestamp)
        });

        uint8 fullRole = ALL_ROLES_MASK;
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
        if ((roleMask & ALL_ROLES_MASK) != roleMask) revert InvalidRoleMask(roleMask);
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
            if ((roleMasks[i] & ALL_ROLES_MASK) != roleMasks[i]) revert InvalidRoleMask(roleMasks[i]);
            participantRoles[roomId][participant] = roleMasks[i];
            emit ParticipantUpdated(roomId, participant, roleMasks[i]);
        }
    }

    function transferRoomAdmin(bytes32 roomId, address newAdmin) external onlyRoomAdmin(roomId) {
        if (newAdmin == address(0)) revert ZeroAddress();
        rooms[roomId].pendingAdmin = newAdmin;
        emit RoomAdminTransferStarted(roomId, msg.sender, newAdmin);
    }

    function cancelRoomAdminTransfer(bytes32 roomId) external onlyRoomAdmin(roomId) {
        address cancelled = rooms[roomId].pendingAdmin;
        rooms[roomId].pendingAdmin = address(0);
        emit RoomAdminTransferCancelled(roomId, msg.sender, cancelled);
    }

    function acceptRoomAdmin(bytes32 roomId) external {
        CleanRoom storage room = rooms[roomId];
        if (room.admin == address(0)) revert RoomNotFound(roomId);
        if (msg.sender != room.pendingAdmin) revert NotPendingRoomAdmin();
        address prev = room.admin;
        room.admin = msg.sender;
        room.pendingAdmin = address(0);
        participantRoles[roomId][prev] = 0;
        participantRoles[roomId][msg.sender] = ALL_ROLES_MASK;
        emit ParticipantUpdated(roomId, prev, 0);
        emit ParticipantUpdated(roomId, msg.sender, ALL_ROLES_MASK);
        emit RoomAdminTransferred(roomId, prev, msg.sender);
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
            minCohortSize: room.minCohortSize,
            deadline: deadline,
            resultCidHash: bytes32(0),
            attestationHash: bytes32(0),
            cohortSize: 0,
            status: RoomJobStatus.OPEN
        });

        _lockPayment(room.paymentToken, paymentAmount);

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

    /// @notice Authorized compute worker settles an unexpired job after verifying k-anonymity
    ///         against the snapshotted `job.minCohortSize`, non-zero attestation hash, and DP budget,
    ///         transferring escrowed funds to the room splitter beneficiary.
    /// @dev    `approvedAlgorithms` is intentionally checked only at `submitRoomJob` time and is
    ///         not re-checked here, so in-flight jobs still settle if an algorithm is later
    ///         removed from the allowlist. To halt open-job settlement, call `setRoomActive(false)`
    ///         (allowing buyers to refund via `refundExpiredRoomJob` after deadline).
    function completeRoomJob(
        uint256 jobId,
        bytes32 resultCidHash,
        bytes32 attestationHash,
        uint32 cohortSize,
        uint32 epsilonUsedBps
    ) external nonReentrant {
        RoomJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != RoomJobStatus.OPEN) revert JobNotOpen(jobId);
        if (block.timestamp >= job.deadline) revert JobExpired(jobId, job.deadline, block.timestamp);
        if (resultCidHash == bytes32(0) || attestationHash == bytes32(0)) revert InvalidParams();

        if (!authorizedWorkers[msg.sender]) {
            revert Unauthorized();
        }
        if (cohortSize < job.minCohortSize) {
            revert CohortTooSmall(cohortSize, job.minCohortSize);
        }

        CleanRoom storage room = rooms[job.roomId];
        if (!room.active) revert RoomInactive(job.roomId);
        if (room.maxEpsilonBps > 0) {
            if (epsilonUsedBps == 0) revert InvalidParams();
            uint64 nextSpent = room.epsilonSpentBps + uint64(epsilonUsedBps);
            if (nextSpent > room.maxEpsilonBps) {
                revert EpsilonBudgetExceeded(nextSpent, room.maxEpsilonBps);
            }
            room.epsilonSpentBps = nextSpent;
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
            epsilonUsedBps,
            room.epsilonSpentBps,
            job.beneficiary,
            job.paymentAmount
        );
    }

    function refundExpiredRoomJob(uint256 jobId) external nonReentrant {
        RoomJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != RoomJobStatus.OPEN) revert JobNotOpen(jobId);
        if (block.timestamp < job.deadline) revert DeadlineNotReached(block.timestamp, job.deadline);

        job.status = RoomJobStatus.REFUNDED;
        if (job.paymentToken == address(0)) {
            (bool ok, ) = payable(job.analyst).call{value: job.paymentAmount}("");
            if (!ok) {
                pendingNativeRefunds[job.analyst] += job.paymentAmount;
                emit NativeRefundCredited(job.analyst, job.paymentAmount);
            }
        } else {
            IERC20(job.paymentToken).safeTransfer(job.analyst, job.paymentAmount);
        }

        emit RoomJobRefunded(jobId, job.roomId, job.analyst, job.paymentAmount);
    }

    /// @notice Claim a pending native ETH refund credited when a push refund reverted.
    function claimRefund() external nonReentrant {
        _claimRefundTo(payable(msg.sender));
    }

    /// @notice Claim a pending native ETH refund to a specified payable recipient
    ///         (for contract analysts that revert on `receive()`).
    function claimRefundTo(address payable recipient) external nonReentrant {
        if (recipient == address(0)) revert ZeroAddress();
        _claimRefundTo(recipient);
    }

    function _claimRefundTo(address payable recipient) internal {
        uint256 amount = pendingNativeRefunds[msg.sender];
        if (amount == 0) revert NothingToClaim();
        pendingNativeRefunds[msg.sender] = 0;
        (bool ok, ) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit NativeRefundClaimed(msg.sender, recipient, amount);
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
