import crypto from "crypto";
import { HolderShareUpdate } from "@ftdp/sdk";
import { FtdpStore } from "../store";
import { meterUnionContributions } from "../metering";
import {
  DailyEpochSnapshotRecord,
  DailyEpochUnionSnapshot,
  ensureAgenticState,
} from "./agenticStore";
import { buildPublicRevocationRootArtifact, getConsentRevocationSummary } from "./forceRevoke";
import { proveAllUnionsEpochGroth16 } from "./groth16Prover";
import {
  buildLightNodeWitnessBundle,
  buildPublicEpochReceiptPayload,
  computeLiveUnionJournal,
} from "./passport";
import {
  broadcastSolanaModifySharesChunks,
  isSolanaAnchorConfigured,
  publishSolanaEpochAnchor,
  redactUrlsInText,
} from "./solanaAnchor";

export const DEFAULT_DAILY_SNAPSHOT_TZ = "America/New_York";
export const DEFAULT_DAILY_SNAPSHOT_HOUR = 3;
export const DEFAULT_DAILY_SNAPSHOT_MINUTE = 0;

export interface DailyScheduleConfig {
  timeZone: string;
  hour: number;
  minute: number;
}

export function resolveDailyScheduleConfig(env: NodeJS.ProcessEnv = process.env): DailyScheduleConfig {
  const tz = (env.FTDP_DAILY_SNAPSHOT_TZ || DEFAULT_DAILY_SNAPSHOT_TZ).trim() || DEFAULT_DAILY_SNAPSHOT_TZ;
  const rawHourStr = (env.FTDP_DAILY_SNAPSHOT_HOUR ?? "").trim();
  const rawMinStr = (env.FTDP_DAILY_SNAPSHOT_MINUTE ?? "").trim();
  const rawHour = rawHourStr !== "" ? Number(rawHourStr) : NaN;
  const rawMin = rawMinStr !== "" ? Number(rawMinStr) : NaN;
  const hour = Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : DEFAULT_DAILY_SNAPSHOT_HOUR;
  const minute = Number.isInteger(rawMin) && rawMin >= 0 && rawMin <= 59 ? rawMin : DEFAULT_DAILY_SNAPSHOT_MINUTE;
  // Validate timezone string safely
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return { timeZone: tz, hour, minute };
  } catch {
    return { timeZone: DEFAULT_DAILY_SNAPSHOT_TZ, hour, minute };
  }
}

export function getWallClockInZone(
  nowMs: number,
  timeZone: string = DEFAULT_DAILY_SNAPSHOT_TZ
): { dayKey: string; year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = Number(map.year || 1970);
  const month = Number(map.month || 1);
  const day = Number(map.day || 1);
  const hour = Number(map.hour || 0) % 24;
  const minute = Number(map.minute || 0);
  const second = Number(map.second || 0);
  const dayKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { dayKey, year, month, day, hour, minute, second };
}

/**
 * Computes the exact UTC epoch millisecond timestamp of the next scheduled wall-clock
 * snapshot time (e.g. 03:00:00 America/New_York, DST-aware for both EST and EDT).
 */
