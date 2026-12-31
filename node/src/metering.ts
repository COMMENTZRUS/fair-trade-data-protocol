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

export const QUALITY_MULTIPLIER_MIN = 0.25;
export const QUALITY_MULTIPLIER_MAX = 1.5;
export const QUALITY_MULTIPLIER_DEFAULT = 1.0;

export interface SignalQualityInputs {
  verifiedDomain?: boolean;
  /** Fraction [0..1] of reads meeting active-read completion criteria */
  readCompletionRatio?: number;
  /** Fraction [0..1] of contributor's consented users who revoked */
  revocationRatio?: number;
  /** Number of distinct epochs (hourly/daily) with ongoing signal activity */
  repeatEpochs?: number;
  /** True when burst/duplicate entropy anomaly is detected */
  duplicateOrBurstFlag?: boolean;
  /** Optional zero-PII aggregate conversion-lift score in [-1, 1] (0 = neutral) */
  conversionLiftScore?: number;
}

export interface ProportionalShareEntry {
  shareholder: string;
  rail: "solana-usdc" | "ethereum-usdc";
  recordsContributed: number;
  shares: string;
  shareBps: number;
  sharePct: number;
  /** Only populated when quality weighting is explicitly enabled or conversion-lift telemetry is supplied */
  qualityMultiplier?: number;
}

export interface UnionMeteringOutput {
  totalConsentedRecords: number;
  totalShares: string;
  contributorCount: number;
  shareTable: ProportionalShareEntry[];
  evmUpdates: HolderShareUpdate[];
  solanaUpdates: SolanaShareUpdate[];
}

export interface MeteringOptions {
  requiredFlags: bigint;
  weightPerRecord: bigint;
  maxShareBpsPerDeployment?: number;
  /** Opt-in quality multiplier weighting (defaults false to preserve exact backward compatibility) */
  enableQualityWeighting?: boolean;
  /** Optional per-deployment/publisher/wallet aggregate quality inputs (zero PII) */
  qualityTelemetryByEntity?: Record<string, SignalQualityInputs>;
  /** Optional per-deployment/publisher/wallet conversion-lift scores in [-1, 1] (zero PII) */
  conversionLiftScores?: Record<string, number>;
}

export interface MeteringAnomalyFlag {
  unionId: string;
  entityId: string;
  entityType: "deployment" | "publisher";
  flag: "sudden_volume_spike" | "uniform_inter_arrival" | "abnormal_zero_read_ratio" | "duplicate_burst";
  severity: "low" | "medium" | "high";
  details: Record<string, number | string | boolean>;
}

export interface MeteringAnomalyReport {
  evaluatedAt: number;
  unionFilter: string | null;
  readOnly: true;
  publishersDropped: 0;
  totalEntitiesScanned: number;
  anomalyCount: number;
  anomalies: MeteringAnomalyFlag[];
}

const MAX_CONVERSION_LIFT_PER_UNION = 500;

/**
 * Registers an optional zero-PII aggregate conversion-lift score in [-1, 1] for a publisher/deployment
 * inside a Data Union. Persisted on `agentic.conversionLiftScores` in a bounded map.
 */
export function setConversionLiftScore(
  store: FtdpStore,
  unionId: string,
  entityKey: string,
  score: number
): number {
  const cleanUnion = unionId.trim();
  const cleanEntity = entityKey.trim().toLowerCase();
  if (!cleanUnion || !cleanEntity) {
    throw new Error("unionId and entityKey are required");
  }
  const clamped = Number.isFinite(score) ? Math.max(-1, Math.min(1, score)) : 0;
  const ag = ensureAgenticState(store) as ReturnType<typeof ensureAgenticState> & {
    conversionLiftScores?: Record<string, Record<string, number>>;
  };
  if (!ag.conversionLiftScores) ag.conversionLiftScores = {};
  if (!Object.hasOwn(ag.conversionLiftScores, cleanUnion)) {
    ag.conversionLiftScores[cleanUnion] = {};
  }
  const bucket = ag.conversionLiftScores[cleanUnion];
  if (!Object.hasOwn(bucket, cleanEntity) && Object.keys(bucket).length >= MAX_CONVERSION_LIFT_PER_UNION) {
    const oldestKey = Object.keys(bucket)[0];
    if (oldestKey !== undefined) delete bucket[oldestKey];
  }
  bucket[cleanEntity] = Number(clamped.toFixed(4));
  store.persist();
  return bucket[cleanEntity];
}

