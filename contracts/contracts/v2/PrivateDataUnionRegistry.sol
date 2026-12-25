// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PrivateDataUnionRegistry
/// @notice On-chain permissioned membership, buyer allowlist, single-use invite, and pause registry
///         for FTDP Private Data Unions bound to `FtdpAdminSplitter` or `FtdpERC20Splitter` clones.
///         Zero raw PII is ever stored on-chain; invite codes are committed strictly as keccak256 hashes.
contract PrivateDataUnionRegistry {
    uint8 public constant ROLE_MEMBER = 1;
    uint8 public constant ROLE_BUYER = 2;
    uint8 public constant ROLE_BOTH = 3;

    struct PrivateUnion {
        address admin;
        address pendingAdmin;
        address splitter;
        bytes32 policyHash;
        bool requireMemberApproval;
        bool requireBuyerApproval;
        bool paused;
        uint64 createdAt;
    }

    struct InviteRecord {
        uint8 role;
        uint64 expiresAt;
        bool used;
    }

    mapping(bytes32 => PrivateUnion) public unions;
    mapping(bytes32 => mapping(address => bool)) public approvedMembers;
    mapping(bytes32 => mapping(address => bool)) public approvedBuyers;
    mapping(bytes32 => mapping(bytes32 => InviteRecord)) public invites;

    event PrivateUnionRegistered(
        bytes32 indexed unionId,
        address indexed admin,
        address indexed splitter,
        bytes32 policyHash,
        bool requireMemberApproval,
        bool requireBuyerApproval
    );
    event MemberUpdated(bytes32 indexed unionId, address indexed member, bool approved);
    event BuyerUpdated(bytes32 indexed unionId, address indexed buyer, bool approved);
    event InviteCreated(bytes32 indexed unionId, bytes32 indexed inviteHash, uint8 role, uint64 expiresAt);
    event InviteAccepted(bytes32 indexed unionId, bytes32 indexed inviteHash, address indexed account, uint8 role);
    event InviteRevoked(bytes32 indexed unionId, bytes32 indexed inviteHash);
    event PolicyHashUpdated(bytes32 indexed unionId, bytes32 policyHash);
    event UnionPausedUpdated(bytes32 indexed unionId, bool paused);
    event UnionAdminTransferStarted(bytes32 indexed unionId, address indexed currentAdmin, address indexed pendingAdmin);
    event UnionAdminTransferCancelled(bytes32 indexed unionId, address indexed currentAdmin, address indexed cancelledPendingAdmin);
    event UnionAdminTransferred(bytes32 indexed unionId, address indexed previousAdmin, address indexed newAdmin);

    error ZeroAddress();
    error InvalidParams();
    error InvalidSplitter();
    error UnionAlreadyExists(bytes32 unionId);
    error UnionNotFound(bytes32 unionId);
    error NotUnionAdmin();
    error NotPendingUnionAdmin();
    error UnionPaused(bytes32 unionId);
    error InvalidInviteRole(uint8 role);
    error InviteAlreadyExists();
    error InviteNotFound();
    error InviteAlreadyUsed();
    error InviteExpired(uint64 expiresAt, uint256 nowTs);

    modifier onlyUnionAdmin(bytes32 unionId) {
        PrivateUnion storage u = unions[unionId];
        if (u.admin == address(0)) revert UnionNotFound(unionId);
        if (msg.sender != u.admin) revert NotUnionAdmin();
        _;
    }

    function predictUnionId(address creator, bytes32 salt) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(creator, salt));
    }

    /// @notice Register a permissioned Private Data Union whose unionId is bound to `(msg.sender, salt)`
    ///         to prevent front-running/squatting, and verify `splitter` is a deployed contract.
    function registerPrivateUnion(
        bytes32 salt,
        address splitter,
        bytes32 policyHash,
        bool requireMemberApproval,
        bool requireBuyerApproval
    ) external returns (bytes32 unionId) {
        if (salt == bytes32(0)) revert InvalidParams();
        if (splitter == address(0)) revert ZeroAddress();
        if (splitter.code.length == 0) revert InvalidSplitter();
        unionId = keccak256(abi.encodePacked(msg.sender, salt));
        if (unions[unionId].admin != address(0)) revert UnionAlreadyExists(unionId);

        unions[unionId] = PrivateUnion({
            admin: msg.sender,
            pendingAdmin: address(0),
            splitter: splitter,
            policyHash: policyHash,
            requireMemberApproval: requireMemberApproval,
            requireBuyerApproval: requireBuyerApproval,
            paused: false,
            createdAt: uint64(block.timestamp)
        });

        approvedMembers[unionId][msg.sender] = true;
        approvedBuyers[unionId][msg.sender] = true;

        emit PrivateUnionRegistered(
            unionId,
            msg.sender,
            splitter,
            policyHash,
            requireMemberApproval,
            requireBuyerApproval
        );
        emit MemberUpdated(unionId, msg.sender, true);
        emit BuyerUpdated(unionId, msg.sender, true);
    }

    function setMember(bytes32 unionId, address member, bool approved) external onlyUnionAdmin(unionId) {
        if (member == address(0)) revert ZeroAddress();
        approvedMembers[unionId][member] = approved;
        emit MemberUpdated(unionId, member, approved);
    }

    function setMembersBatch(
        bytes32 unionId,
        address[] calldata members,
        bool approved
    ) external onlyUnionAdmin(unionId) {
        for (uint256 i = 0; i < members.length; i++) {
            address member = members[i];
            if (member == address(0)) revert ZeroAddress();
            approvedMembers[unionId][member] = approved;
            emit MemberUpdated(unionId, member, approved);
        }
    }

    function setBuyer(bytes32 unionId, address buyer, bool approved) external onlyUnionAdmin(unionId) {
        if (buyer == address(0)) revert ZeroAddress();
        approvedBuyers[unionId][buyer] = approved;
        emit BuyerUpdated(unionId, buyer, approved);
    }

    function setBuyersBatch(
        bytes32 unionId,
        address[] calldata buyers,
        bool approved
    ) external onlyUnionAdmin(unionId) {
        for (uint256 i = 0; i < buyers.length; i++) {
            address buyer = buyers[i];
            if (buyer == address(0)) revert ZeroAddress();
            approvedBuyers[unionId][buyer] = approved;
            emit BuyerUpdated(unionId, buyer, approved);
        }
    }

    /// @notice Create a single-use, recipient-bound invite commitment.
    ///         `inviteHash = keccak256(abi.encode(unionId, recipient, inviteCode))`.
    function createInvite(
        bytes32 unionId,
        bytes32 inviteHash,
        uint8 role,
        uint64 expiresAt
    ) external onlyUnionAdmin(unionId) {
        if (inviteHash == bytes32(0) || expiresAt <= block.timestamp) revert InvalidParams();
        if (role != ROLE_MEMBER && role != ROLE_BUYER && role != ROLE_BOTH) revert InvalidInviteRole(role);
        if (invites[unionId][inviteHash].role != 0) revert InviteAlreadyExists();

        invites[unionId][inviteHash] = InviteRecord({
            role: role,
            expiresAt: expiresAt,
            used: false
        });
        emit InviteCreated(unionId, inviteHash, role, expiresAt);
    }

    /// @notice Revoke an unused single-use invite commitment.
    function revokeInvite(bytes32 unionId, bytes32 inviteHash) external onlyUnionAdmin(unionId) {
        InviteRecord storage rec = invites[unionId][inviteHash];
        if (rec.role == 0) revert InviteNotFound();
        if (rec.used) revert InviteAlreadyUsed();
        rec.used = true;
        emit InviteRevoked(unionId, inviteHash);
    }

    /// @notice Redeem a single-use recipient-bound invite code to gain approved member and/or buyer status.
    function acceptInvite(bytes32 unionId, string calldata inviteCode) external {
        PrivateUnion storage u = unions[unionId];
        if (u.admin == address(0)) revert UnionNotFound(unionId);
        if (u.paused) revert UnionPaused(unionId);

        bytes32 inviteHash = keccak256(abi.encode(unionId, msg.sender, inviteCode));
        InviteRecord storage rec = invites[unionId][inviteHash];
        if (rec.role == 0) revert InviteNotFound();
        if (rec.used) revert InviteAlreadyUsed();
        if (block.timestamp >= rec.expiresAt) revert InviteExpired(rec.expiresAt, block.timestamp);

        rec.used = true;

        if ((rec.role & ROLE_MEMBER) != 0) {
            approvedMembers[unionId][msg.sender] = true;
            emit MemberUpdated(unionId, msg.sender, true);
        }
        if ((rec.role & ROLE_BUYER) != 0) {
            approvedBuyers[unionId][msg.sender] = true;
            emit BuyerUpdated(unionId, msg.sender, true);
        }

        emit InviteAccepted(unionId, inviteHash, msg.sender, rec.role);
    }

    function setPolicyHash(bytes32 unionId, bytes32 policyHash) external onlyUnionAdmin(unionId) {
        unions[unionId].policyHash = policyHash;
        emit PolicyHashUpdated(unionId, policyHash);
    }

    function setPaused(bytes32 unionId, bool paused) external onlyUnionAdmin(unionId) {
        unions[unionId].paused = paused;
        emit UnionPausedUpdated(unionId, paused);
    }

    function transferUnionAdmin(bytes32 unionId, address newAdmin) external onlyUnionAdmin(unionId) {
        if (newAdmin == address(0)) revert ZeroAddress();
        unions[unionId].pendingAdmin = newAdmin;
        emit UnionAdminTransferStarted(unionId, msg.sender, newAdmin);
    }

    function cancelUnionAdminTransfer(bytes32 unionId) external onlyUnionAdmin(unionId) {
        address cancelled = unions[unionId].pendingAdmin;
        unions[unionId].pendingAdmin = address(0);
        emit UnionAdminTransferCancelled(unionId, msg.sender, cancelled);
    }

    function acceptUnionAdmin(bytes32 unionId) external {
        PrivateUnion storage u = unions[unionId];
        if (u.admin == address(0)) revert UnionNotFound(unionId);
        if (msg.sender != u.pendingAdmin) revert NotPendingUnionAdmin();

        address prev = u.admin;
        u.admin = msg.sender;
        u.pendingAdmin = address(0);
        approvedMembers[unionId][prev] = false;
        approvedBuyers[unionId][prev] = false;
        approvedMembers[unionId][msg.sender] = true;
        approvedBuyers[unionId][msg.sender] = true;

        emit MemberUpdated(unionId, prev, false);
        emit BuyerUpdated(unionId, prev, false);
        emit MemberUpdated(unionId, msg.sender, true);
        emit BuyerUpdated(unionId, msg.sender, true);
        emit UnionAdminTransferred(unionId, prev, msg.sender);
    }

    function canContribute(bytes32 unionId, address member) external view returns (bool) {
        PrivateUnion storage u = unions[unionId];
        if (u.admin == address(0) || u.paused) return false;
        if (!u.requireMemberApproval) return true;
        return approvedMembers[unionId][member];
    }

    function canQuery(bytes32 unionId, address buyer) external view returns (bool) {
        PrivateUnion storage u = unions[unionId];
        if (u.admin == address(0) || u.paused) return false;
        if (!u.requireBuyerApproval) return true;
        return approvedBuyers[unionId][buyer];
    }
}