export function computeNextDailySnapshotMs(params: {
  nowMs: number;
  timeZone?: string;
  hour?: number;
  minute?: number;
}): number {
  const timeZone = params.timeZone || DEFAULT_DAILY_SNAPSHOT_TZ;
  const hour = params.hour ?? DEFAULT_DAILY_SNAPSHOT_HOUR;
  const minute = params.minute ?? DEFAULT_DAILY_SNAPSHOT_MINUTE;

  const current = getWallClockInZone(params.nowMs, timeZone);
  const targetMinutesOfDay = hour * 60 + minute;
  const currentMinutesOfDay = current.hour * 60 + current.minute;

  // Pick today if strictly ahead, otherwise tomorrow in local calendar date
  const baseUtcDayMs = Date.UTC(current.year, current.month - 1, current.day, 12, 0, 0);
  const targetRefMs =
    currentMinutesOfDay < targetMinutesOfDay ||
    (currentMinutesOfDay === targetMinutesOfDay && current.second === 0)
      ? baseUtcDayMs
      : baseUtcDayMs + 86_400_000;
  const targetDate = getWallClockInZone(targetRefMs, timeZone);

  // Convert target wall-clock date/time in `timeZone` to exact UTC epoch ms via 2-step offset convergence
  let guessUtc = Date.UTC(targetDate.year, targetDate.month - 1, targetDate.day, hour, minute, 0);
  for (let i = 0; i < 3; i += 1) {
    const wc = getWallClockInZone(guessUtc, timeZone);
    const desiredAsUtc = Date.UTC(targetDate.year, targetDate.month - 1, targetDate.day, hour, minute, 0);
    const actualAsUtc = Date.UTC(wc.year, wc.month - 1, wc.day, wc.hour, wc.minute, wc.second);
    const diffMs = desiredAsUtc - actualAsUtc;
    guessUtc += diffMs;
    if (diffMs === 0) break;
  }
  return guessUtc;
}

export function shouldRunDailySnapshot(params: {
  nowMs: number;
  lastCompletedDayKey?: string;
  nextRetryAt?: number;
  timeZone?: string;
  hour?: number;
  minute?: number;
}): boolean {
  const timeZone = params.timeZone || DEFAULT_DAILY_SNAPSHOT_TZ;
  const hour = params.hour ?? DEFAULT_DAILY_SNAPSHOT_HOUR;
  const minute = params.minute ?? DEFAULT_DAILY_SNAPSHOT_MINUTE;
  const wc = getWallClockInZone(params.nowMs, timeZone);
  if (params.lastCompletedDayKey === wc.dayKey) return false;
  if (params.nextRetryAt !== undefined && Math.floor(params.nowMs / 1000) < params.nextRetryAt) {
    return false;
  }
  return wc.hour * 60 + wc.minute >= hour * 60 + minute;
}

export function buildDailySnapshotScheduleSummary(store: FtdpStore, nowSec: number, env: NodeJS.ProcessEnv = process.env) {
  const cfg = resolveDailyScheduleConfig(env);
  const ag = ensureAgenticState(store);
  const stored = ag.dailySnapshotSchedule;
  const nextMs = computeNextDailySnapshotMs({
    nowMs: nowSec * 1000,
    timeZone: cfg.timeZone,
    hour: cfg.hour,
    minute: cfg.minute,
  });
  const hh = String(cfg.hour).padStart(2, "0");
  const mm = String(cfg.minute).padStart(2, "0");
  const ampm = cfg.hour < 12 ? "AM" : "PM";
  const hr12 = cfg.hour % 12 === 0 ? 12 : cfg.hour % 12;
  const tzLabel = cfg.timeZone === "America/New_York" ? "ET" : cfg.timeZone;
  return {
    label: `Daily at ${String(hr12).padStart(2, "0")}:${mm} ${ampm} ${tzLabel} (${cfg.timeZone})`,
    timeZone: cfg.timeZone,
    hour: cfg.hour,
    minute: cfg.minute,
    cronHint: `${mm} ${hh} * * * (${cfg.timeZone})`,
    nextSnapshotAt: Math.floor(nextMs / 1000),
    nextSnapshotIso: new Date(nextMs).toISOString(),
    lastCompletedDayKey: stored?.lastCompletedDayKey || null,
    lastRunAt: stored?.lastRunAt || null,
    autoSolanaModifyShares: (env.FTDP_SOLANA_AUTO_MODIFY_SHARES || "").trim().toLowerCase() === "true",
  };
}

export type EvmShareRelayer = (payload: {
  unionId: string;
  splitterAddress: string;
  updates: HolderShareUpdate[];
}) => Promise<string | undefined>;

