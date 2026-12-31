import crypto from "crypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, resolveCanonicalUnionId } from "./agenticStore";
import { isConsentRevoked } from "./forceRevoke";
import { scanForRawPii } from "./piiGuard";
import { normalizeRegionCohort } from "./privacyMath";
import { getContributorCountForUnion, X402_K_THRESHOLD } from "./x402";

export const PILOT_MIN_K_THRESHOLD = X402_K_THRESHOLD; // 20
export const MAX_PILOT_OBSERVATIONS = 500;

export interface PilotCohortMetricsInput {
  impressions: number;
  clicks: number;
  conversions: number;
  spendUsd?: number;
  cpaUsd?: number | null;
}

export interface PilotCohortMetrics {
  impressions: number;
  clicks: number;
  ctr: number | null;
  conversions: number;
  cvr: number | null;
  spendUsd: number | null;
  cpaUsd: number | null;
}

export interface StoredPilotObservation {
  observationId: string;
  unionId: string;
  campaignLabel: string;
  region?: string;
  cohortSize: number;
  windowStart: number;
  windowEnd: number;
  ftdpIntent: PilotCohortMetrics;
  baselineContextual: PilotCohortMetrics;
  lift: {
    ctrDeltaPct: number | null;
    cvrDeltaPct: number | null;
    cpaDeltaPct: number | null;
  };
  piiFields: 0;
  recordedAt: number;
}

interface PilotStateFields {
  pilotObservations?: StoredPilotObservation[];
}

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "unionId",
  "campaignLabel",
  "region",
  "cohortSize",
  "windowStart",
  "windowEnd",
  "ftdpIntent",
  "baselineContextual",
  "piiFields",
]);

const ALLOWED_METRIC_KEYS = new Set([
  "impressions",
  "clicks",
  "conversions",
  "spendUsd",
  "cpaUsd",
]);

const URL_OR_EMAIL_RE = /(?:https?:\/\/|www\.|@)/i;

function getPilotState(store: FtdpStore): ReturnType<typeof ensureAgenticState> & PilotStateFields {
  const ag = ensureAgenticState(store) as ReturnType<typeof ensureAgenticState> & PilotStateFields;
  if (!Array.isArray(ag.pilotObservations)) ag.pilotObservations = [];
  return ag;
}

function roundRatio(num: number, den: number): number | null {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return null;
  return Number((num / den).toFixed(6));
}

function roundPctDelta(ftdpVal: number | null, baseVal: number | null): number | null {
  if (ftdpVal === null || baseVal === null || baseVal <= 0) return null;
  return Number((((ftdpVal - baseVal) / baseVal) * 100).toFixed(2));
}

function parseMetricBlock(
  raw: unknown,
  label: string
): { ok: true; metrics: PilotCohortMetrics } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: `${label} must be a JSON object` };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_METRIC_KEYS.has(key)) {
      return { ok: false, error: `pii_forbidden: unrecognized field "${label}.${key}"` };
    }
  }
  const impressions = obj.impressions;
  const clicks = obj.clicks;
  const conversions = obj.conversions;
  if (
    typeof impressions !== "number" ||
    !Number.isInteger(impressions) ||
    impressions < 0 ||
    typeof clicks !== "number" ||
    !Number.isInteger(clicks) ||
    clicks < 0 ||
    typeof conversions !== "number" ||
    !Number.isInteger(conversions) ||
    conversions < 0
  ) {
    return {
      ok: false,
      error: `${label} requires non-negative integer impressions, clicks, and conversions`,
    };
  }
  if (clicks > impressions) {
    return { ok: false, error: `${label}.clicks cannot exceed impressions` };
  }
  if (conversions > clicks) {
    return { ok: false, error: `${label}.conversions cannot exceed clicks` };
  }

  let spendUsd: number | null = null;
  if (obj.spendUsd !== undefined && obj.spendUsd !== null) {
    if (typeof obj.spendUsd !== "number" || !Number.isFinite(obj.spendUsd) || obj.spendUsd < 0) {
      return { ok: false, error: `${label}.spendUsd must be a non-negative number` };
    }
    spendUsd = Number(obj.spendUsd.toFixed(2));
  }

  let cpaUsd: number | null = null;
  if (spendUsd !== null && conversions > 0) {
    cpaUsd = Number((spendUsd / conversions).toFixed(2));
  } else if (obj.cpaUsd !== undefined && obj.cpaUsd !== null) {
    if (typeof obj.cpaUsd !== "number" || !Number.isFinite(obj.cpaUsd) || obj.cpaUsd < 0) {
      return { ok: false, error: `${label}.cpaUsd must be a non-negative number` };
    }
    cpaUsd = Number(obj.cpaUsd.toFixed(2));
  }

  return {
    ok: true,
    metrics: {
      impressions,
      clicks,
      ctr: roundRatio(clicks, impressions),
      conversions,
      cvr: roundRatio(conversions, clicks),
      spendUsd,
      cpaUsd,
    },
  };
}

