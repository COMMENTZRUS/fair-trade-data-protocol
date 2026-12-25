// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @notice Test helper contract that reverts on direct ETH receive() to verify pull-refund fallback.
contract RevertingEthBuyer {
    error NoEthAccepted();

    receive() external payable {
        revert NoEthAccepted();
    }

    function approveToken(address token, address spender, uint256 amount) external {
        (bool ok, ) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, amount));
        require(ok, "approve failed");
    }

    function callTarget(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }
}

/// @notice Minimal ERC-1271 smart wallet test mock accepting signatures from `signer`.
contract MockERC1271Wallet is IERC1271 {
    address public immutable authorizedSigner;

    constructor(address signer_) {
        authorizedSigner = signer_;
    }

    function isValidSignature(bytes32, bytes memory signature) external view override returns (bytes4) {
        if (signature.length == 32 && abi.decode(signature, (address)) == authorizedSigner) {
            return IERC1271.isValidSignature.selector;
        }
        return bytes4(0xffffffff);
    }
}

/// @notice Minimal mock RISC Zero verifier for EVM unit tests.
contract MockRiscZeroVerifier {
    error InvalidProof();

    bytes32 public expectedSealHash;
    bytes32 public lastImageId;
    bytes32 public lastJournalDigest;

    constructor(bytes32 expectedSealHash_) {
        expectedSealHash = expectedSealHash_;
    }

    function verify(bytes calldata seal, bytes32 imageId, bytes32 journalDigest) external view {
        if (keccak256(seal) != expectedSealHash || imageId == bytes32(0) || journalDigest == bytes32(0)) {
            revert InvalidProof();
        }
    }
}
