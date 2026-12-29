// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title IRiscZeroVerifier
 * @notice Minimal RISC Zero Groth16/STARK verifier interface matching risc0-ethereum.
 */
interface IRiscZeroVerifier {
    function verify(bytes calldata seal, bytes32 imageId, bytes32 journalDigest) external view;
}

/**
 * @title IFtdpAdminSplitterControl
 * @notice Minimal interface for permissionless share updates and ownership lock on FtdpAdminSplitter.
 */
interface IFtdpAdminSplitterControl {
    struct HolderAndShares {
        address shareholder;
        uint256 shares;
    }

    function owner() external view returns (address);
    function pendingOwner() external view returns (address);
    function setSharesMulti(HolderAndShares[] calldata updates) external;
    function transferOwnership(address newOwner) external;
    function cancelOwnershipTransfer() external;
    function acceptOwnership() external;
}

/**
 * @title RiscZeroUnionSettlement
 * @notice Optional trustless EVM ZK settlement adapter for FTDP Data Unions.
 *
 *         Verifies RISC Zero proofs (`sha256(journalBytes) == journalDigest`) enforcing:
 *           - pinned `imageId`
 *           - matching `unionId`
 *           - `piiFields == 0`
 *           - strictly monotonic `epochId > lastProvenEpoch`
 *           - non-empty `chunksRoot` for Merkle-authenticated chunked share updates
 *
 *         Anyone may permissionlessly call `submitProvenEpoch` and `applyProvenSharesChunk`
 *         with valid proofs (no admin signer required). Once `acceptSplitterOwnership()` is
 *         called and the owner invokes irreversible `setZkEnforced(true)`, admin overrides on
 *         verifier, imageId, and splitter ownership are permanently retired.
 *
 * @dev    On-chain EVM proofs ABI-encode `SettlementJournal` and hash with `sha256` to match
 *         RISC Zero's `ReceiptClaim.journalDigest` (`sha256(journal)`), distinct from the
 *         camelCase JSON `UnionEpochJournal` used by `ftdp-node` and browser light nodes.
 *         Each epoch's `appliedChunkMask` is a `uint256` bitmask, capping share updates at
 *         256 chunks (`chunkIndex` in `0..=255`). Because `setZkEnforced(true)` is irreversible
 *         and this adapter exposes no splitter `onlyOwner` recovery or unallocated-fund
 *         passthrough, operators must complete any pending sweeps, releases, or non-split
 *         token recoveries before locking `zkEnforced = true`.
 */