export function getConversionLiftScores(store: FtdpStore, unionId: string): Record<string, number> {
  const ag = ensureAgenticState(store) as ReturnType<typeof ensureAgenticState> & {
    conversionLiftScores?: Record<string, Record<string, number>>;
  };
  const raw = ag.conversionLiftScores && Object.hasOwn(ag.conversionLiftScores, unionId)
    ? ag.conversionLiftScores[unionId]
    : undefined;
  return raw ? { ...raw } : {};
}

/**
 * Computes a bounded quality multiplier in [0.25, 1.5], defaulting to 1.0 when no
 * extra quality/outcome telemetry is provided.
 */
export function computeQualityMultiplier(inputs?: SignalQualityInputs): number {
  if (!inputs) return QUALITY_MULTIPLIER_DEFAULT;
  let hasAnySignal = false;
  let mult = QUALITY_MULTIPLIER_DEFAULT;

  if (typeof inputs.verifiedDomain === "boolean") {
    hasAnySignal = true;
    mult += inputs.verifiedDomain ? 0.10 : -0.20;
  }
  if (typeof inputs.readCompletionRatio === "number" && Number.isFinite(inputs.readCompletionRatio)) {
    hasAnySignal = true;
    const r = Math.max(0, Math.min(1, inputs.readCompletionRatio));
    mult += (r - 0.5) * 0.40;
  }
  if (typeof inputs.revocationRatio === "number" && Number.isFinite(inputs.revocationRatio)) {
    hasAnySignal = true;
    const r = Math.max(0, Math.min(1, inputs.revocationRatio));
    if (r === 0) mult += 0.05;
    else if (r > 0.05) mult -= Math.min(0.30, (r - 0.05) * 1.0);
  }
  if (typeof inputs.repeatEpochs === "number" && Number.isFinite(inputs.repeatEpochs)) {
    hasAnySignal = true;
    const epochs = Math.max(0, Math.floor(inputs.repeatEpochs));
    if (epochs >= 7) mult += 0.15;
    else if (epochs >= 3) mult += 0.08;
    else if (epochs >= 2) mult += 0.03;
  }
  if (typeof inputs.duplicateOrBurstFlag === "boolean") {
    hasAnySignal = true;
    if (inputs.duplicateOrBurstFlag) mult -= 0.35;
  }
  if (typeof inputs.conversionLiftScore === "number" && Number.isFinite(inputs.conversionLiftScore)) {
    hasAnySignal = true;
    const s = Math.max(-1, Math.min(1, inputs.conversionLiftScore));
    mult += s * 0.25;
  }

  if (!hasAnySignal) return QUALITY_MULTIPLIER_DEFAULT;
  const clamped = Math.max(QUALITY_MULTIPLIER_MIN, Math.min(QUALITY_MULTIPLIER_MAX, mult));
  return Math.round(clamped * 10_000) / 10_000;
}

