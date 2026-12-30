import { ethers } from "ethers";
import {
  DataUnionRecord,
  HolderShareUpdate,
  isValidSolanaPubkey,
  SolanaShareUpdate,
} from "@ftdp/sdk";
import { FtdpStore } from "./store";
import { isConsentRevoked } from "./agentic/forceRevoke";
import { scanForRawPii } from "./agentic/piiGuard";
import { ensureAgenticState } from "./agentic/agenticStore";

export interface ProportionalShareEntry {
  shareholder: string;
  rail: "solana-usdc" | "ethereum-usdc";
  recordsContributed: number;
  shares: string;
  shareBps: number;
  sharePct: number;
}

export interface UnionMeteringOutput {
  totalConsentedRecords: number;
  totalShares: string;
  contributorCount: number;
  shareTable: ProportionalShareEntry[];
  evmUpdates: HolderShareUpdate[];
  solanaUpdates: SolanaShareUpdate[];
}

/**
 * Shared deterministic Data Union metering engine consumed by `POST /api/v1/unions/:id/meter`,
 * `DualChainMeteringWorker`, `computeLiveUnionJournal` (RISC Zero `shareWeightsRoot`), and
 * `DailyEpochSnapshotWorker`.
 *
 * Unifies:
 *   A. Website snippet `anonRecords` from enrolled deployments
 *   B. Direct B2B publisher API signals (`ag.publisherSignalCounts[union.id]`)
 *
 * Excludes revoked contributors and consumer Living History slugs (`b2b-node:*`, `passport:*`)
 * so 100% of MultiSplitter contributor shares go proportionally to verified B2B websites.
 */
