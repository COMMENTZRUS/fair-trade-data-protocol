// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../interfaces/IClientConfigManager.sol";
import "../interfaces/IAccessPermissions.sol";

/// @title ComputeToDataEscrow
/// @notice Modular v2 Compute-to-Data job escrow: AI labs & buyers lock payment against an active
///         FTDP AccessPermissions grant; authorized compute workers/TEEs execute over consented records
///         without exposing raw data, releasing payment directly to the Data Union MultiSplitter beneficiary.
/// @dev Trust boundary: settlement relies on `authorizedWorkers[msg.sender]` to attest `resultCidHash`
///      and `attestationHash` honestly. Negative-rebasing ERC-20 tokens are unsupported in escrow.
contract ComputeToDataEscrow is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum JobStatus {
        OPEN,
        COMPLETED,
        REFUNDED
    }

    struct ComputeJob {
        uint256 id;
        address buyer;
        bytes32 buyerDeploymentId;
        bytes32 grantorDeploymentId;
        bytes32 dataId;
        bytes32 algorithmHash;
        address paymentToken; // address(0) for native ETH, or ERC-20 (e.g. USDC)
        uint256 paymentAmount;
        address beneficiary; // Data Union MultiSplitter contract
        uint256 deadline;
        bytes32 resultCidHash;
        bytes32 attestationHash;
        JobStatus status;
    }

    IClientConfigManager public immutable clientConfig;
    IAccessPermissions public immutable accessPermissions;

    uint256 public nextJobId = 1;
    mapping(address => bool) public authorizedWorkers;
    mapping(bytes32 => address) public deploymentBeneficiaries;
    mapping(uint256 => ComputeJob) public jobs;
    mapping(address => uint256) public pendingNativeRefunds;

    event WorkerAuthorized(address indexed worker, bool authorized);
    event DeploymentBeneficiarySet(bytes32 indexed deploymentId, address indexed beneficiary);
    event JobSubmitted(
        uint256 indexed jobId,
        address indexed buyer,
        bytes32 indexed grantorDeploymentId,
        bytes32 dataId,
        bytes32 algorithmHash,
        address beneficiary,
        address paymentToken,
        uint256 paymentAmount,
        uint256 deadline
    );
    event JobCompleted(
        uint256 indexed jobId,
        address indexed worker,
        bytes32 resultCidHash,
        bytes32 attestationHash,
        address beneficiary,
        uint256 paidAmount
    );
    event JobRefunded(uint256 indexed jobId, address indexed buyer, uint256 refundedAmount);
    event NativeRefundCredited(address indexed recipient, uint256 amount);
    event NativeRefundClaimed(address indexed recipient, address indexed to, uint256 amount);

    error InvalidAddress();
    error InvalidParams();
    error JobExpired(uint256 jobId, uint256 deadline, uint256 currentTime);
    error Unauthorized();
    error NoActiveAccessGrant();
    error BeneficiaryNotConfigured(bytes32 deploymentId);
    error BeneficiaryMismatch(address provided, address registered);
    error FeeOnTransferNotSupported(uint256 expected, uint256 received);
    error JobNotOpen(uint256 jobId);
    error DeadlineNotReached(uint256 nowTs, uint256 deadline);
    error InsufficientNativePayment(uint256 required, uint256 provided);
    error NothingToClaim();
    error TransferFailed();

    constructor(address clientConfig_, address accessPermissions_, address initialOwner) Ownable(initialOwner) {
        if (clientConfig_ == address(0) || accessPermissions_ == address(0)) revert InvalidAddress();
        clientConfig = IClientConfigManager(clientConfig_);
        accessPermissions = IAccessPermissions(accessPermissions_);
    }

    function setAuthorizedWorker(address worker, bool authorized) external onlyOwner {
        if (worker == address(0)) revert InvalidAddress();
        authorizedWorkers[worker] = authorized;
        emit WorkerAuthorized(worker, authorized);
    }

    /// @notice Register the canonical payout beneficiary (Data Union MultiSplitter) for a grantor deployment.
    function setDeploymentBeneficiary(bytes32 deploymentId, address beneficiary) external {
        if (deploymentId == bytes32(0)) revert InvalidParams();
        if (beneficiary == address(0) || beneficiary == address(this)) revert InvalidAddress();
        bool isGrantorAdmin = clientConfig.hasRole(deploymentId, msg.sender, clientConfig.ROLE_ADMIN());
        if (!isGrantorAdmin && msg.sender != owner()) revert Unauthorized();

        deploymentBeneficiaries[deploymentId] = beneficiary;
        emit DeploymentBeneficiarySet(deploymentId, beneficiary);
    }

    function submitJob(
        bytes32 grantorDeploymentId,
        bytes32 dataId,
        bytes32 algorithmHash,
        address paymentToken,
        uint256 paymentAmount,
        address beneficiary,
        uint256 deadline
    ) external payable nonReentrant returns (uint256 jobId) {
        if (algorithmHash == bytes32(0) || paymentAmount == 0 || deadline <= block.timestamp) {
            revert InvalidParams();
        }

        address registeredBeneficiary = deploymentBeneficiaries[grantorDeploymentId];
        if (registeredBeneficiary == address(0)) revert BeneficiaryNotConfigured(grantorDeploymentId);
        address resolvedBeneficiary = beneficiary == address(0) ? registeredBeneficiary : beneficiary;
        if (resolvedBeneficiary != registeredBeneficiary) {
            revert BeneficiaryMismatch(resolvedBeneficiary, registeredBeneficiary);
        }

        bytes32 buyerDepId = _verifyBuyerGrant(grantorDeploymentId, dataId);

        // Lock payment in escrow (rejecting fee-on-transfer ERC-20 tokens via balance-delta check)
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

        jobId = nextJobId++;
        jobs[jobId] = ComputeJob({
            id: jobId,
            buyer: msg.sender,
            buyerDeploymentId: buyerDepId,
            grantorDeploymentId: grantorDeploymentId,
            dataId: dataId,
            algorithmHash: algorithmHash,
            paymentToken: paymentToken,
            paymentAmount: paymentAmount,
            beneficiary: resolvedBeneficiary,
            deadline: deadline,
            resultCidHash: bytes32(0),
            attestationHash: bytes32(0),
            status: JobStatus.OPEN
        });

        emit JobSubmitted(
            jobId,
            msg.sender,
            grantorDeploymentId,
            dataId,
            algorithmHash,
            resolvedBeneficiary,
            paymentToken,
            paymentAmount,
            deadline
        );
    }

    /// @notice Authorized compute worker / enclave attests an unexpired job result & releases funds to Data Union.
    function completeJob(
        uint256 jobId,
        bytes32 resultCidHash,
        bytes32 attestationHash
    ) external nonReentrant {
        ComputeJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != JobStatus.OPEN) revert JobNotOpen(jobId);
        if (block.timestamp >= job.deadline) revert JobExpired(jobId, job.deadline, block.timestamp);
        if (resultCidHash == bytes32(0) || attestationHash == bytes32(0)) revert InvalidParams();
        if (!authorizedWorkers[msg.sender]) revert Unauthorized();

        job.status = JobStatus.COMPLETED;
        job.resultCidHash = resultCidHash;
        job.attestationHash = attestationHash;

        _payout(job.paymentToken, job.beneficiary, job.paymentAmount);

        emit JobCompleted(jobId, msg.sender, resultCidHash, attestationHash, job.beneficiary, job.paymentAmount);
    }

    function refundExpiredJob(uint256 jobId) external nonReentrant {
        ComputeJob storage job = jobs[jobId];
        if (job.id == 0 || job.status != JobStatus.OPEN) revert JobNotOpen(jobId);
        if (block.timestamp < job.deadline) revert DeadlineNotReached(block.timestamp, job.deadline);

        job.status = JobStatus.REFUNDED;
        if (job.paymentToken == address(0)) {
            (bool ok, ) = payable(job.buyer).call{value: job.paymentAmount}("");
            if (!ok) {
                pendingNativeRefunds[job.buyer] += job.paymentAmount;
                emit NativeRefundCredited(job.buyer, job.paymentAmount);
            }
        } else {
            IERC20(job.paymentToken).safeTransfer(job.buyer, job.paymentAmount);
        }

        emit JobRefunded(jobId, job.buyer, job.paymentAmount);
    }

    /// @notice Claim a pending native ETH refund credited when a push refund reverted.
    function claimRefund() external nonReentrant {
        _claimRefundTo(payable(msg.sender));
    }

    /// @notice Claim a pending native ETH refund to a specified payable recipient
    ///         (for contract buyers that revert on `receive()`).
    function claimRefundTo(address payable recipient) external nonReentrant {
        if (recipient == address(0)) revert InvalidAddress();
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

    function _verifyBuyerGrant(
        bytes32 grantorDeploymentId,
        bytes32 dataId
    ) internal view returns (bytes32 buyerDepId) {
        buyerDepId = clientConfig.getDeploymentId(msg.sender);
        if (buyerDepId == bytes32(0)) revert Unauthorized();

        // Verify buyer holds an active AccessPermissions grant for this dataset (or wildcard)
        IAccessPermissions.PermissionGrant memory grant = accessPermissions.getPermissions(
            grantorDeploymentId,
            buyerDepId,
            dataId
        );
        if (grant.expires == 0 && dataId != bytes32(0)) {
            grant = accessPermissions.getPermissions(grantorDeploymentId, buyerDepId, bytes32(0));
        }
        if (grant.expires <= block.timestamp) revert NoActiveAccessGrant();

        uint256 neededRoles = grant.readRoles == 0 ? clientConfig.ROLE_READ() : grant.readRoles;
        if (!clientConfig.hasRole(buyerDepId, msg.sender, neededRoles)) revert Unauthorized();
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