function countDistinctNonRevokedActors(store: FtdpStore, unionId: string): number {
  const ag = ensureAgenticState(store);
  const actors = new Set<string>();
  const union = store.state.unions[unionId];
  const depIds = union ? union.deploymentIds : [];
  for (const depId of depIds) {
    for (const chunk of store.iterateAnonRecords(depId, { batchSize: 1000 })) {
      for (const rec of chunk) {
        const uid = rec.meta.uidHash || "";
        if (!uid || rec.anon.syntheticCohort === true) continue;
        if (isConsentRevoked(store, { unionId, uidHash: uid })) continue;
        actors.add(`u:${uid}`);
        if (actors.size >= PILOT_MIN_K_THRESHOLD) return actors.size;
      }
    }
  }
  for (const sig of ag.signals[unionId] || []) {
    if (sig.publisherId && isConsentRevoked(store, { unionId, uidHash: sig.publisherId })) continue;
    actors.add(sig.publisherId ? `p:${sig.publisherId}` : `s:${sig.signalId}`);
    if (actors.size >= PILOT_MIN_K_THRESHOLD) return actors.size;
  }
  return actors.size;
}

/**
 * Ingests an operator-verified, zero-PII, k>=20 pilot campaign observation comparing
 * FTDP intent cohorts against baseline contextual traffic.
 */