function applyMeteringTallyHelper(
  store: FtdpStore,
  union: DataUnionRecord,
  options: { requiredFlags: bigint; weightPerRecord: bigint; maxShareBpsPerDeployment?: number }
) {
  const { requiredFlags, weightPerRecord } = options;
  const envCapRaw = Number(process.env.FTDP_MAX_SHARE_BPS_PER_DEPLOYMENT || "");
  const effectiveMaxShareBps =
    options.maxShareBpsPerDeployment !== undefined
      ? options.maxShareBpsPerDeployment
      : Number.isFinite(envCapRaw) && envCapRaw >= 1 && envCapRaw <= 10_000
        ? Math.floor(envCapRaw)
        : undefined;
  const evmTally = new Map<string, bigint>();
  const solTally = new Map<string, bigint>();
  const evmRecords = new Map<string, number>();
  const solRecords = new Map<string, number>();
  let totalConsentedRecords = 0;

  const isDeploymentDomainVerified = (depId: string): boolean => {
    const dep = store.state.deployments[depId] as
      | (typeof store.state.deployments[string] & { payoutRequiresDomainVerification?: boolean })
      | undefined;
    if (!dep?.payoutRequiresDomainVerification) return true;
    const doms = store.state.domains?.[depId] || [];
    return doms.some((d) => d?.verified === true);
  };

  const creditEvm = (addr: string, weight: bigint, recCount: number) => {
    const normalized = ethers.getAddress(addr);
    evmTally.set(normalized, (evmTally.get(normalized) || 0n) + weight);
    evmRecords.set(normalized, (evmRecords.get(normalized) || 0) + recCount);
  };
  const creditSol = (addr: string, weight: bigint, recCount: number) => {
    solTally.set(addr, (solTally.get(addr) || 0n) + weight);
    solRecords.set(addr, (solRecords.get(addr) || 0) + recCount);
  };

  const creditFromTally = (
    depId: string,
    uidHash: string,
    contributorEvm: string | null,
    contributorSol: string | null,
    recFlags: string,
    recCount: number
  ) => {
    if (recCount <= 0) return;
    if (isConsentRevoked(store, { unionId: union.id, uidHash })) return;
    const flagsByUid = store.state.userFlags[depId] || {};
    const activeFlags = BigInt(flagsByUid[uidHash.toLowerCase()] || recFlags);
    if ((activeFlags & requiredFlags) !== requiredFlags) return;
    const weight = weightPerRecord * BigInt(recCount);
    const dep = store.state.deployments[depId];

    let counted = false;
    if (contributorEvm && ethers.isAddress(contributorEvm)) {
      creditEvm(contributorEvm, weight, recCount);
      counted = true;
    }
    if (contributorSol && isValidSolanaPubkey(contributorSol)) {
      creditSol(contributorSol, weight, recCount);
      counted = true;
    }
    if (!counted && dep?.payoutWallet) {
      if (dep.payoutRail === "ethereum-usdc" && ethers.isAddress(dep.payoutWallet)) {
        creditEvm(dep.payoutWallet, weight, recCount);
        counted = true;
      } else if (isValidSolanaPubkey(dep.payoutWallet)) {
        creditSol(dep.payoutWallet, weight, recCount);
        counted = true;
      }
    }
    if (counted) totalConsentedRecords += recCount;
  };

  const finalize = (): UnionMeteringOutput => {
    const ag = ensureAgenticState(store);
    const directCounts = ag.publisherSignalCounts[union.id];
    if (directCounts && Object.keys(directCounts).length > 0) {
      const pubLookup = new Map<string, { wallet: string; rail: "solana-usdc" | "ethereum-usdc" }>();
      for (const depId of union.deploymentIds) {
        const dep = store.state.deployments[depId];
        if (!dep?.payoutWallet) continue;
        if (!isDeploymentDomainVerified(depId)) continue;
        const isEvm = dep.payoutRail === "ethereum-usdc" && ethers.isAddress(dep.payoutWallet);
        const isSol = !isEvm && isValidSolanaPubkey(dep.payoutWallet);
        if (!isEvm && !isSol) continue;
        const target = {
          wallet: isEvm ? ethers.getAddress(dep.payoutWallet) : dep.payoutWallet,
          rail: (isEvm ? "ethereum-usdc" : "solana-usdc") as "solana-usdc" | "ethereum-usdc",
        };
        pubLookup.set(dep.id.toLowerCase(), target);
        pubLookup.set(dep.payoutWallet.trim().toLowerCase(), target);
        for (const domRec of store.state.domains?.[dep.id] || []) {
          if (!domRec?.verified || !domRec?.domain) continue;
          const cleanDom = domRec.domain.trim().toLowerCase().replace(/^www\./, "");
          if (cleanDom) {
            pubLookup.set(cleanDom, target);
            pubLookup.set(`www.${cleanDom}`, target);
          }
        }
      }

      for (const [rawPubId, rawCnt] of Object.entries(directCounts)) {
        const count = Math.floor(Number(rawCnt || 0));
        if (!Number.isFinite(count) || count <= 0) continue;
        const pubLower = rawPubId.trim().toLowerCase();
        if (pubLower.startsWith("b2b-node:") || pubLower.startsWith("passport:")) continue;
        if (isConsentRevoked(store, { unionId: union.id, uidHash: rawPubId })) continue;

        const resolved = pubLookup.get(pubLower);
        const weight = BigInt(count) * weightPerRecord;
        if (resolved) {
          if (resolved.rail === "ethereum-usdc") creditEvm(resolved.wallet, weight, count);
          else creditSol(resolved.wallet, weight, count);
          totalConsentedRecords += count;
        } else if (ethers.isAddress(rawPubId.trim())) {
          creditEvm(rawPubId.trim(), weight, count);
          totalConsentedRecords += count;
        } else if (isValidSolanaPubkey(rawPubId.trim())) {
          creditSol(rawPubId.trim(), weight, count);
          totalConsentedRecords += count;
        }
      }
    }

    const allEntries: Array<{ key: string; rail: "evm" | "sol"; shares: bigint }> = [
      ...Array.from(evmTally.entries()).map(([key, shares]) => ({ key, rail: "evm" as const, shares })),
      ...Array.from(solTally.entries()).map(([key, shares]) => ({ key, rail: "sol" as const, shares })),
    ];
    if (effectiveMaxShareBps && effectiveMaxShareBps < 10_000 && allEntries.length >= 2) {
      let rawTotal = 0n;
      for (const e of allEntries) rawTotal += e.shares;
      const maxSingle = (rawTotal * BigInt(effectiveMaxShareBps)) / 10_000n;
      if (maxSingle > 0n) {
        for (const e of allEntries) {
          if (e.shares > maxSingle) {
            if (e.rail === "evm") evmTally.set(e.key, maxSingle);
            else solTally.set(e.key, maxSingle);
          }
        }
      }
    }

    const evmUpdates: HolderShareUpdate[] = Array.from(evmTally.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([shareholder, shares]) => ({ shareholder, shares }));
    const solanaUpdates: SolanaShareUpdate[] = Array.from(solTally.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([shareholder, shares]) => ({ shareholder, shares: shares.toString() }));

    let totalSharesBig = 0n;
    for (const s of evmTally.values()) totalSharesBig += s;
    for (const s of solTally.values()) totalSharesBig += s;

    const shareTable: ProportionalShareEntry[] = [];
    for (const u of evmUpdates) {
      const bps = totalSharesBig > 0n ? Number((u.shares * 10_000n) / totalSharesBig) : 0;
      const pct = totalSharesBig > 0n ? Number((u.shares * 1_000_000n) / totalSharesBig) / 10_000 : 0;
      shareTable.push({
        shareholder: u.shareholder,
        rail: "ethereum-usdc",
        recordsContributed: evmRecords.get(u.shareholder) || 0,
        shares: u.shares.toString(),
        shareBps: bps,
        sharePct: pct,
      });
    }
    for (const u of solanaUpdates) {
      const sBig = BigInt(u.shares);
      const bps = totalSharesBig > 0n ? Number((sBig * 10_000n) / totalSharesBig) : 0;
      const pct = totalSharesBig > 0n ? Number((sBig * 1_000_000n) / totalSharesBig) / 10_000 : 0;
      shareTable.push({
        shareholder: u.shareholder,
        rail: "solana-usdc",
        recordsContributed: solRecords.get(u.shareholder) || 0,
        shares: u.shares,
        shareBps: bps,
        sharePct: pct,
      });
    }
    shareTable.sort((a, b) => {
      const diff = BigInt(b.shares) - BigInt(a.shares);
      if (diff !== 0n) return diff > 0n ? 1 : -1;
      return a.shareholder < b.shareholder ? -1 : a.shareholder > b.shareholder ? 1 : 0;
    });

    return {
      totalConsentedRecords,
      totalShares: totalSharesBig.toString(),
      contributorCount: shareTable.length,
      shareTable,
      evmUpdates,
      solanaUpdates,
    };
  };

  return { isDeploymentDomainVerified, creditFromTally, finalize };
}