contract RiscZeroUnionSettlement is ReentrancyGuard {
    struct SettlementJournal {
        string unionId;
        uint64 epochId;
        bytes32 consentRoot;
        bytes32 shareWeightsRoot;
        bytes32 revocationRoot;
        uint64 totalShareUnits;
        uint64 contributorCount;
        uint32 piiFields;
        bytes32 chunksRoot;
    }

    struct ProvenEpoch {
        bytes32 journalDigest;
        bytes32 consentRoot;
        bytes32 shareWeightsRoot;
        bytes32 revocationRoot;
        bytes32 chunksRoot;
        uint64 totalShareUnits;
        uint64 contributorCount;
        uint64 verifiedAt;
        uint256 appliedChunkMask;
        uint256 appliedChunkCount;
    }

    error ZeroAddress();
    error InvalidConfig();
    error NotOwner();
    error NotPendingOwner();
    error ZkEnforcementLocked();
    error InvalidJournalDigest();
    error UnionIdMismatch();
    error PiiForbidden();
    error StaleEpoch();
    error EmptyEpoch();
    error EpochNotProven();
    error ChunkOutOfRange();
    error ChunkAlreadyApplied();
    error InvalidChunkProof();
    error SplitterNotOwnedByAdapter();
    error PendingSplitterTransfer();
    error CannotDisableZkEnforcement();

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferCancelled(address indexed currentOwner, address indexed cancelledPendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event VerifierUpdated(address indexed previousVerifier, address indexed newVerifier);
    event ImageIdUpdated(bytes32 indexed previousImageId, bytes32 indexed newImageId);
    event ProvenEpochSubmitted(
        uint64 indexed epochId,
        bytes32 indexed journalDigest,
        bytes32 consentRoot,
        bytes32 shareWeightsRoot,
        bytes32 revocationRoot,
        bytes32 chunksRoot,
        uint64 contributorCount,
        uint64 totalShareUnits
    );
    event ProvenSharesChunkApplied(uint64 indexed epochId, uint256 indexed chunkIndex, uint256 updateCount);
    event ZkEnforcedLocked(address indexed splitter, bytes32 indexed imageId);

    string public unionId;
    bytes32 public immutable unionIdHash;
    IFtdpAdminSplitterControl public immutable splitter;

    address public owner;
    address public pendingOwner;
    IRiscZeroVerifier public verifier;
    bytes32 public imageId;
    bool public zkEnforced;
    uint64 public lastProvenEpoch;

    mapping(uint64 => ProvenEpoch) private _provenEpochs;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        string memory unionId_,
        address splitter_,
        address verifier_,
        bytes32 imageId_,
        address owner_
    ) {
        if (bytes(unionId_).length == 0 || imageId_ == bytes32(0)) revert InvalidConfig();
        if (splitter_ == address(0) || verifier_ == address(0) || owner_ == address(0)) revert ZeroAddress();

        unionId = unionId_;
        unionIdHash = keccak256(bytes(unionId_));
        splitter = IFtdpAdminSplitterControl(splitter_);
        verifier = IRiscZeroVerifier(verifier_);
        imageId = imageId_;
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    function provenEpoch(uint64 epochId) external view returns (ProvenEpoch memory) {
        return _provenEpochs[epochId];
    }

    function isChunkApplied(uint64 epochId, uint256 chunkIndex) external view returns (bool) {
        if (chunkIndex >= 256) return false;
        return (_provenEpochs[epochId].appliedChunkMask & (uint256(1) << chunkIndex)) != 0;
    }

    /**
     * @notice Permissionlessly submits a RISC Zero proof for a strictly newer zero-PII epoch.
     */
    function submitProvenEpoch(
        bytes calldata seal,
        bytes32 journalDigest,
        bytes calldata journalBytes
    ) external nonReentrant {
        if (sha256(journalBytes) != journalDigest) revert InvalidJournalDigest();

        verifier.verify(seal, imageId, journalDigest);

        SettlementJournal memory j = abi.decode(journalBytes, (SettlementJournal));
        if (keccak256(bytes(j.unionId)) != unionIdHash) revert UnionIdMismatch();
        if (j.piiFields != 0) revert PiiForbidden();
        if (j.epochId <= lastProvenEpoch) revert StaleEpoch();
        if (j.contributorCount == 0 || j.chunksRoot == bytes32(0)) revert EmptyEpoch();

        lastProvenEpoch = j.epochId;
        _provenEpochs[j.epochId] = ProvenEpoch({
            journalDigest: journalDigest,
            consentRoot: j.consentRoot,
            shareWeightsRoot: j.shareWeightsRoot,
            revocationRoot: j.revocationRoot,
            chunksRoot: j.chunksRoot,
            totalShareUnits: j.totalShareUnits,
            contributorCount: j.contributorCount,
            verifiedAt: uint64(block.timestamp),
            appliedChunkMask: 0,
            appliedChunkCount: 0
        });

        emit ProvenEpochSubmitted(
            j.epochId,
            journalDigest,
            j.consentRoot,
            j.shareWeightsRoot,
            j.revocationRoot,
            j.chunksRoot,
            j.contributorCount,
            j.totalShareUnits
        );
    }

    /**
     * @notice Permissionlessly applies one Merkle-authenticated share-update chunk to the splitter.
     *         Protected by a per-epoch 256-chunk replay bitmask (`chunkIndex` in `0..=255`).
     * @dev    Only chunks belonging to the latest proven epoch (`epochId == lastProvenEpoch`) may
     *         be applied; withheld chunks from superseded epochs revert with `StaleEpoch()`.
     */
    function applyProvenSharesChunk(
        uint64 epochId,
        uint256 chunkIndex,
        IFtdpAdminSplitterControl.HolderAndShares[] calldata updates,
        bytes32[] calldata merkleProof
    ) external nonReentrant {
        ProvenEpoch storage ep = _provenEpochs[epochId];
        if (ep.verifiedAt == 0) revert EpochNotProven();
        if (epochId != lastProvenEpoch) revert StaleEpoch();
        if (chunkIndex >= 256) revert ChunkOutOfRange();

        uint256 bit = uint256(1) << chunkIndex;
        if ((ep.appliedChunkMask & bit) != 0) revert ChunkAlreadyApplied();

        bytes32 leaf = computeChunkLeaf(epochId, chunkIndex, updates);
        if (!_verifySortedMerkleProof(merkleProof, ep.chunksRoot, leaf)) {
            revert InvalidChunkProof();
        }

        ep.appliedChunkMask |= bit;
        ep.appliedChunkCount += 1;
        splitter.setSharesMulti(updates);

        emit ProvenSharesChunkApplied(epochId, chunkIndex, updates.length);
    }

    function computeChunkLeaf(
        uint64 epochId,
        uint256 chunkIndex,
        IFtdpAdminSplitterControl.HolderAndShares[] calldata updates
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(bytes32("FTDP_SETTLEMENT_CHUNK_V1"), epochId, chunkIndex, updates));
    }

    function _verifySortedMerkleProof(
        bytes32[] calldata proof,
        bytes32 root,
        bytes32 leaf
    ) internal pure returns (bool) {
        bytes32 computed = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 sibling = proof[i];
            if (computed <= sibling) {
                computed = keccak256(abi.encodePacked(computed, sibling));
            } else {
                computed = keccak256(abi.encodePacked(sibling, computed));
            }
        }
        return computed == root;
    }

    function acceptSplitterOwnership() external onlyOwner {
        splitter.acceptOwnership();
    }

    function transferSplitterOwnership(address newSplitterOwner) external onlyOwner {
        if (zkEnforced) revert ZkEnforcementLocked();
        if (newSplitterOwner == address(0)) revert ZeroAddress();
        splitter.transferOwnership(newSplitterOwner);
    }

    function cancelSplitterOwnershipTransfer() external onlyOwner {
        if (zkEnforced) revert ZkEnforcementLocked();
        splitter.cancelOwnershipTransfer();
    }

    function setVerifier(address newVerifier) external onlyOwner {
        if (zkEnforced) revert ZkEnforcementLocked();
        if (newVerifier == address(0)) revert ZeroAddress();
        emit VerifierUpdated(address(verifier), newVerifier);
        verifier = IRiscZeroVerifier(newVerifier);
    }

    function setImageId(bytes32 newImageId) external onlyOwner {
        if (zkEnforced) revert ZkEnforcementLocked();
        if (newImageId == bytes32(0)) revert InvalidConfig();
        emit ImageIdUpdated(imageId, newImageId);
        imageId = newImageId;
    }

    /**
     * @notice Irreversibly locks this adapter to ZK-only settlement. Requires this adapter
     *         to already be the active owner of `splitter`.
     * @dev    Pre-lock operational checklist: locking permanently retires `FtdpAdminSplitter`
     *         `onlyOwner` recovery and unallocated-fund management functions (`sweepUnallocated`,
     *         `releaseUnallocated`, `recoverNonSplitToken`), because this adapter provides no
     *         admin passthrough. Complete those operations before calling `setZkEnforced(true)`.
     */
    function setZkEnforced(bool enabled) external onlyOwner {
        if (!enabled) revert CannotDisableZkEnforcement();
        if (zkEnforced) revert ZkEnforcementLocked();
        if (splitter.owner() != address(this)) revert SplitterNotOwnedByAdapter();
        if (splitter.pendingOwner() != address(0)) revert PendingSplitterTransfer();
        zkEnforced = true;
        emit ZkEnforcedLocked(address(splitter), imageId);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function cancelOwnershipTransfer() external onlyOwner {
        address cancelled = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferCancelled(owner, cancelled);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        address oldOwner = owner;
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferred(oldOwner, owner);
    }
}