function deriveEntityQualityInputs(
  store: FtdpStore,
  unionId: string,
  entityKeys: string[],
  storedLift: Record<string, number>,
  options: MeteringOptions
): SignalQualityInputs | undefined {
  let merged: SignalQualityInputs | undefined;
  const assign = (patch: Partial<SignalQualityInputs>) => {
    merged = { ...(merged || {}), ...patch };
  };

  for (const key of entityKeys) {
    const lk = key.toLowerCase();
    const supplied = options.qualityTelemetryByEntity?.[key] ?? options.qualityTelemetryByEntity?.[lk];
    if (supplied) assign(supplied);
    const liftOverride = options.conversionLiftScores?.[key] ?? options.conversionLiftScores?.[lk];
    if (typeof liftOverride === "number" && Number.isFinite(liftOverride)) {
      assign({ conversionLiftScore: liftOverride });
    } else if (Object.hasOwn(storedLift, lk)) {
      assign({ conversionLiftScore: storedLift[lk] });
    }
  }

  if (options.enableQualityWeighting) {
    // Augment with live store signals strictly when quality weighting is opted in
    const matchingDep = entityKeys
      .map((k) => store.state.deployments[k])
      .find((d): d is NonNullable<typeof d> => Boolean(d));
    if (matchingDep) {
      if (merged?.verifiedDomain === undefined) {
        const doms = store.state.domains?.[matchingDep.id] || [];
        if (doms.length > 0) assign({ verifiedDomain: doms.some((d) => d?.verified === true) });
      }
      const recent = store.getRecentAnonRecords(matchingDep.id, { limit: 500 });
      if (recent.length > 0) {
        const epochs = new Set<number>();
        let readCompleted = 0;
        let readObserved = 0;
        const tsCounts = new Map<number, number>();
        for (const r of recent) {
          const ts = Math.floor(Number(r.meta.timestamp || 0));
          if (ts > 0) {
            epochs.add(Math.floor(ts / 3600));
            tsCounts.set(ts, (tsCounts.get(ts) || 0) + 1);
          }
          if (typeof r.anon.activeReadSeconds === "number" && Number.isFinite(r.anon.activeReadSeconds)) {
            readObserved += 1;
            if (r.anon.activeReadSeconds >= 15) readCompleted += 1;
          }
        }
        if (merged?.repeatEpochs === undefined && epochs.size > 0) {
          assign({ repeatEpochs: epochs.size });
        }
        if (merged?.readCompletionRatio === undefined && readObserved > 0) {
          assign({ readCompletionRatio: readCompleted / readObserved });
        }
        if (merged?.duplicateOrBurstFlag === undefined && recent.length >= 10) {
          let dupSum = 0;
          for (const cnt of tsCounts.values()) {
            if (cnt > 1) dupSum += cnt;
          }
          if (dupSum / recent.length > 0.5) {
            assign({ duplicateOrBurstFlag: true });
          }
        }
      }
    }
  }

  return merged;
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
  options: MeteringOptions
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
    let activeFlags = 0n;
    const rawFlags = flagsByUid[uidHash.toLowerCase()] || recFlags;
    try {
      activeFlags = BigInt(rawFlags);
    } catch {
      return;
    }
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
        // Require a verified enrolled deployment mapping in pubLookup — unmapped raw wallets
        // cannot bypass deployment enrollment / domain verification checks.
        if (resolved) {
          if (resolved.rail === "ethereum-usdc") creditEvm(resolved.wallet, weight, count);
          else creditSol(resolved.wallet, weight, count);
          totalConsentedRecords += count;
        }
      }
    }

    // Build wallet -> enrolled entity keys index so quality multipliers and lift hooks match cleanly
    const walletEntityKeys = new Map<string, string[]>();
    const addWalletKey = (wallet: string, key: string) => {
      const wl = wallet.toLowerCase();
      let list = walletEntityKeys.get(wl);
      if (!list) {
        list = [wallet, wl];
        walletEntityKeys.set(wl, list);
      }
      if (!list.includes(key)) list.push(key);
    };
    for (const depId of union.deploymentIds) {
      const dep = store.state.deployments[depId];
      if (dep?.payoutWallet) {
        addWalletKey(dep.payoutWallet, dep.id);
      }
    }
    const storedLift = getConversionLiftScores(store, union.id);
    const qualityActive = Boolean(
      options.enableQualityWeighting ||
        (options.qualityTelemetryByEntity && Object.keys(options.qualityTelemetryByEntity).length > 0) ||
        (options.conversionLiftScores && Object.keys(options.conversionLiftScores).length > 0) ||
        Object.keys(storedLift).length > 0
    );

    const qualityMultiplierByKey = new Map<string, number>();

    // Apply iterative water-filling per-shareholder Sybil cap when configured
    // (options.maxShareBpsPerDeployment or FTDP_MAX_SHARE_BPS_PER_DEPLOYMENT) and >= 2 shareholders exist.
    const allEntries: Array<{ key: string; rail: "evm" | "sol"; origShares: bigint; shares: bigint; origRecords: number; records: number; capped: boolean; qualityMultiplier?: number }> = [
      ...Array.from(evmTally.entries()).map(([key, shares]) => ({
        key,
        rail: "evm" as const,
        origShares: shares,
        shares,
        origRecords: evmRecords.get(key) || 0,
        records: evmRecords.get(key) || 0,
        capped: false,
      })),
      ...Array.from(solTally.entries()).map(([key, shares]) => ({
        key,
        rail: "sol" as const,
        origShares: shares,
        shares,
        origRecords: solRecords.get(key) || 0,
        records: solRecords.get(key) || 0,
        capped: false,
      })),
    ];

    if (qualityActive) {
      for (const e of allEntries) {
        const keys = walletEntityKeys.get(e.key.toLowerCase()) || [e.key, e.key.toLowerCase()];
        const inputs = deriveEntityQualityInputs(store, union.id, keys, storedLift, options);
        const mult = computeQualityMultiplier(inputs);
        e.qualityMultiplier = mult;
        qualityMultiplierByKey.set(`${e.rail}:${e.key}`, mult);
        if (mult !== 1.0 && e.origShares > 0n) {
          const multBps = BigInt(Math.round(mult * 10_000));
          const scaled = (e.origShares * multBps) / 10_000n;
          e.origShares = scaled > 0n ? scaled : 1n;
          e.shares = e.origShares;
          if (e.rail === "evm") evmTally.set(e.key, e.shares);
          else solTally.set(e.key, e.shares);
        }
      }
    }

    if (effectiveMaxShareBps && effectiveMaxShareBps < 10_000 && allEntries.length >= 2) {
      let rawTotal = 0n;
      for (const e of allEntries) rawTotal += e.origShares;
      const capBps = BigInt(effectiveMaxShareBps);
      const maxFeasible = BigInt(allEntries.length) * capBps >= 10_000n;
      if (rawTotal > 0n) {
        if (!maxFeasible) {
          // Mathematically impossible to redistribute to 100% under cap; clamp each above ceiling
          const maxSingle = (rawTotal * capBps) / 10_000n;
          if (maxSingle > 0n) {
            for (const e of allEntries) {
              if (e.origShares > maxSingle) {
                e.shares = maxSingle;
                e.records = e.origShares > 0n ? Number((BigInt(e.origRecords) * maxSingle) / e.origShares) : 0;
              }
            }
          }
        } else {
          // Exact iterative water-filling so capped entries hold at most effectiveMaxShareBps
          // of the FINAL total and surplus redistributes proportionally across uncapped entries.
          let cappedCount = 0n;
          while (true) {
            const remainingBps = 10_000n - cappedCount * capBps;
            const uncapped = allEntries.filter((e) => !e.capped);
            if (uncapped.length === 0 || remainingBps <= 0n) break;
            let uncappedSum = 0n;
            for (const e of uncapped) uncappedSum += e.origShares;
            if (uncappedSum === 0n) break;
            let newlyCapped = false;
            for (const e of uncapped) {
              if (e.origShares * remainingBps > uncappedSum * capBps) {
                e.capped = true;
                cappedCount += 1n;
                newlyCapped = true;
              }
            }
            if (!newlyCapped) break;
          }
          if (cappedCount > 0n) {
            const capShares = (rawTotal * capBps) / 10_000n;
            const remainingPool = rawTotal - cappedCount * capShares;
            const uncapped = allEntries.filter((e) => !e.capped);
            let uncappedSum = 0n;
            for (const e of uncapped) uncappedSum += e.origShares;
            let distributed = 0n;
            for (const e of allEntries) {
              if (e.capped) {
                e.shares = capShares;
                e.records = e.origShares > 0n ? Number((BigInt(e.origRecords) * capShares) / e.origShares) : 0;
              } else if (uncappedSum > 0n) {
                const nextShare = (remainingPool * e.origShares) / uncappedSum;
                e.shares = nextShare;
                distributed += nextShare;
              }
            }
            // Assign integer remainder dust deterministically to the largest uncapped entry without exceeding capShares
            const dust = remainingPool - distributed;
            if (dust > 0n && uncapped.length > 0) {
              const target = uncapped.reduce((best, cur) => (cur.shares > best.shares ? cur : best), uncapped[0]);
              const headroom = capShares > target.shares ? capShares - target.shares : 0n;
              target.shares += dust <= headroom ? dust : headroom;
            }
          }
        }
        let adjustedTotalRecs = 0;
        for (const e of allEntries) {
          if (e.rail === "evm") {
            evmTally.set(e.key, e.shares);
            evmRecords.set(e.key, e.records);
          } else {
            solTally.set(e.key, e.shares);
            solRecords.set(e.key, e.records);
          }
          adjustedTotalRecs += e.records;
        }
        totalConsentedRecords = adjustedTotalRecs;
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
        ...(qualityMultiplierByKey.has(`evm:${u.shareholder}`)
          ? { qualityMultiplier: qualityMultiplierByKey.get(`evm:${u.shareholder}`) }
          : {}),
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
        ...(qualityMultiplierByKey.has(`sol:${u.shareholder}`)
          ? { qualityMultiplier: qualityMultiplierByKey.get(`sol:${u.shareholder}`) }
          : {}),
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
  options: MeteringOptions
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
  options: MeteringOptions
): UnionMeteringOutput {
  const { isDeploymentDomainVerified, creditFromTally, finalize } = applyMeteringTallyHelper(store, union, options);
  // Source A: Website snippet `anonRecords` across enrolled deployments
  // On SQLite/DefraDB SQL backends, use pre-indexed SQL GROUP BY tallies (`pii_clean = 1`) instead of hydrating rows.
  for (const depId of union.deploymentIds) {
    if (!isDeploymentDomainVerified(depId)) continue;
    const sqlTallies = store.queryMeteringTallies(depId);
    if (sqlTallies !== null) {
      for (const row of sqlTallies) {
        creditFromTally(depId, row.uidHash, row.contributorEvm, row.contributorSol, row.flags, row.count);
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
        creditFromTally(depId, rec.meta.uidHash, evmWallet, solWallet, rec.flags, 1);
      }
    }
  }
  return finalize();
}

function inspectTimestampsAndReadsForAnomalies(params: {
  unionId: string;
  entityId: string;
  entityType: "deployment" | "publisher";
  timestamps: number[];
  activeReadValues: Array<number | undefined>;
  out: MeteringAnomalyFlag[];
}): void {
  const { unionId, entityId, entityType, timestamps, activeReadValues, out } = params;
  const cleanTs = timestamps.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);

  // 1. Sudden hourly volume spike
  if (cleanTs.length >= 10) {
    const hourlyBuckets = new Map<number, number>();
    for (const t of cleanTs) {
      const hr = Math.floor(t / 3600);
      hourlyBuckets.set(hr, (hourlyBuckets.get(hr) || 0) + 1);
    }
    if (hourlyBuckets.size >= 2) {
      const counts = Array.from(hourlyBuckets.values()).sort((a, b) => a - b);
      const maxCount = counts[counts.length - 1];
      const mid = Math.floor(counts.length / 2);
      const median = counts.length % 2 === 0 ? (counts[mid - 1] + counts[mid]) / 2 : counts[mid];
      if (maxCount >= 10 && maxCount >= Math.max(median, 1) * 4) {
        out.push({
          unionId,
          entityId,
          entityType,
          flag: "sudden_volume_spike",
          severity: maxCount >= Math.max(median, 1) * 8 ? "high" : "medium",
          details: {
            maxHourlyCount: maxCount,
            medianHourlyCount: Number(median.toFixed(2)),
            bucketCount: hourlyBuckets.size,
            spikeRatio: Number((maxCount / Math.max(median, 1)).toFixed(2)),
          },
        });
      }
    }
  }

  // 2. Duplicate burst (many events sharing the exact same second)
  if (cleanTs.length >= 10) {
    const perSec = new Map<number, number>();
    for (const t of cleanTs) {
      const sec = Math.floor(t);
      perSec.set(sec, (perSec.get(sec) || 0) + 1);
    }
    let duplicatedEvents = 0;
    let peakSameSec = 0;
    for (const cnt of perSec.values()) {
      if (cnt > 1) duplicatedEvents += cnt;
      if (cnt > peakSameSec) peakSameSec = cnt;
    }
    const dupRatio = duplicatedEvents / cleanTs.length;
    if (dupRatio > 0.5 && peakSameSec >= 5) {
      out.push({
        unionId,
        entityId,
        entityType,
        flag: "duplicate_burst",
        severity: dupRatio > 0.8 ? "high" : "medium",
        details: {
          sampleSize: cleanTs.length,
          duplicateBurstRatio: Number(dupRatio.toFixed(4)),
          peakEventsSameSecond: peakSameSec,
        },
      });
    }
  }

  // 3. Suspiciously uniform inter-arrival timestamps (bot-like fixed cadence)
  if (cleanTs.length >= 6) {
    const deltas: number[] = [];
    for (let i = 1; i < cleanTs.length; i++) {
      deltas.push(cleanTs[i] - cleanTs[i - 1]);
    }
    const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const variance = deltas.reduce((acc, d) => acc + (d - mean) * (d - mean), 0) / deltas.length;
    const stddev = Math.sqrt(variance);
    const cv = mean > 0 ? stddev / mean : 0;
    const deltaFreq = new Map<number, number>();
    for (const d of deltas) deltaFreq.set(d, (deltaFreq.get(d) || 0) + 1);
    const maxSameDelta = Math.max(...Array.from(deltaFreq.values()));
    const identicalRatio = maxSameDelta / deltas.length;

    if ((mean > 0 && cv < 0.05) || (identicalRatio >= 0.8 && deltas.length >= 5)) {
      out.push({
        unionId,
        entityId,
        entityType,
        flag: "uniform_inter_arrival",
        severity: cv === 0 || identicalRatio >= 0.95 ? "high" : "medium",
        details: {
          sampleSize: cleanTs.length,
          meanDeltaSec: Number(mean.toFixed(3)),
          stddevDeltaSec: Number(stddev.toFixed(3)),
          coeffOfVariation: Number(cv.toFixed(4)),
          identicalDeltaRatio: Number(identicalRatio.toFixed(4)),
        },
      });
    }
  }

  // 4. Abnormal zero-read ratio (only advisory; never drops legitimate publishers)
  const observedReads = activeReadValues.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (observedReads.length >= 10) {
    const zeroCount = observedReads.filter((v) => v <= 0).length;
    const zeroRatio = zeroCount / observedReads.length;
    if (zeroRatio >= 0.9) {
      out.push({
        unionId,
        entityId,
        entityType,
        flag: "abnormal_zero_read_ratio",
        severity: zeroRatio >= 0.98 ? "high" : "medium",
        details: {
          observedReadCount: observedReads.length,
          zeroReadCount: zeroCount,
          zeroReadRatio: Number(zeroRatio.toFixed(4)),
        },
      });
    }
  }
}