export function recordPilotObservation(params: {
  store: FtdpStore;
  rawBody: unknown;
  nowSec: number;
}):
  | { ok: true; status: 201; observation: StoredPilotObservation }
  | { ok: false; status: number; error: string; message: string } {
  const { store, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_observation",
      message: "Observation body must be a JSON object",
    };
  }
  const obj = rawBody as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      return {
        ok: false,
        status: 400,
        error: "pii_forbidden",
        message: `Field "${key}" is prohibited on zero-PII pilot observations`,
      };
    }
  }
  if (obj.piiFields !== undefined && obj.piiFields !== 0) {
    return {
      ok: false,
      status: 400,
      error: "pii_forbidden",
      message: "piiFields must equal 0",
    };
  }
  const piiHit = scanForRawPii(obj, "pilot_observation");
  if (piiHit) {
    return {
      ok: false,
      status: 400,
      error: "pii_forbidden",
      message: `pii_forbidden: ${piiHit.reason} in "${piiHit.field}"`,
    };
  }

  const ag = getPilotState(store);
  const rawUnionId = typeof obj.unionId === "string" ? obj.unionId.trim() : "";
  if (!rawUnionId) {
    return { ok: false, status: 400, error: "missing_union_id", message: "unionId is required" };
  }
  const unionId = resolveCanonicalUnionId(rawUnionId);
  if (!Object.hasOwn(ag.unionCatalog, unionId)) {
    return { ok: false, status: 404, error: "union_not_found", message: `Data Union "${rawUnionId}" not found` };
  }

  const campaignLabel = typeof obj.campaignLabel === "string" ? obj.campaignLabel.trim() : "";
  if (!campaignLabel || campaignLabel.length < 2 || campaignLabel.length > 80 || URL_OR_EMAIL_RE.test(campaignLabel)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_campaign_label",
      message: "campaignLabel must be a 2-80 character zero-PII label without URLs or emails",
    };
  }

  const cohortSize = obj.cohortSize;
  if (typeof cohortSize !== "number" || !Number.isInteger(cohortSize) || cohortSize < PILOT_MIN_K_THRESHOLD) {
    return {
      ok: false,
      status: 400,
      error: "k_anonymity_violation",
      message: `cohortSize must be an integer >= ${PILOT_MIN_K_THRESHOLD}`,
    };
  }

  const regionNorm = normalizeRegionCohort(obj.region);
  if (obj.region !== undefined && regionNorm === null) {
    return {
      ok: false,
      status: 400,
      error: "pii_forbidden",
      message: "region must be a valid ISO-2 country or approved subregion cohort",
    };
  }

  const windowEnd =
    typeof obj.windowEnd === "number" && Number.isInteger(obj.windowEnd) && obj.windowEnd > 0
      ? obj.windowEnd
      : nowSec;
  const windowStart =
    typeof obj.windowStart === "number" && Number.isInteger(obj.windowStart) && obj.windowStart > 0
      ? obj.windowStart
      : windowEnd - 7 * 86_400;
  if (windowStart > windowEnd) {
    return {
      ok: false,
      status: 400,
      error: "invalid_window",
      message: "windowStart must be <= windowEnd",
    };
  }

  const ftdpParsed = parseMetricBlock(obj.ftdpIntent, "ftdpIntent");
  if (!ftdpParsed.ok) {
    return {
      ok: false,
      status: 400,
      error: ftdpParsed.error.startsWith("pii_forbidden") ? "pii_forbidden" : "invalid_metrics",
      message: ftdpParsed.error,
    };
  }
  const baseParsed = parseMetricBlock(obj.baselineContextual, "baselineContextual");
  if (!baseParsed.ok) {
    return {
      ok: false,
      status: 400,
      error: baseParsed.error.startsWith("pii_forbidden") ? "pii_forbidden" : "invalid_metrics",
      message: baseParsed.error,
    };
  }

  const observation: StoredPilotObservation = {
    observationId: `pobs_${crypto.randomBytes(8).toString("hex")}`,
    unionId,
    campaignLabel,
    ...(typeof regionNorm === "string" ? { region: regionNorm } : {}),
    cohortSize,
    windowStart,
    windowEnd,
    ftdpIntent: ftdpParsed.metrics,
    baselineContextual: baseParsed.metrics,
    lift: {
      ctrDeltaPct: roundPctDelta(ftdpParsed.metrics.ctr, baseParsed.metrics.ctr),
      cvrDeltaPct: roundPctDelta(ftdpParsed.metrics.cvr, baseParsed.metrics.cvr),
      cpaDeltaPct: roundPctDelta(ftdpParsed.metrics.cpaUsd, baseParsed.metrics.cpaUsd),
    },
    piiFields: 0,
    recordedAt: nowSec,
  };

  ag.pilotObservations!.push(observation);
  if (ag.pilotObservations!.length > MAX_PILOT_OBSERVATIONS) {
    ag.pilotObservations = ag.pilotObservations!.slice(-MAX_PILOT_OBSERVATIONS);
  }
  store.persist();

  return { ok: true, status: 201, observation };
}

/**
 * Returns honest live node telemetry + k>=20 pilot campaign attribution observations.
 * NEVER fabricates live campaign metrics — when no observations exist yet, returns
 * `livePilotRows: []`, `dataStatus: "awaiting_pilot_data"`, and an explicitly tagged
 * `illustrativeTemplate` with null placeholders.
 */