export async function meterUnionContributionsAsync(
  store: FtdpStore,
  union: DataUnionRecord,
  options: { requiredFlags: bigint; weightPerRecord: bigint; maxShareBpsPerDeployment?: number }
): Promise<UnionMeteringOutput> {
  const { isDeploymentDomainVerified, creditFromTally, finalize } = applyMeteringTallyHelper(store, union, options);
  for (const depId of union.deploymentIds) {
    if (!isDeploymentDomainVerified(depId)) continue;
    const sqlTallies = await store.queryMeteringTalliesAsync(depId);
    if (sqlTallies !== null) {
      for (const row of sqlTallies) {
        creditFromTally(depId, row.uidHash, row.contributorEvm, row.contributorSol, row.flags, row.count);
      }
      continue;
    }
    for await (const chunk of store.iterateAnonRecordsAsync(depId, { batchSize: 1000 })) {
      for (const rec of chunk) {
        if (isConsentRevoked(store, { unionId: union.id, uidHash: rec.meta.uidHash })) continue;
        const anonForPiiScan: Record<string, unknown> = { ...rec.anon };
        if (typeof anonForPiiScan.contributorWallet === "string" && ethers.isAddress(anonForPiiScan.contributorWallet)) {
          delete anonForPiiScan.contributorWallet;
        }
        if (
          typeof anonForPiiScan.contributorSolanaWallet === "string" &&
          isValidSolanaPubkey(anonForPiiScan.contributorSolanaWallet)
        ) {
          delete anonForPiiScan.contributorSolanaWallet;
        }
        if (scanForRawPii(anonForPiiScan, `meter.${union.id}.anon`)) continue;
        const evmWallet = typeof rec.anon.contributorWallet === "string" ? rec.anon.contributorWallet : null;
        const solWallet = typeof rec.anon.contributorSolanaWallet === "string" ? rec.anon.contributorSolanaWallet : null;
        creditFromTally(depId, rec.meta.uidHash, evmWallet, solWallet, rec.flags, 1);
      }
    }
  }
  return finalize();
}