/**
 * Read-only metering anomaly detector inspecting recent deployment records and publisher signal streams.
 * Emits advisory flags (sudden spikes, duplicate bursts, uniform inter-arrival cadence, abnormal zero-read ratios)
 * WITHOUT mutating weights or silently dropping legitimate publishers.
 */
export function detectMeteringAnomalies(
  store: FtdpStore,
  options?: { unionId?: string; nowSec?: number; sampleLimit?: number }
): MeteringAnomalyReport {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const sampleLimit = Math.max(50, Math.min(2000, Math.floor(options?.sampleLimit ?? 1000)));
  const unionFilter = options?.unionId?.trim() || null;
  const ag = ensureAgenticState(store);

  const unionIds = unionFilter
    ? [unionFilter]
    : Array.from(new Set([...Object.keys(store.state.unions), ...Object.keys(ag.signals || {})]));

  const anomalies: MeteringAnomalyFlag[] = [];
  let totalEntitiesScanned = 0;

  for (const uid of unionIds) {
    const union = store.state.unions[uid];
    if (union) {
      for (const depId of union.deploymentIds) {
        totalEntitiesScanned += 1;
        const recs = store.getRecentAnonRecords(depId, { limit: sampleLimit });
        const timestamps = recs.map((r) => Math.floor(Number(r.meta.timestamp || 0)));
        const activeReads = recs.map((r) =>
          typeof r.anon.activeReadSeconds === "number" ? r.anon.activeReadSeconds : undefined
        );
        inspectTimestampsAndReadsForAnomalies({
          unionId: uid,
          entityId: depId,
          entityType: "deployment",
          timestamps,
          activeReadValues: activeReads,
          out: anomalies,
        });
      }
    }

    const sigsByPub = new Map<string, number[]>();
    for (const sig of ag.signals[uid] || []) {
      const pubId = sig.publisherId || "unknown";
      if (pubId.startsWith("b2b-node:") || pubId.startsWith("passport:")) continue;
      let list = sigsByPub.get(pubId);
      if (!list) {
        list = [];
        sigsByPub.set(pubId, list);
      }
      list.push(Math.floor(Number(sig.receivedAt || 0)));
    }
    for (const [pubId, timestamps] of sigsByPub.entries()) {
      totalEntitiesScanned += 1;
      inspectTimestampsAndReadsForAnomalies({
        unionId: uid,
        entityId: pubId,
        entityType: "publisher",
        timestamps: timestamps.slice(-sampleLimit),
        activeReadValues: [],
        out: anomalies,
      });
    }
  }

  return {
    evaluatedAt: nowSec,
    unionFilter,
    readOnly: true,
    publishersDropped: 0,
    totalEntitiesScanned,
    anomalyCount: anomalies.length,
    anomalies,
  };
}
