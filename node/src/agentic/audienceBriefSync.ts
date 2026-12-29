import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import {
  CANONICAL_DATA_UNION_IDS,
  ensureAgenticState,
  resolveCanonicalUnionId,
} from "./agenticStore";
import {
  listKAnonymousRetargetingCohorts,
  listWarmCategoryPools,
  RETARGETING_COHORT_K_THRESHOLD,
} from "./retargeting";
import { emitSignedWebhookEvent, signWebhookPayload, WebhookDispatchResult } from "./webhooks";
import { safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";

export interface UnionAudienceBrief {
  schema: "ftdp-audience-brief.v1";
  unionId: string;
  unionName: string;
  epochWeek: string;
  kThreshold: number;
  mechanism: "discrete-gaussian-zcdp";
  piiFields: 0;
  emailsExposed: 0;
  regionFilter?: {
    requestedRegion: string;
    resolvedRegion: string;
    regionRolledUp: boolean;
    regionRollupReason?: "subregion_below_k_threshold" | "country_below_k_threshold";
  };
  suppressedCohorts: number;
  suppressedWarmPools: number;
  cohorts: Array<{
    cohortKey: string;
    unionId: string;
    topic: string;
    intentStage: string;
    region?: string;
    epochWeek: string;
    noisySignalVolume: number;
    kSatisfied: true;
  }>;
  warmPools: Array<{
    poolKey: string;
    unionId: string;
    category: string;
    stage: string;
    dayBucket: string;
    merchantCount: number;
    noisyEventVolume: number;
    kSatisfied: true;
  }>;
  activeOffersCount: number;
  topTopics: string[];
  briefHash: string;
  generatedAt: number;
}

export function buildUnionAudienceBrief(params: {
  store: FtdpStore;
  unionId: string;
  region?: string;
  nowSec: number;
}): { ok: true; brief: UnionAudienceBrief } | { ok: false; status: number; error: string } {
  const { store, region, nowSec } = params;
  const canonicalId = resolveCanonicalUnionId(params.unionId);
  const ag = ensureAgenticState(store);
  if (!Object.hasOwn(ag.unionCatalog, canonicalId)) {
    return { ok: false, status: 404, error: `Unknown Data Union: ${params.unionId}` };
  }
  const unionProfile = ag.unionCatalog[canonicalId];
  const cohortRes = listKAnonymousRetargetingCohorts({
    store,
    unionId: canonicalId,
    region,
    nowSec,
  });
  const warmRes = listWarmCategoryPools({
    store,
    unionId: canonicalId,
    nowSec,
  });
  const activeOffersCount = Object.values(ag.retargetingOffers || {}).filter(
    (o) => o.active && o.expiresAt > nowSec && o.unionId === canonicalId
  ).length;
  const topTopics = Array.from(
    new Set([
      ...cohortRes.cohorts.map((c) => c.topic),
      ...warmRes.pools.map((p) => p.category),
    ])
  ).slice(0, 12);

  const hashPayload = {
    schema: "ftdp-audience-brief.v1",
    unionId: canonicalId,
    epochWeek: cohortRes.epochWeek,
    kThreshold: RETARGETING_COHORT_K_THRESHOLD,
    regionFilter: cohortRes.regionFilter || null,
    cohorts: cohortRes.cohorts,
    warmPools: warmRes.pools,
    activeOffersCount,
  };
  const briefHash = `0x${crypto
    .createHash("sha256")
    .update(JSON.stringify(hashPayload), "utf8")
    .digest("hex")}`;

  const brief: UnionAudienceBrief = {
    schema: "ftdp-audience-brief.v1",
    unionId: canonicalId,
    unionName: unionProfile.name,
    epochWeek: cohortRes.epochWeek,
    kThreshold: RETARGETING_COHORT_K_THRESHOLD,
    mechanism: "discrete-gaussian-zcdp",
    piiFields: 0,
    emailsExposed: 0,
    ...(cohortRes.regionFilter ? { regionFilter: cohortRes.regionFilter } : {}),
    suppressedCohorts: cohortRes.suppressedCohorts,
    suppressedWarmPools: warmRes.suppressedPools,
    cohorts: cohortRes.cohorts,
    warmPools: warmRes.pools,
    activeOffersCount,
    topTopics,
    briefHash,
    generatedAt: nowSec,
  };
  return { ok: true, brief };
}

export interface AudienceBriefSyncItemResult {
  unionId: string;
  briefHash: string;
  cohortCount: number;
  warmPoolCount: number;
  skippedReason?: "below_k_threshold" | "unchanged";
  webhookDeliveries: WebhookDispatchResult[];
  directPanoramaDelivery?: {
    delivered: boolean;
    statusCode?: number;
    error?: string;
  };
}

function sanitizeDirectError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/timeout|abort/i.test(raw)) return "Delivery timed out";
  if (/private|loopback|metadata|blocked|ssrf|https/i.test(raw)) {
    return "Blocked by outbound HTTPS safety policy";
  }
  return raw.replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").slice(0, 120) || "Webhook delivery failed";
}

