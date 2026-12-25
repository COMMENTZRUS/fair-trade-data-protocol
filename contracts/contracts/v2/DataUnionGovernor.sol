// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/governance/Governor.sol";
import "@openzeppelin/contracts/governance/extensions/GovernorSettings.sol";
import "@openzeppelin/contracts/governance/extensions/GovernorCountingSimple.sol";
import "@openzeppelin/contracts/governance/extensions/GovernorVotes.sol";
import "@openzeppelin/contracts/governance/extensions/GovernorVotesQuorumFraction.sol";

/// @title DataUnionGovernor
/// @notice OpenZeppelin v5 Governor wired directly to `VotesSplitterShare` (or `FtdToken`)
///         enabling Data Union members to govern pricing, buyers, and union splits on-chain.
/// @dev For high-value production DAOs, attach a `TimelockController` (`GovernorTimelockControl`)
///      and renounce or transfer `VotesSplitterShare.minter` to the DAO/timelock.
contract DataUnionGovernor is
    Governor,
    GovernorSettings,
    GovernorCountingSimple,
    GovernorVotes,
    GovernorVotesQuorumFraction
{
    error InvalidGovernanceParam();

    constructor(
        string memory name_,
        IVotes votingToken_,
        uint48 votingDelay_,
        uint32 votingPeriod_,
        uint256 proposalThreshold_,
        uint256 quorumPercent_
    )
        Governor(name_)
        GovernorSettings(votingDelay_, votingPeriod_, proposalThreshold_)
        GovernorVotes(votingToken_)
        GovernorVotesQuorumFraction(quorumPercent_)
    {
        if (votingDelay_ < 1 || votingPeriod_ < 1 || quorumPercent_ == 0 || quorumPercent_ > 100) {
            revert InvalidGovernanceParam();
        }
    }

    function votingDelay() public view override(Governor, GovernorSettings) returns (uint256) {
        return super.votingDelay();
    }

    function votingPeriod() public view override(Governor, GovernorSettings) returns (uint256) {
        return super.votingPeriod();
    }

    function quorum(uint256 blockNumber) public view override(Governor, GovernorVotesQuorumFraction) returns (uint256) {
        return super.quorum(blockNumber);
    }

    function proposalThreshold() public view override(Governor, GovernorSettings) returns (uint256) {
        return super.proposalThreshold();
    }
}
