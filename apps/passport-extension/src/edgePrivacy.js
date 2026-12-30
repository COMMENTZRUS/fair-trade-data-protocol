/**
 * Living History App — Edge Local Differential Privacy (LDP) & Ephemeral Node Rotation (v3.14.0, MIT)
 *
 * Defends users against linkage and reconstruction attacks BEFORE any anonymous trend
 * leaves the browser:
 *   1. Clamps per-topic counts (<= 3) and total batch weight (<= 12) per 15-minute rollup.
 *   2. Applies exact k-ary Randomized Response (k-RR) over the canonical topic taxonomy so
 *      even the FTDP server cannot be certain which single topic a user actually visited.
 *   3. Rotates the outbound `nodeId` every 6 hours via SHA-256 over a local random seed
 *      plus the 6-hour epoch bucket, eliminating long-term cross-batch linkability.
 */

export const EDGE_DP_DEFAULT_EPSILON = 3.0;
export const EDGE_CLAMP_MAX_PER_TOPIC = 3;
export const EDGE_CLAMP_MAX_TOTAL = 12;
export const EPHEMERAL_EPOCH_HOURS = 6;

function defaultRandomFloat() {
  const arr = new Uint32Array(1);
  globalThis.crypto.getRandomValues(arr);
  return arr[0] / 4294967296;
}

/**
 * Derives a rotating, non-linkable `node_<24 hex>` ID scoped to a 6-hour epoch bucket.
 * The local seed never leaves the user's device.
 */
export async function deriveEphemeralNodeId(
  localSeed,
  nowMs = Date.now(),
  epochHours = EPHEMERAL_EPOCH_HOURS
) {
  const safeHours = Math.max(1, Number(epochHours) || EPHEMERAL_EPOCH_HOURS);
  const bucket = Math.floor(nowMs / (safeHours * 3600 * 1000));
  const input = new TextEncoder().encode(`ftdp:ephemeral:${String(localSeed || "seed")}:${bucket}`);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `node_${hex.slice(0, 24)}`;
}

/**
 * Clamps per-topic and total batch signal counts locally before transmission.
 */
export function clampEdgeBatchItems(items, opts = {}) {
  const maxPerTopic = Math.max(1, Math.min(25, Math.floor(opts.maxPerTopic ?? EDGE_CLAMP_MAX_PER_TOPIC)));
  const maxTotal = Math.max(maxPerTopic, Math.min(100, Math.floor(opts.maxTotal ?? EDGE_CLAMP_MAX_TOTAL)));
  const merged = new Map();

  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw !== "object") continue;
    const topic = String(raw.topic || "").trim().toLowerCase();
    if (!topic) continue;
    const intentChannel = String(raw.intentChannel || "web").trim().toLowerCase() || "web";
    const intentStage = String(raw.intentStage || "open-web").trim().toLowerCase() || "open-web";
    const count = Math.max(1, Math.floor(Number(raw.count || 1)));
    const key = `${topic}|${intentChannel}|${intentStage}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count = Math.min(maxPerTopic, existing.count + count);
    } else {
      merged.set(key, {
        topic,
        intentChannel,
        intentStage,
        count: Math.min(maxPerTopic, count),
      });
    }
  }

  const out = [];
  let total = 0;
  for (const entry of merged.values()) {
    if (total >= maxTotal) break;
    const allowed = Math.min(entry.count, maxTotal - total);
    if (allowed <= 0) continue;
    out.push({ ...entry, count: allowed });
    total += allowed;
  }
  return out;
}

/**
 * Exact k-ary Randomized Response (k-RR) over the canonical topic taxonomy:
 *   P(report = true topic)     = e^ε / (e^ε + K - 1)
 *   P(report = any other topic) = 1   / (e^ε + K - 1)
 */
export function applyEdgeRandomizedResponse(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const topics = Array.from(
    new Set(
      (Array.isArray(opts.topics) ? opts.topics : [])
        .map((t) => String(t || "").trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const epsilonRaw = Number(opts.epsilon ?? EDGE_DP_DEFAULT_EPSILON);
  const epsilon = Number.isFinite(epsilonRaw) ? Math.min(10, Math.max(0.5, epsilonRaw)) : EDGE_DP_DEFAULT_EPSILON;
  const rng = typeof opts.randomFn === "function" ? opts.randomFn : defaultRandomFloat;

  if (topics.length < 2) {
    return list.map((it) => ({
      topic: String(it.topic || "").trim().toLowerCase(),
      intentChannel: String(it.intentChannel || "web"),
      intentStage: String(it.intentStage || "open-web"),
      count: Math.max(1, Math.min(25, Math.floor(Number(it.count || 1)))),
    }));
  }

  const expEps = Math.exp(epsilon);
  const pTrue = expEps / (expEps + topics.length - 1);
  const merged = new Map();

  for (const it of list) {
    const originalTopic = String(it.topic || "").trim().toLowerCase();
    const intentChannel = String(it.intentChannel || "web");
    const intentStage = String(it.intentStage || "open-web");
    const count = Math.max(1, Math.min(25, Math.floor(Number(it.count || 1))));

    let outTopic = originalTopic;
    const draw = rng();
    if (draw >= pTrue || !topics.includes(originalTopic)) {
      const others = topics.filter((t) => t !== originalTopic);
      const pool = others.length > 0 ? others : topics;
      const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
      outTopic = pool[idx];
    }

    const key = `${outTopic}|${intentChannel}|${intentStage}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count = Math.min(25, existing.count + count);
    } else {
      merged.set(key, {
        topic: outTopic,
        intentChannel,
        intentStage,
        count,
      });
    }
  }

  return Array.from(merged.values());
}