export async function syncAudienceBriefsToWebhooks(params: {
  store: FtdpStore;
  unionIds?: string[];
  region?: string;
  force?: boolean;
  nowSec: number;
  piiCrypto?: PiiEnvelopeCrypto;
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
  directWebhookUrl?: string;
  directWebhookSecret?: string;
}): Promise<{
  syncedCount: number;
  skippedCount: number;
  results: AudienceBriefSyncItemResult[];
}> {
  const {
    store,
    region,
    force = false,
    nowSec,
    piiCrypto,
    fetchOpts,
    directWebhookUrl,
    directWebhookSecret,
  } = params;
  const ag = ensureAgenticState(store);
  if (!ag.lastAudienceBriefHashes) ag.lastAudienceBriefHashes = {};

  const targetUnionIds =
    Array.isArray(params.unionIds) && params.unionIds.length > 0
      ? Array.from(new Set(params.unionIds.map(resolveCanonicalUnionId)))
      : Array.from(CANONICAL_DATA_UNION_IDS);

  const results: AudienceBriefSyncItemResult[] = [];
  let syncedCount = 0;
  let skippedCount = 0;
  let hashesChanged = false;

  const trimmedDirectUrl = String(directWebhookUrl || "").trim();
  const trimmedDirectSecret = String(directWebhookSecret || "").trim();

  for (const uid of targetUnionIds) {
    const built = buildUnionAudienceBrief({ store, unionId: uid, region, nowSec });
    if (!built.ok) continue;
    const { brief } = built;

    if (!force && brief.cohorts.length === 0 && brief.warmPools.length === 0) {
      skippedCount += 1;
      results.push({
        unionId: brief.unionId,
        briefHash: brief.briefHash,
        cohortCount: 0,
        warmPoolCount: 0,
        skippedReason: "below_k_threshold",
        webhookDeliveries: [],
      });
      continue;
    }

    const dedupeKey = `${brief.unionId}:${region ? region.toUpperCase() : "ALL"}`;
    const prevHash = Object.hasOwn(ag.lastAudienceBriefHashes, dedupeKey)
      ? ag.lastAudienceBriefHashes[dedupeKey]
      : undefined;
    if (!force && prevHash === brief.briefHash) {
      skippedCount += 1;
      results.push({
        unionId: brief.unionId,
        briefHash: brief.briefHash,
        cohortCount: brief.cohorts.length,
        warmPoolCount: brief.warmPools.length,
        skippedReason: "unchanged",
        webhookDeliveries: [],
      });
      continue;
    }

    const webhookDeliveries = await emitSignedWebhookEvent(
      store,
      "union.audience_brief_updated",
      brief as unknown as Record<string, unknown>,
      nowSec,
      fetchOpts,
      piiCrypto
    );

    let directPanoramaDelivery: AudienceBriefSyncItemResult["directPanoramaDelivery"];
    if (trimmedDirectUrl) {
      if (trimmedDirectSecret.length < 16) {
        directPanoramaDelivery = {
          delivered: false,
          error: "FTDP_PANORAMA_BRIEF_WEBHOOK_SECRET must be at least 16 characters",
        };
      } else {
        const envelope = {
          event: "union.audience_brief_updated",
          protocol: "FTDP",
          timestamp: nowSec,
          data: brief,
        };
        const bodyJson = JSON.stringify(envelope);
        const signature = signWebhookPayload(trimmedDirectSecret, nowSec, bodyJson);
        try {
          const res = await safeOutboundFetch(trimmedDirectUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-FTDP-Event": "union.audience_brief_updated",
              "X-FTDP-Timestamp": String(nowSec),
              "X-FTDP-Signature": signature,
              "X-FTDP-Brief-Hash": brief.briefHash,
            },
            body: bodyJson,
            timeoutMs: fetchOpts?.timeoutMs ?? 5000,
            lookupAll: fetchOpts?.lookupAll,
            fetchImpl: fetchOpts?.fetchImpl,
          });
          directPanoramaDelivery = { delivered: res.ok, statusCode: res.status };
        } catch (err) {
          directPanoramaDelivery = { delivered: false, error: sanitizeDirectError(err) };
        }
      }
    }

    const anyDelivered =
      webhookDeliveries.some((d) => d.delivered) ||
      Boolean(directPanoramaDelivery?.delivered);
    if (anyDelivered || (!trimmedDirectUrl && webhookDeliveries.length === 0)) {
      ag.lastAudienceBriefHashes[dedupeKey] = brief.briefHash;
      hashesChanged = true;
    }
    syncedCount += 1;
    results.push({
      unionId: brief.unionId,
      briefHash: brief.briefHash,
      cohortCount: brief.cohorts.length,
      warmPoolCount: brief.warmPools.length,
      webhookDeliveries,
      ...(directPanoramaDelivery ? { directPanoramaDelivery } : {}),
    });
  }

  if (hashesChanged) {
    store.persist();
  }
  return { syncedCount, skippedCount, results };
}

export class AudienceBriefSyncWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly store: FtdpStore,
    private readonly opts: {
      piiCrypto?: PiiEnvelopeCrypto;
      directWebhookUrl?: string;
      directWebhookSecret?: string;
      fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
    } = {}
  ) {}

  start(intervalMs = 3_600_000): void {
    if (this.timer) return;
    const safeMs = Math.max(60_000, Math.floor(intervalMs));
    const tick = () => {
      if (this.running) return;
      this.running = true;
      const nowSec = Math.floor(Date.now() / 1000);
      void syncAudienceBriefsToWebhooks({
        store: this.store,
        nowSec,
        piiCrypto: this.opts.piiCrypto,
        fetchOpts: this.opts.fetchOpts,
        directWebhookUrl: this.opts.directWebhookUrl,
        directWebhookSecret: this.opts.directWebhookSecret,
      })
        .then((out) => {
          if (out.syncedCount > 0) {
            console.log(
              JSON.stringify({
                level: "info",
                msg: "AudienceBriefSyncWorker synced k>=20 audience briefs",
                syncedCount: out.syncedCount,
                skippedCount: out.skippedCount,
              })
            );
          }
        })
        .catch((err) => {
          console.error(
            JSON.stringify({
              level: "error",
              msg: "AudienceBriefSyncWorker failed",
              error: err instanceof Error ? err.message : String(err),
            })
          );
        })
        .finally(() => {
          this.running = false;
        });
    };
    this.timer = setInterval(tick, safeMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
