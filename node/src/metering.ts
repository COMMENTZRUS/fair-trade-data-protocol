import { ethers } from "ethers";
import {
  DataUnionRecord,
  HolderShareUpdate,
  isValidSolanaPubkey,
  SolanaShareUpdate,
} from "@ftdp/sdk";
import { FtdpStore } from "./store";
import { isConsentRevoked } from "./agentic/forceRevoke";

export interface UnionMeteringOutput {
  totalConsentedRecords: number;
  evmUpdates: HolderShareUpdate[];
  solanaUpdates: SolanaShareUpdate[];
}

/**
 * Shared deterministic Data Union metering engine consumed by both
 * `POST /api/v1/unions/:id/meter` and `DualChainMeteringWorker`.
 *
 * Credits explicit per-record `contributorWallet` / `contributorSolanaWallet`, and
 * falls back to the publisher deployment's configured `payoutWallet` in B2B mode
 * when no per-visitor contributor wallet is present on the record.
 */
export function meterUnionContributions(
  store: FtdpStore,
  union: DataUnionRecord,
  options: { requiredFlags: bigint; weightPerRecord: bigint }
): UnionMeteringOutput {
  const { requiredFlags, weightPerRecord } = options;
  const evmTally = new Map<string, bigint>();
  const solTally = new Map<string, bigint>();
  let totalConsentedRecords = 0;

  for (const depId of union.deploymentIds) {
    const dep = store.state.deployments[depId];
    const recs = store.state.anonRecords[depId] || [];
    const flagsByUid = store.state.userFlags[depId] || {};

    for (const rec of recs) {
      if (isConsentRevoked(store, { unionId: union.id, uidHash: rec.meta.uidHash })) continue;
      const activeFlags = BigInt(flagsByUid[rec.meta.uidHash.toLowerCase()] || rec.flags);
      if ((activeFlags & requiredFlags) !== requiredFlags) continue;

      let counted = false;
      const evmWallet = rec.anon.contributorWallet;
      if (typeof evmWallet === "string" && ethers.isAddress(evmWallet)) {
        const normalized = ethers.getAddress(evmWallet);
        evmTally.set(normalized, (evmTally.get(normalized) || 0n) + weightPerRecord);
        counted = true;
      }

      const solWallet = rec.anon.contributorSolanaWallet;
      if (typeof solWallet === "string" && isValidSolanaPubkey(solWallet)) {
        solTally.set(solWallet, (solTally.get(solWallet) || 0n) + weightPerRecord);
        counted = true;
      }

      // B2B publisher payout fallback when no per-visitor wallet is attached
      if (!counted && dep?.payoutWallet) {
        if (dep.payoutRail === "ethereum-usdc" && ethers.isAddress(dep.payoutWallet)) {
          const normalized = ethers.getAddress(dep.payoutWallet);
          evmTally.set(normalized, (evmTally.get(normalized) || 0n) + weightPerRecord);
          counted = true;
        } else if (isValidSolanaPubkey(dep.payoutWallet)) {
          solTally.set(dep.payoutWallet, (solTally.get(dep.payoutWallet) || 0n) + weightPerRecord);
          counted = true;
        }
      }

      if (counted) totalConsentedRecords += 1;
    }
  }

  const evmUpdates: HolderShareUpdate[] = Array.from(evmTally.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([shareholder, shares]) => ({ shareholder, shares }));

  const solanaUpdates: SolanaShareUpdate[] = Array.from(solTally.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([shareholder, shares]) => ({ shareholder, shares: shares.toString() }));

  return {
    totalConsentedRecords,
    evmUpdates,
    solanaUpdates,
  };
}