export function meterUnionContributions(
  store: FtdpStore,
  union: DataUnionRecord,
  options: { requiredFlags: bigint; weightPerRecord: bigint; maxShareBpsPerDeployment?: number }
): UnionMeteringOutput {
  const { requiredFlags, weightPerRecord } = options;
  const envCapRaw = Number(process.env.FTDP_MAX_SHARE_BPS_PER_DEPLOYMENT || "");
  const effectiveMaxShareBps =
    options.maxShareBpsPerDeployment !== undefined
      ? options.maxShareBpsPerDeployment
      : Number.isFinite(envCapRaw) && envCapRaw >= 1 && envCapRaw <= 10_000
        ? Math.floor(envCapRaw)
        : undefined;
  const evmTally = new Map<string, bigint>();
  const solTally = new Map<string, bigint>();
  const evmRecords = new Map<string, number>();
  const solRecords = new Map<string, number>();
  let totalConsentedRecords = 0;

  const isDeploymentDomainVerified = (depId: string): boolean => {
    const dep = store.state.deployments[depId] as
      | (typeof store.state.deployments[string] & { payoutRequiresDomainVerification?: boolean })
      | undefined;
    if (!dep?.payoutRequiresDomainVerification) return true;
    const doms = store.state.domains?.[depId] || [];
    return doms.some((d) => d?.verified === true);
  };

  const creditEvm = (addr: string, weight: bigint, recCount: number) => {
    const normalized = ethers.getAddress(addr);
    evmTally.set(normalized, (evmTally.get(normalized) || 0n) + weight);
    evmRecords.set(normalized, (evmRecords.get(normalized) || 0) + recCount);
  };
  const creditSol = (addr: string, weight: bigint, recCount: number) => {
    solTally.set(addr, (solTally.get(addr) || 0n) + weight);
    solRecords.set(addr, (solRecords.get(addr) || 0) + recCount);
  };

  // Source A: Website snippet `anonRecords` across enrolled deployments
  // On SQL backends (SQLite/Postgres/DefraDB), use pre-indexed SQL GROUP BY tallies (`pii_clean = 1`) instead of hydrating rows or re-running regex scans.
  for (const depId of union.deploymentIds) {
    const dep = store.state.deployments[depId];
    // Self-enrolled deployments must complete DNS domain verification before receiving union payout credit
    if (!isDeploymentDomainVerified(depId)) continue;
    const flagsByUid = store.state.userFlags[depId] || {};

    const creditFromTally = (
      uidHash: string,
      contributorEvm: string | null,
      contributorSol: string | null,
      recFlags: string,
      recCount: number
    ) => {
      if (recCount <= 0) return;
      if (isConsentRevoked(store, { unionId: union.id, uidHash })) return;
      const activeFlags = BigInt(flagsByUid[uidHash.toLowerCase()] || recFlags);
      if ((activeFlags & requiredFlags) !== requiredFlags) return;
      const weight = weightPerRecord * BigInt(recCount);

      let counted = false;
      if (contributorEvm && ethers.isAddress(contributorEvm)) {
        creditEvm(contributorEvm, weight, recCount);
        counted = true;
      }
      if (contributorSol && isValidSolanaPubkey(contributorSol)) {
        creditSol(contributorSol, weight, recCount);
        counted = true;
      }
      // B2B publisher payout fallback when no per-visitor wallet is attached
      if (!counted && dep?.payoutWallet) {
        if (dep.payoutRail === "ethereum-usdc" && ethers.isAddress(dep.payoutWallet)) {
          creditEvm(dep.payoutWallet, weight, recCount);
          counted = true;
        } else if (isValidSolanaPubkey(dep.payoutWallet)) {
          creditSol(dep.payoutWallet, weight, recCount);
          counted = true;
        }
      }
      if (counted) totalConsentedRecords += recCount;
    };

    const sqlTallies = store.queryMeteringTallies(depId);
    if (sqlTallies !== null) {
      for (const row of sqlTallies) {
        creditFromTally(row.uidHash, row.contributorEvm, row.contributorSol, row.flags, row.count);
      }
      continue;
    }

    for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
      for (const rec of chunk) {
        if (isConsentRevoked(store, { unionId: union.id, uidHash: rec.meta.uidHash })) continue;
        const anonForPiiScan: Record<string, unknown> = { ...rec.anon };
        if (typeof anonForPiiScan.contributorWallet === "string" && ethers.isAddress(anonForPiiScan.contributorWallet)) {
          delete anonForPiiScan.contributorWallet;
        }
        if (
          typeof anonForPiiScan.contributorSolanaWallet === "string" &&
          isValidSolanaPubkey(anonForPiiScan.contributorSolanaWallet)
        ) {
          delete anonForPiiScan.contributorSolanaWallet;
        }
        if (scanForRawPii(anonForPiiScan, `meter.${union.id}.anon`)) continue;
        const evmWallet = typeof rec.anon.contributorWallet === "string" ? rec.anon.contributorWallet : null;
        const solWallet = typeof rec.anon.contributorSolanaWallet === "string" ? rec.anon.contributorSolanaWallet : null;
        creditFromTally(rec.meta.uidHash, evmWallet, solWallet, rec.flags, 1);
      }
    }
  }

  // Source B: Direct B2B publisher API signals (`POST /v1/unions/:id/signals`)
  const ag = ensureAgenticState(store);
  const directCounts = ag.publisherSignalCounts[union.id];
  if (directCounts && Object.keys(directCounts).length > 0) {
    const pubLookup = new Map<string, { wallet: string; rail: "solana-usdc" | "ethereum-usdc" }>();
    const registerDeployment = (depId: string) => {
      const dep = store.state.deployments[depId];
      if (!dep?.payoutWallet) return;
      if (!isDeploymentDomainVerified(depId)) return;
      const isEvm = dep.payoutRail === "ethereum-usdc" && ethers.isAddress(dep.payoutWallet);
      const isSol = !isEvm && isValidSolanaPubkey(dep.payoutWallet);
      if (!isEvm && !isSol) return;
      const target = {
        wallet: isEvm ? ethers.getAddress(dep.payoutWallet) : dep.payoutWallet,
        rail: (isEvm ? "ethereum-usdc" : "solana-usdc") as "solana-usdc" | "ethereum-usdc",
      };
      // Match strictly by deployment ID, DNS-verified domain, or payout wallet (never spoofable dep.name)
      pubLookup.set(dep.id.toLowerCase(), target);
      pubLookup.set(dep.payoutWallet.trim().toLowerCase(), target);
      for (const domRec of store.state.domains?.[dep.id] || []) {
        if (!domRec?.verified || !domRec?.domain) continue;
        const cleanDom = domRec.domain.trim().toLowerCase().replace(/^www\./, "");
        if (cleanDom) {
          pubLookup.set(cleanDom, target);
          pubLookup.set(`www.${cleanDom}`, target);
        }
      }
    };
    // Index ONLY deployments enrolled in this union (prevents unenrolled deployments from intercepting signals)
    for (const depId of union.deploymentIds) {
      registerDeployment(depId);
    }

    for (const [rawPubId, rawCnt] of Object.entries(directCounts)) {
      const count = Math.floor(Number(rawCnt || 0));
      if (!Number.isFinite(count) || count <= 0) continue;
      const pubLower = rawPubId.trim().toLowerCase();
      // Living History consumer browser extension nodes contribute 0 consumer share units (100% B2B pool)
      if (pubLower.startsWith("b2b-node:") || pubLower.startsWith("passport:")) continue;
      if (isConsentRevoked(store, { unionId: union.id, uidHash: rawPubId })) continue;

      const resolved = pubLookup.get(pubLower);
      const weight = BigInt(count) * weightPerRecord;
      if (resolved) {
        if (resolved.rail === "ethereum-usdc") {
          creditEvm(resolved.wallet, weight, count);
        } else {
          creditSol(resolved.wallet, weight, count);
        }
        totalConsentedRecords += count;
      } else if (ethers.isAddress(rawPubId.trim())) {
        creditEvm(rawPubId.trim(), weight, count);
        totalConsentedRecords += count;
      } else if (isValidSolanaPubkey(rawPubId.trim())) {
        creditSol(rawPubId.trim(), weight, count);
        totalConsentedRecords += count;
      }
    }
  }

  // Apply optional per-shareholder Sybil cap when configured (via options or FTDP_MAX_SHARE_BPS_PER_DEPLOYMENT)
  // and at least 2 shareholders are present so a single-publisher pool is never zeroed.
  const allEntries: Array<{ key: string; rail: "evm" | "sol"; shares: bigint }> = [
    ...Array.from(evmTally.entries()).map(([key, shares]) => ({ key, rail: "evm" as const, shares })),
    ...Array.from(solTally.entries()).map(([key, shares]) => ({ key, rail: "sol" as const, shares })),
  ];
  if (effectiveMaxShareBps && effectiveMaxShareBps < 10_000 && allEntries.length >= 2) {
    let rawTotal = 0n;
    for (const e of allEntries) rawTotal += e.shares;
    const maxSingle = (rawTotal * BigInt(effectiveMaxShareBps)) / 10_000n;
    if (maxSingle > 0n) {
      for (const e of allEntries) {
        if (e.shares > maxSingle) {
          if (e.rail === "evm") evmTally.set(e.key, maxSingle);
          else solTally.set(e.key, maxSingle);
        }
      }
    }
  }

  const evmUpdates: HolderShareUpdate[] = Array.from(evmTally.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([shareholder, shares]) => ({ shareholder, shares }));

  const solanaUpdates: SolanaShareUpdate[] = Array.from(solTally.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([shareholder, shares]) => ({ shareholder, shares: shares.toString() }));

  let totalSharesBig = 0n;
  for (const s of evmTally.values()) totalSharesBig += s;
  for (const s of solTally.values()) totalSharesBig += s;

  const shareTable: ProportionalShareEntry[] = [];
  for (const u of evmUpdates) {
    const bps = totalSharesBig > 0n ? Number((u.shares * 10_000n) / totalSharesBig) : 0;
    const pct = totalSharesBig > 0n ? Number((u.shares * 1_000_000n) / totalSharesBig) / 10_000 : 0;
    shareTable.push({
      shareholder: u.shareholder,
      rail: "ethereum-usdc",
      recordsContributed: evmRecords.get(u.shareholder) || 0,
      shares: u.shares.toString(),
      shareBps: bps,
      sharePct: pct,
    });
  }
  for (const u of solanaUpdates) {
    const sBig = BigInt(u.shares);
    const bps = totalSharesBig > 0n ? Number((sBig * 10_000n) / totalSharesBig) : 0;
    const pct = totalSharesBig > 0n ? Number((sBig * 1_000_000n) / totalSharesBig) / 10_000 : 0;
    shareTable.push({
      shareholder: u.shareholder,
      rail: "solana-usdc",
      recordsContributed: solRecords.get(u.shareholder) || 0,
      shares: u.shares,
      shareBps: bps,
      sharePct: pct,
    });
  }
  shareTable.sort((a, b) => {
    const diff = BigInt(b.shares) - BigInt(a.shares);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return a.shareholder < b.shareholder ? -1 : a.shareholder > b.shareholder ? 1 : 0;
  });

  return {
    totalConsentedRecords,
    totalShares: totalSharesBig.toString(),
    contributorCount: shareTable.length,
    shareTable,
    evmUpdates,
    solanaUpdates,
  };
}