export function buildPilotAttributionSummary(params: {
  store: FtdpStore;
  unionId?: string;
  nowSec: number;
}): { ok: true; summary: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const { store, nowSec } = params;
  const ag = getPilotState(store);

  let targetUnionIds: string[];
  if (params.unionId && params.unionId.trim()) {
    const canonical = resolveCanonicalUnionId(params.unionId.trim());
    if (!Object.hasOwn(ag.unionCatalog, canonical)) {
      return { ok: false, status: 404, error: `Data Union "${params.unionId}" not found` };
    }
    targetUnionIds = [canonical];
  } else {
    targetUnionIds = Object.keys(ag.unionCatalog);
  }

  let totalSignals = 0;
  let kClearedUnions = 0;
  let latestSignalTs = 0;
  const contributorSet = new Set<string>();

  for (const uid of targetUnionIds) {
    const profile = ag.unionCatalog[uid];
    const union = store.state.unions[uid];
    const depIds = union?.deploymentIds || [];
    let depEvents = 0;
    for (const depId of depIds) {
      depEvents += store.getRecordCount(depId);
      const latestDepTs = store.getLatestTimestamp(depId);
      if (latestDepTs > latestSignalTs) latestSignalTs = latestDepTs;
      contributorSet.add(`dep:${depId}`);
    }
    const pubCounts = ag.publisherSignalCounts[uid] || {};
    for (const pubId of Object.keys(pubCounts)) {
      contributorSet.add(`pub:${pubId}`);
    }
    const sigArr = ag.signals[uid] || [];
    if (sigArr.length > 0) {
      const lastSigTs = sigArr[sigArr.length - 1]?.receivedAt || 0;
      if (lastSigTs > latestSignalTs) latestSignalTs = lastSigTs;
    }
    if ((profile?.stats?.lastSignalAt || 0) > latestSignalTs) {
      latestSignalTs = profile.stats.lastSignalAt;
    }
    totalSignals += Math.max(profile?.stats?.signalCount || 0, 0) + depEvents;
    if (countDistinctNonRevokedActors(store, uid) >= PILOT_MIN_K_THRESHOLD) {
      kClearedUnions += 1;
    }
    // Keep helper referenced cleanly for consistent contributor visibility
    void getContributorCountForUnion(store, uid);
  }

  let piiRejections = 0;
  let botOrRateLimitRejections = 0;
  for (const metric of Object.values(ag.kya || {})) {
    piiRejections += Math.max(0, Math.floor(metric.policyViolations || 0));
    botOrRateLimitRejections += Math.max(0, Math.floor(metric.rateLimitHits || 0));
  }

  const freshnessLagSec = latestSignalTs > 0 ? Math.max(0, nowSec - latestSignalTs) : null;

  const livePilotRows = (ag.pilotObservations || [])
    .filter((obs) => obs.cohortSize >= PILOT_MIN_K_THRESHOLD && targetUnionIds.includes(obs.unionId))
    .sort((a, b) => b.recordedAt - a.recordedAt);

  const hasLivePilots = livePilotRows.length > 0;

  return {
    ok: true,
    summary: {
      scope: targetUnionIds.length === 1 ? targetUnionIds[0] : "network",
      evaluatedAt: nowSec,
      piiFields: 0,
      kThreshold: PILOT_MIN_K_THRESHOLD,
      dataStatus: hasLivePilots ? "live_pilot_data" : "awaiting_pilot_data",
      telemetry: {
        freshnessLagSec,
        totalSignals,
        activeContributors: contributorSet.size,
        kClearedUnions,
        totalUnionsEvaluated: targetUnionIds.length,
        piiRejections,
        botOrRateLimitRejections,
      },
      livePilotRows,
      illustrativeTemplate: {
        isIllustrative: true,
        notice: "Illustrative schema template only — NOT live campaign data. Real rows appear once operator-verified k>=20 pilot observations are ingested.",
        rows: [
          {
            campaignLabel: "Sample Intent vs Contextual Pilot (Placeholder)",
            unionId: targetUnionIds[0] || "ftdp-panorama-behavioral-ad-union",
            cohortSize: null,
            ftdpIntent: {
              impressions: null,
              clicks: null,
              ctr: null,
              conversions: null,
              cvr: null,
              spendUsd: null,
              cpaUsd: null,
            },
            baselineContextual: {
              impressions: null,
              clicks: null,
              ctr: null,
              conversions: null,
              cvr: null,
              spendUsd: null,
              cpaUsd: null,
            },
            lift: {
              ctrDeltaPct: null,
              cvrDeltaPct: null,
              cpaDeltaPct: null,
            },
          },
        ],
      },
    },
  };
}