/**
 * Executes the complete daily 3:00 AM ET snapshot workflow:
 * 1. Meters proportional B2B shares across all canonical Data Unions.
 * 2. Generates fresh RISC Zero ReceiptClaim + BLS12-381 Groth16 proofs committing to `shareWeightsRoot`.
 * 3. Anchors the public zero-PII epoch receipt (with proportional share table) to Arweave + Solana Memo.
 * 4. Runs chunked delta-only Solana `modify_shares` (and optional EVM relay).
 * 5. Records the daily snapshot in `ag.dailyEpochSnapshots`.
 */
export async function runDailyEpochSnapshotAndSettle(params: {
  store: FtdpStore;
  nowSec: number;
  trigger?: "scheduled" | "manual";
  force?: boolean;
  env?: NodeJS.ProcessEnv;
  evmRelayer?: EvmShareRelayer;
  fetchImpl?: typeof fetch;
}): Promise<DailyEpochSnapshotRecord> {
  const { store, nowSec, trigger = "scheduled", env = process.env, evmRelayer, fetchImpl } = params;
  const cfg = resolveDailyScheduleConfig(env);
  const wc = getWallClockInZone(nowSec * 1000, cfg.timeZone);
  const ag = ensureAgenticState(store);

  // 1. Fresh BLS12-381 Groth16 proofs committing to unified B2B `shareWeightsRoot`
  const proveSummary = proveAllUnionsEpochGroth16({
    store,
    nowSec,
    force: trigger === "manual" ? Boolean(params.force ?? true) : Boolean(params.force),
  });

  // 2. Build public witness bundle & enriched daily Arweave receipt payload
  const bundle = buildLightNodeWitnessBundle(store, nowSec);
  const revSummary = getConsentRevocationSummary(store);
  const profiles = Object.values(ag.unionCatalog).sort((a, b) => a.id.localeCompare(b.id));

  const unionSnapshots: DailyEpochUnionSnapshot[] = [];
  const shareMetaByUnion: Record<string, { shareWeightsRoot: string; totalShares: string; shareTable: DailyEpochUnionSnapshot["shareTable"] }> = {};

  for (const profile of profiles) {
    const unionRec = store.state.unions[profile.id];
    const metered = unionRec
      ? meterUnionContributions(store, unionRec, { requiredFlags: 0n, weightPerRecord: 100n })
      : {
          totalConsentedRecords: 0,
          totalShares: "0",
          contributorCount: 0,
          shareTable: [],
          evmUpdates: [],
          solanaUpdates: [],
        };
    const live = computeLiveUnionJournal(store, profile);
    const storedZk = ag.zkReceipts?.[profile.id];

    let solanaSplitterSync: DailyEpochUnionSnapshot["solanaSplitterSync"];
    if (unionRec?.solana && metered.solanaUpdates.length > 0) {
      try {
        solanaSplitterSync = await broadcastSolanaModifySharesChunks({
          store,
          union: unionRec,
          solanaUpdates: metered.solanaUpdates,
          fetchImpl,
          env,
        });
      } catch (err) {
        const partialSigs =
          err && typeof err === "object" && Array.isArray((err as { txSignatures?: unknown }).txSignatures)
            ? ((err as { txSignatures: unknown[] }).txSignatures.filter((s): s is string => typeof s === "string"))
            : [];
        solanaSplitterSync = {
          status: "skipped",
          changedCount: metered.solanaUpdates.length,
          totalContributors: metered.solanaUpdates.length,
          chunkCount: partialSigs.length,
          txSignatures: partialSigs,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    }

    let evmSplitterSync: DailyEpochUnionSnapshot["evmSplitterSync"];
    const evmSplitter = unionRec?.evm?.splitterAddress || unionRec?.splitterAddress;
    if (evmSplitter && metered.evmUpdates.length > 0 && evmRelayer) {
      try {
        const txHash = await evmRelayer({
          unionId: profile.id,
          splitterAddress: evmSplitter,
          updates: metered.evmUpdates,
        });
        evmSplitterSync = { status: "relayed", updatedCount: metered.evmUpdates.length, ...(txHash ? { txHash } : {}) };
      } catch {
        evmSplitterSync = { status: "skipped", updatedCount: 0 };
      }
    }

    const snap: DailyEpochUnionSnapshot = {
      unionId: profile.id,
      name: profile.name,
      totalConsentedRecords: metered.totalConsentedRecords,
      contributorCount: metered.contributorCount,
      totalShares: metered.totalShares,
      shareWeightsRoot: live.shareWeightsRoot,
      consentRoot: live.consentRoot,
      consentRevocationRoot: live.consentRevocationRoot,
      zkClaimDigest: storedZk?.claimDigest || null,
      groth16Verified: Boolean(storedZk?.groth16Verified),
      piiFields: 0,
      shareTable: metered.shareTable,
      ...(solanaSplitterSync ? { solanaSplitterSync } : {}),
      ...(evmSplitterSync ? { evmSplitterSync } : {}),
    };
    unionSnapshots.push(snap);
    shareMetaByUnion[profile.id] = {
      shareWeightsRoot: live.shareWeightsRoot,
      totalShares: metered.totalShares,
      shareTable: metered.shareTable,
    };
  }

  // 3. Anchor daily public zero-PII receipt (scalar share commitments ONLY — never raw shareholder wallets on public Arweave)
  const anchorConfigured = isSolanaAnchorConfigured(env);
  let anchorTx: string | null = anchorConfigured ? null : ag.solanaEpochAnchor?.txSignature || null;
  let anchorExplorerUrl: string | null = anchorConfigured ? null : ag.solanaEpochAnchor?.explorerUrl || null;
  let arweaveTxId: string | null = anchorConfigured ? null : ag.solanaEpochAnchor?.arweaveTxId || null;
  let arweaveUrl: string | null = anchorConfigured ? null : ag.solanaEpochAnchor?.arweaveUrl || null;
  let anchorStatus: DailyEpochSnapshotRecord["anchorStatus"] = "unconfigured";
  let anchorError: string | null = null;

  if (anchorConfigured) {
    const baseReceipt = buildPublicEpochReceiptPayload(bundle, revSummary);
    const enrichedReceipt: Record<string, unknown> = {
      ...baseReceipt,
      schedule: `daily-${String(cfg.hour).padStart(2, "0")}:${String(cfg.minute).padStart(2, "0")}-${cfg.timeZone}`,
      dayKey: wc.dayKey,
      unions: (Array.isArray(baseReceipt.unions) ? baseReceipt.unions : []).map((u) => {
        const rec = u as Record<string, unknown>;
        const extra = shareMetaByUnion[String(rec.unionId || "")];
        return extra
          ? {
              ...rec,
              shareWeightsRoot: extra.shareWeightsRoot,
              totalShares: extra.totalShares,
              contributorShareCount: extra.shareTable.length,
            }
          : rec;
      }),
    };
    const revocationRootPayload = buildPublicRevocationRootArtifact(store, bundle.networkDigest, nowSec);
    const anchorRes = await publishSolanaEpochAnchor({
      store,
      networkDigest: bundle.networkDigest,
      pinnedImageId: bundle.pinnedImageId,
      groth16VkDigest: bundle.groth16VkDigest,
      unionCount: bundle.unionCount,
      nowSec,
      epochReceiptPayload: enrichedReceipt,
      revocationRootPayload,
      consentRevocationRoot: revSummary.consentRevocationRoot,
      revokedCount: revSummary.revokedCount,
      idempotencyDayKey: wc.dayKey,
      force: trigger === "manual" && Boolean(params.force),
      fetchImpl,
    }).catch((err) => ({
      ok: false as const,
      status: 500,
      error: redactUrlsInText(err instanceof Error ? err.message : String(err)),
    }));
    const isMatchingSkippedAnchor =
      anchorRes.ok &&
      Boolean(anchorRes.skipped) &&
      !anchorRes.reason &&
      anchorRes.anchor.networkDigest.toLowerCase() === bundle.networkDigest.toLowerCase();
    if (anchorRes.ok && (!anchorRes.skipped || isMatchingSkippedAnchor)) {
      anchorTx = anchorRes.anchor.txSignature;
      anchorExplorerUrl = anchorRes.anchor.explorerUrl;
      arweaveTxId = anchorRes.anchor.arweaveTxId || null;
      arweaveUrl = anchorRes.anchor.arweaveUrl || null;
      anchorStatus = "anchored";
    } else {
      anchorStatus = "failed";
      anchorError = redactUrlsInText(
        !anchorRes.ok
          ? anchorRes.error
          : anchorRes.reason || "anchor_skipped_digest_mismatch"
      ).slice(0, 400);
      console.error(
        JSON.stringify({
          level: "error",
          msg: "Daily epoch anchor failed",
          dayKey: wc.dayKey,
          reason: anchorError,
        })
      );
    }
  }

  const record: DailyEpochSnapshotRecord = {
    snapshotId: `epoch_${wc.dayKey}_${crypto.randomBytes(4).toString("hex")}`,
    dayKey: wc.dayKey,
    timeZone: cfg.timeZone,
    scheduledHour: cfg.hour,
    scheduledMinute: cfg.minute,
    executedAt: nowSec,
    trigger,
    networkDigest: bundle.networkDigest,
    unionCount: unionSnapshots.length,
    provedCount: proveSummary.provedCount,
    solanaAnchorTx: anchorTx,
    solanaExplorerUrl: anchorExplorerUrl,
    arweaveTxId,
    arweaveUrl,
    anchorStatus,
    ...(anchorError ? { anchorError } : {}),
    unions: unionSnapshots,
  };

  if (!Array.isArray(ag.dailyEpochSnapshots)) ag.dailyEpochSnapshots = [];
  const existingIdx = ag.dailyEpochSnapshots.findIndex((s) => s.dayKey === wc.dayKey);
  if (existingIdx >= 0) {
    ag.dailyEpochSnapshots.splice(existingIdx, 1);
  }
  ag.dailyEpochSnapshots.unshift(record);
  if (ag.dailyEpochSnapshots.length > 60) {
    ag.dailyEpochSnapshots = ag.dailyEpochSnapshots.slice(0, 60);
  }
  // Do NOT advance lastCompletedDayKey when configured anchoring failed; apply exponential retry backoff
  if (anchorStatus !== "failed") {
    ag.dailySnapshotSchedule = {
      timeZone: cfg.timeZone,
      hour: cfg.hour,
      minute: cfg.minute,
      lastCompletedDayKey: wc.dayKey,
      lastRunAt: nowSec,
    };
  } else {
    const prevRetry =
      ag.dailySnapshotSchedule?.lastFailureDayKey === wc.dayKey
        ? ag.dailySnapshotSchedule?.retryCount ?? 0
        : 0;
    const retryCount = Math.min(20, prevRetry + 1);
    const backoffSec = Math.min(6 * 3600, 60 * 2 ** Math.min(retryCount - 1, 9));
    ag.dailySnapshotSchedule = {
      timeZone: cfg.timeZone,
      hour: cfg.hour,
      minute: cfg.minute,
      ...(ag.dailySnapshotSchedule?.lastCompletedDayKey
        ? { lastCompletedDayKey: ag.dailySnapshotSchedule.lastCompletedDayKey }
        : {}),
      lastRunAt: nowSec,
      lastFailureDayKey: wc.dayKey,
      lastFailureAt: nowSec,
      retryCount,
      nextRetryAt: nowSec + backoffSec,
    };
  }
  store.persist();
  return record;
}

/**
 * Background worker that ensures verified Groth16 proofs exist immediately on startup
 * and runs the full proportional MultiSplitter snapshot + RISC Zero proving + Arweave/Solana
 * anchoring daily at 03:00 AM Eastern Time (`America/New_York`).
 */
export class DailyEpochSnapshotWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly store: FtdpStore,
    private readonly opts: { evmRelayer?: EvmShareRelayer; env?: NodeJS.ProcessEnv; pollIntervalMs?: number } = {}
  ) {}

  start(): void {
    this.stop();
    const env = this.opts.env || process.env;
    const cfg = resolveDailyScheduleConfig(env);
    const ag = ensureAgenticState(this.store);
    if (!ag.dailySnapshotSchedule) {
      ag.dailySnapshotSchedule = {
        timeZone: cfg.timeZone,
        hour: cfg.hour,
        minute: cfg.minute,
      };
      this.store.persist();
    }

    // Immediate startup proof warmup (ensures 4/4 Groth16 proofs exist right after cold restart)
    try {
      const warmup = proveAllUnionsEpochGroth16({
        store: this.store,
        nowSec: Math.floor(Date.now() / 1000),
        force: false,
      });
      console.log(
        JSON.stringify({
          level: "info",
          msg: "DailyEpochSnapshotWorker startup Groth16 warmup complete",
          provedCount: warmup.provedCount,
          skippedCount: warmup.skippedCount,
          totalUnions: warmup.totalUnions,
          schedule: `${String(cfg.hour).padStart(2, "0")}:${String(cfg.minute).padStart(2, "0")} ${cfg.timeZone}`,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "DailyEpochSnapshotWorker warmup failed",
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }

    const tick = () => {
      if (this.running) return;
      const nowMs = Date.now();
      const latestAg = ensureAgenticState(this.store);
      if (
        !shouldRunDailySnapshot({
          nowMs,
          lastCompletedDayKey: latestAg.dailySnapshotSchedule?.lastCompletedDayKey,
          nextRetryAt: latestAg.dailySnapshotSchedule?.nextRetryAt,
          timeZone: cfg.timeZone,
          hour: cfg.hour,
          minute: cfg.minute,
        })
      ) {
        return;
      }
      this.running = true;
      const runNowSec = Math.floor(nowMs / 1000);
      void runDailyEpochSnapshotAndSettle({
        store: this.store,
        nowSec: runNowSec,
        trigger: "scheduled",
        force: false,
        env,
        evmRelayer: this.opts.evmRelayer,
      })
        .then((snap) => {
          console.log(
            JSON.stringify({
              level: "info",
              msg: "DailyEpochSnapshotWorker completed daily snapshot",
              snapshotId: snap.snapshotId,
              dayKey: snap.dayKey,
              anchorStatus: snap.anchorStatus,
              unionCount: snap.unionCount,
              provedCount: snap.provedCount,
              arweaveTxId: snap.arweaveTxId || null,
              solanaAnchorTx: snap.solanaAnchorTx || null,
            })
          );
        })
        .catch((err) => {
          const errAg = ensureAgenticState(this.store);
          const wc = getWallClockInZone(nowMs, cfg.timeZone);
          const prevRetry =
            errAg.dailySnapshotSchedule?.lastFailureDayKey === wc.dayKey
              ? errAg.dailySnapshotSchedule?.retryCount ?? 0
              : 0;
          const retryCount = Math.min(20, prevRetry + 1);
          const backoffSec = Math.min(6 * 3600, 60 * 2 ** Math.min(retryCount - 1, 9));
          errAg.dailySnapshotSchedule = {
            timeZone: cfg.timeZone,
            hour: cfg.hour,
            minute: cfg.minute,
            ...(errAg.dailySnapshotSchedule?.lastCompletedDayKey
              ? { lastCompletedDayKey: errAg.dailySnapshotSchedule.lastCompletedDayKey }
              : {}),
            lastRunAt: runNowSec,
            lastFailureDayKey: wc.dayKey,
            lastFailureAt: runNowSec,
            retryCount,
            nextRetryAt: runNowSec + backoffSec,
          };
          this.store.persist();
          console.error(
            JSON.stringify({
              level: "error",
              msg: "DailyEpochSnapshotWorker daily snapshot failed",
              retryCount,
              nextRetryAt: runNowSec + backoffSec,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        })
        .finally(() => {
          this.running = false;
        });
    };

    const pollMs = Math.max(5_000, this.opts.pollIntervalMs ?? 30_000);
    this.timer = setInterval(tick, pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
