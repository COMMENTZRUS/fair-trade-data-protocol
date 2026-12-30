import crypto from "node:crypto";
import { createDeterministicByteStream } from "./privacyMath";

/**
 * Pure TypeScript implementations of published zero-PII open-source privacy & analytics algorithms:
 *   1. OpenDP / Google DP / Tumult Analytics — flexible-epsilon Laplace, bounded mean, exponential-mechanism quantiles, histogram
 *   2. Apache DataSketches — HyperLogLog (cardinality) & Theta Sketch KMV (cardinality + set overlap / Jaccard)
 *   3. SmartNoise Synth (MST-inspired) — DP 1-way + 2-way joint-marginal synthetic table generator
 *   4. Google Meridian / Meta Robyn — Zero-PII Marketing Mix Modeling (geometric adstock + Hill saturation + ridge NNLS)
 */

// =========================================================================
// 1. OpenDP / Google DP / Tumult Analytics — Flexible-Epsilon DP Primitives
// =========================================================================

const EPOCH_EPSILON_LOCKS = new WeakMap<object, Map<string, { epochId: number; epsilon: number }>>();
const MAX_EPOCH_EPSILON_LOCKS = 5_000;

/**
 * Locks a single caller-selected epsilon per `(store, scopeKey, epochId)` so callers cannot sweep
 * multiple epsilons inside one frozen hourly epoch to average independent Laplace noise draws
 * or subtract differently scaled draws sharing the same PRNG uniform quantiles.
 */
export function lockEpochEpsilon(
  store: object,
  scopeKey: string,
  epochId: number,
  requestedEpsilon: number
): { ok: true; epsilon: number } | { ok: false; lockedEpsilon: number } {
  const normEps = Number(requestedEpsilon.toFixed(2));
  let map = EPOCH_EPSILON_LOCKS.get(store);
  if (!map) {
    map = new Map();
    EPOCH_EPSILON_LOCKS.set(store, map);
  }
  const existing = map.get(scopeKey);
  if (existing && existing.epochId === epochId) {
    if (Math.abs(existing.epsilon - normEps) > 1e-9) {
      return { ok: false, lockedEpsilon: existing.epsilon };
    }
    return { ok: true, epsilon: existing.epsilon };
  }
  if (map.size >= MAX_EPOCH_EPSILON_LOCKS) {
    // Evict stale epoch entries first, then oldest inserted
    for (const [k, v] of map.entries()) {
      if (v.epochId < epochId) map.delete(k);
    }
    if (map.size >= MAX_EPOCH_EPSILON_LOCKS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }
  map.set(scopeKey, { epochId, epsilon: normEps });
  return { ok: true, epsilon: normEps };
}

function unitFloat(stream: { nextUInt32: () => number }): number {
  // 53-bit IEEE-754 uniform float in (0, 1) to avoid 32-bit tail/LSB artifacts in Laplace inverse-CDF
  const hi = stream.nextUInt32() >>> 5; // 27 bits
  const lo = stream.nextUInt32() >>> 6; // 26 bits
  return (hi * 0x4000000 + lo + 0.5) / 0x20000000000000;
}

export function dpLaplaceNoise(
  sensitivity: number,
  epsilon: number,
  stream: { nextUInt32: () => number }
): number {
  const safeEps = Math.max(0.05, Math.min(4.0, epsilon));
  const scale = Math.max(0, sensitivity) / safeEps;
  if (scale === 0) return 0;
  const u = unitFloat(stream) - 0.5;
  const sgn = u < 0 ? -1 : 1;
  return -scale * sgn * Math.log(Math.max(1e-12, 1 - 2 * Math.abs(u)));
}

export function dpBoundedMean(
  values: number[],
  lower: number,
  upper: number,
  epsilon: number,
  stream: { nextUInt32: () => number }
): { mean: number; noisyCount: number; epsilonUsed: number } {
  const safeEps = Math.max(0.05, Math.min(4.0, epsilon));
  const epsCount = safeEps * 0.3;
  const epsSum = safeEps * 0.7;
  const lo = Math.min(lower, upper);
  const hi = Math.max(lower, upper);
  const range = Math.max(1e-9, hi - lo);
  let clampedSum = 0;
  let valid = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    clampedSum += Math.max(lo, Math.min(hi, v));
    valid += 1;
  }
  const noisyCount = Math.max(1, valid + dpLaplaceNoise(1, epsCount, stream));
  const noisySum = clampedSum + dpLaplaceNoise(range, epsSum, stream);
  const mean = Math.max(lo, Math.min(hi, noisySum / noisyCount));
  return {
    mean: Number(mean.toFixed(2)),
    noisyCount: Math.round(noisyCount),
    epsilonUsed: safeEps,
  };
}

/**
 * Exponential Mechanism DP quantiles over `[lower, upper]` (OpenDP / Google DP `approx_quantiles` pattern).
 */
export function dpQuantiles(
  values: number[],
  lower: number,
  upper: number,
  quantiles: number[],
  epsilon: number,
  stream: { nextUInt32: () => number }
): Record<string, number> {
  const lo = Math.min(lower, upper);
  const hi = Math.max(lower, upper);
  const sorted = values
    .filter((v) => Number.isFinite(v))
    .map((v) => Math.max(lo, Math.min(hi, v)))
    .sort((a, b) => a - b);
  const out: Record<string, number> = {};
  if (sorted.length === 0 || quantiles.length === 0) return out;

  const perQBudget = Math.max(0.05, Math.min(4.0, epsilon)) / quantiles.length;
  const candidates = [lo, ...sorted, hi];
  const n = sorted.length;

  for (const q of quantiles) {
    const clampedQ = Math.max(0.01, Math.min(0.99, q));
    // Compute interval log-weights proportional to interval width * exp(-eps * |rank/n - q| * n / 2)
    const logWeights: number[] = [];
    let maxLogW = -Infinity;
    for (let i = 0; i < candidates.length - 1; i += 1) {
      const width = Math.max(1e-6, candidates[i + 1] - candidates[i]);
      const utility = -Math.abs(i - clampedQ * n);
      const logW = Math.log(width) + (perQBudget * utility) / 2;
      logWeights.push(logW);
      if (logW > maxLogW) maxLogW = logW;
    }
    let totalW = 0;
    const weights = logWeights.map((lw) => {
      const w = Math.exp(Math.max(-60, lw - maxLogW));
      totalW += w;
      return w;
    });
    let roll = unitFloat(stream) * totalW;
    let pickedIdx = weights.length - 1;
    for (let i = 0; i < weights.length; i += 1) {
      roll -= weights[i];
      if (roll <= 0) {
        pickedIdx = i;
        break;
      }
    }
    const left = candidates[pickedIdx];
    const right = candidates[pickedIdx + 1];
    const val = left + unitFloat(stream) * (right - left);
    out[`p${Math.round(clampedQ * 100)}`] = Number(val.toFixed(2));
  }
  return out;
}

export function dpNoisyHistogram(
  counts: Record<string, number>,
  epsilon: number,
  kThreshold: number,
  stream: { nextUInt32: () => number },
  sensitivity = 1
): { buckets: Record<string, number>; suppressedCount: number } {
  const safeEps = Math.max(0.05, Math.min(4.0, epsilon));
  const safeSens = Math.max(1, sensitivity);
  const out: Record<string, number> = {};
  let suppressedCount = 0;
  for (const [k, raw] of Object.entries(counts)) {
    const noisy = Math.round(raw + dpLaplaceNoise(safeSens, safeEps, stream));
    if (raw < kThreshold || noisy < kThreshold) {
      suppressedCount += 1;
      continue;
    }
    out[k] = noisy;
  }
  return { buckets: out, suppressedCount };
}

// =========================================================================
// 2. Apache DataSketches — HyperLogLog (HLL) & Theta Sketch (KMV)
// =========================================================================

function hash64(item: string, salt = "ftdp-sketch-v1"): bigint {
  const d = crypto.createHash("sha256").update(`${salt}:${item}`, "utf8").digest();
  return d.readBigUInt64BE(0);
}

/**
 * HyperLogLog probabilistic cardinality sketch (`p=10` => `m=1024` registers, ~3.2% standard error).
 * Supports lossless union merging without sharing raw identifiers.
 */
export class HllSketch {
  public readonly precision: number;
  public readonly registers: Uint8Array;

  constructor(precision = 10, registers?: Uint8Array) {
    this.precision = Math.max(4, Math.min(14, Math.floor(precision)));
    const m = 1 << this.precision;
    this.registers = registers ? Uint8Array.from(registers) : new Uint8Array(m);
  }

  add(item: string, salt?: string): void {
    const h = hash64(item, salt);
    const idx = Number(h >> BigInt(64 - this.precision));
    const rem = (h << BigInt(this.precision)) & ((1n << 64n) - 1n);
    // Count leading zeros in remaining (64 - p) bits + 1
    let rho = 1;
    const width = 64 - this.precision;
    for (let bit = width - 1; bit >= 0; bit -= 1) {
      if ((rem & (1n << BigInt(bit))) !== 0n) break;
      rho += 1;
    }
    if (rho > this.registers[idx]) this.registers[idx] = rho;
  }

  merge(other: HllSketch): HllSketch {
    if (other.precision !== this.precision) {
      throw new Error("HllSketch precision mismatch");
    }
    const merged = new Uint8Array(this.registers.length);
    for (let i = 0; i < merged.length; i += 1) {
      merged[i] = Math.max(this.registers[i], other.registers[i]);
    }
    return new HllSketch(this.precision, merged);
  }

  estimate(): number {
    const m = this.registers.length;
    const alpha = m === 16 ? 0.673 : m === 32 ? 0.697 : m === 64 ? 0.709 : 0.7213 / (1 + 1.079 / m);
    let invSum = 0;
    let zeros = 0;
    for (let i = 0; i < m; i += 1) {
      invSum += Math.pow(2, -this.registers[i]);
      if (this.registers[i] === 0) zeros += 1;
    }
    let raw = (alpha * m * m) / invSum;
    // Small-range linear counting correction
    if (raw <= 2.5 * m && zeros > 0) {
      raw = m * Math.log(m / zeros);
    }
    return Math.round(raw);
  }
}

/**
 * Apache DataSketches-style Theta Sketch (`k`-Minimum Values / KMV).
 * Estimates cardinality, union, intersection, and Jaccard similarity without exposing raw IDs.
 */
export class ThetaSketch {
  public readonly nominalK: number;
  private readonly hashes = new Set<bigint>();
  private theta = (1n << 64n) - 1n;

  constructor(nominalK = 512) {
    this.nominalK = Math.max(32, Math.min(4096, Math.floor(nominalK)));
  }

  add(item: string, salt?: string): void {
    const h = hash64(item, salt);
    if (h >= this.theta || this.hashes.has(h)) return;
    this.hashes.add(h);
    if (this.hashes.size > this.nominalK) {
      let maxVal = -1n;
      for (const v of this.hashes) {
        if (v > maxVal) maxVal = v;
      }
      this.hashes.delete(maxVal);
      this.theta = maxVal;
    }
  }

  estimate(): number {
    if (this.hashes.size === 0) return 0;
    const maxHash = Number((1n << 64n) - 1n);
    const thetaNum = Number(this.theta) / maxHash;
    if (thetaNum >= 0.999999999 && this.hashes.size < this.nominalK) {
      return this.hashes.size;
    }
    return Math.round(this.hashes.size / Math.max(1e-12, thetaNum));
  }

  overlap(other: ThetaSketch): {
    intersectionEstimate: number;
    unionEstimate: number;
    jaccard: number;
  } {
    const commonTheta = this.theta < other.theta ? this.theta : other.theta;
    const unionSet = new Set<bigint>();
    let intersectionCount = 0;
    for (const h of this.hashes) {
      if (h < commonTheta) unionSet.add(h);
    }
    for (const h of other.hashes) {
      if (h < commonTheta) {
        if (unionSet.has(h)) intersectionCount += 1;
        unionSet.add(h);
      }
    }
    const maxHash = Number((1n << 64n) - 1n);
    const thetaNum = Number(commonTheta) / maxHash;
    const isExact = thetaNum >= 0.999999999;
    const unionEst = isExact ? unionSet.size : Math.round(unionSet.size / Math.max(1e-12, thetaNum));
    const interEst = isExact ? intersectionCount : Math.round(intersectionCount / Math.max(1e-12, thetaNum));
    const jaccard = unionSet.size > 0 ? Number((intersectionCount / unionSet.size).toFixed(4)) : 0;
    return { intersectionEstimate: interEst, unionEstimate: unionEst, jaccard };
  }
}

// =========================================================================
// 3. SmartNoise Synth (MST-inspired) — 2-Way Marginal DP Synthetic Tables
// =========================================================================

export interface MarginalSourceRow {
  topic: string;
  intentStage?: string;
  engagementBucket: string;
  trafficChannel: string;
  deviceClass: string;
  regionCohort: string;
  activeReadSeconds?: number;
}

function sampleFromWeights(
  weights: Record<string, number>,
  fallback: string,
  stream: { nextUInt32: () => number }
): string {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  if (entries.length === 0) return fallback;
  const total = entries.reduce((acc, [, w]) => acc + w, 0);
  let cursor = unitFloat(stream) * total;
  for (const [k, w] of entries) {
    cursor -= w;
    if (cursor <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

function addNoiseSuppressAndClamp(
  table: Record<string, number>,
  epsilon: number,
  kThreshold: number,
  stream: { nextUInt32: () => number },
  sensitivity = 1
): Record<string, number> {
  const out: Record<string, number> = {};
  const safeK = Math.max(1, Math.floor(kThreshold));
  for (const [k, v] of Object.entries(table)) {
    if (v < safeK) continue;
    const noisy = v + dpLaplaceNoise(sensitivity, epsilon, stream);
    if (noisy < safeK) continue;
    out[k] = Math.max(0.25, noisy);
  }
  return out;
}

/**
 * MST-inspired DP 1-way + 2-way joint-marginal synthesizer:
 * Splits `epsilon` across the root 1-way `topic` marginal and 2-way conditional marginals
 * rooted on `topic` (forming a star spanning tree over schema attributes), suppressing buckets
 * below `kThreshold` and sampling correlated synthetic twin rows without storing or outputting raw rows.
 */
export function synthesizeDpMstRows(params: {
  sourceRows: MarginalSourceRow[];
  unionId: string;
  epochId: number;
  rowCount: number;
  epsilon: number;
  secret: string;
  kThreshold?: number;
  sensitivity?: number;
}): Array<Record<string, unknown>> {
  const { sourceRows, unionId, epochId, rowCount, secret } = params;
  const kThreshold = Math.max(20, Math.floor(params.kThreshold ?? 20));
  const sensitivity = Math.max(1, Math.floor(params.sensitivity ?? 1));
  const safeEps = Math.max(0.1, Math.min(2.0, params.epsilon));
  const stream = createDeterministicByteStream(secret, `dp-mst:${unionId}:${epochId}:${safeEps.toFixed(2)}`);
  if (sourceRows.length < kThreshold) return [];

  // Allocate budget: 20% root topic marginal, 15% each across 5 conditional edges + 5% mean dwell
  const epsTopic = safeEps * 0.2;
  const epsEdge = safeEps * 0.15;
  const epsRead = safeEps * 0.05;

  const topicCounts: Record<string, number> = {};
  const engByTopic: Record<string, Record<string, number>> = {};
  const chByTopic: Record<string, Record<string, number>> = {};
  const devByTopic: Record<string, Record<string, number>> = {};
  const regByTopic: Record<string, Record<string, number>> = {};
  const stageByTopic: Record<string, Record<string, number>> = {};
  const readByTopic: Record<string, number[]> = {};

  const inc = (m: Record<string, Record<string, number>>, t: string, val: string) => {
    if (!m[t]) m[t] = {};
    m[t][val] = (m[t][val] || 0) + 1;
  };

  for (const r of sourceRows) {
    const t = r.topic || "general";
    topicCounts[t] = (topicCounts[t] || 0) + 1;
    inc(engByTopic, t, r.engagementBucket || "browse");
    inc(chByTopic, t, r.trafficChannel || "direct");
    inc(devByTopic, t, r.deviceClass || "desktop");
    inc(regByTopic, t, r.regionCohort || "GLOBAL");
    if (r.intentStage) inc(stageByTopic, t, r.intentStage);
    if (typeof r.activeReadSeconds === "number" && Number.isFinite(r.activeReadSeconds)) {
      if (!readByTopic[t]) readByTopic[t] = [];
      readByTopic[t].push(Math.max(0, Math.min(300, r.activeReadSeconds)));
    }
  }

  const dpTopics = addNoiseSuppressAndClamp(topicCounts, epsTopic, kThreshold, stream, sensitivity);
  if (Object.keys(dpTopics).length === 0) return [];
  const dpEng: Record<string, Record<string, number>> = {};
  const dpCh: Record<string, Record<string, number>> = {};
  const dpDev: Record<string, Record<string, number>> = {};
  const dpReg: Record<string, Record<string, number>> = {};
  const dpStage: Record<string, Record<string, number>> = {};
  const dpReadMean: Record<string, number> = {};

  for (const t of Object.keys(dpTopics)) {
    dpEng[t] = addNoiseSuppressAndClamp(engByTopic[t] || {}, epsEdge, kThreshold, stream, sensitivity);
    dpCh[t] = addNoiseSuppressAndClamp(chByTopic[t] || {}, epsEdge, kThreshold, stream, sensitivity);
    dpDev[t] = addNoiseSuppressAndClamp(devByTopic[t] || {}, epsEdge, kThreshold, stream, sensitivity);
    dpReg[t] = addNoiseSuppressAndClamp(regByTopic[t] || {}, epsEdge, kThreshold, stream, sensitivity);
    if (stageByTopic[t]) {
      dpStage[t] = addNoiseSuppressAndClamp(stageByTopic[t], epsEdge, kThreshold, stream, sensitivity);
    }
    if ((readByTopic[t]?.length || 0) >= kThreshold) {
      dpReadMean[t] = dpBoundedMean(readByTopic[t], 0, 300, epsRead, stream).mean;
    }
  }

  const ecomStages = ["discovery", "comparison", "cart", "research", "purchase"];
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < rowCount; i += 1) {
    const topic = sampleFromWeights(dpTopics, "general", stream);
    const baseRead = Math.round(dpReadMean[topic] ?? 0);
    const jitter = baseRead > 0 ? Math.round((unitFloat(stream) - 0.5) * Math.max(8, baseRead * 0.35)) : 0;
    const estRead = baseRead > 0 ? Math.max(1, Math.min(300, baseRead + jitter)) : 0;
    rows.push({
      rowIndex: i,
      isSynthetic: true,
      syntheticCohort: true,
      dataOrigin: "dp_synthetic",
      synthesisModel: "mst-2way-marginal-dp",
      piiFields: 0,
      topic,
      ...(unionId === "du_ecommerce_shopping_intent"
        ? {
            intentStage: dpStage[topic]
              ? sampleFromWeights(dpStage[topic], "discovery", stream)
              : ecomStages[Math.floor(unitFloat(stream) * ecomStages.length)],
          }
        : {}),
      engagementBucket: sampleFromWeights(dpEng[topic], "browse", stream),
      trafficChannel: sampleFromWeights(dpCh[topic], "direct", stream),
      deviceClass: sampleFromWeights(dpDev[topic], "desktop", stream),
      regionCohort: sampleFromWeights(dpReg[topic], "GLOBAL", stream),
      ...(estRead > 0 ? { activeReadSeconds: estRead } : {}),
    });
  }
  return rows;
}

// =========================================================================
// 4. Google Meridian / Meta Robyn — Zero-PII Marketing Mix Modeling (MMM)
// =========================================================================

export interface MmmChannelResult {
  channel: string;
  totalVolume: number;
  adstockDecay: number;
  halfSaturation: number;
  coefficient: number;
  contributionSharePct: number;
  saturationRatio: number;
  roiIndex: number;
}

export interface MmmOutput {
  model: "adstock-hill-ridge-nnls";
  periods: number;
  baseline: number;
  rSquared: number;
  channels: MmmChannelResult[];
}

function applyGeometricAdstock(series: number[], decay: number): number[] {
  const out = new Array<number>(series.length).fill(0);
  let carry = 0;
  for (let i = 0; i < series.length; i += 1) {
    carry = Math.max(0, series[i] || 0) + decay * carry;
    out[i] = carry;
  }
  return out;
}

function applyHillSaturation(series: number[], halfSat: number, alpha = 1.5): number[] {
  const kPow = Math.pow(Math.max(1e-6, halfSat), alpha);
  return series.map((x) => {
    const xp = Math.pow(Math.max(0, x), alpha);
    return xp / (xp + kPow);
  });
}

/**
 * Zero-PII aggregate Marketing Mix Model fitting non-negative channel weights via
 * ridge-regularized coordinate descent after geometric adstock + Hill saturation transforms.
 */
export function runZeroPiiMmm(params: {
  channelSeries: Record<string, number[]>;
  outcomeSeries: number[];
  ridgeLambda?: number;
}): MmmOutput {
  const names = Object.keys(params.channelSeries).sort();
  const n = params.outcomeSeries.length;
  if (names.length === 0 || n === 0) {
    return { model: "adstock-hill-ridge-nnls", periods: n, baseline: 0, rSquared: 0, channels: [] };
  }

  const decays = [0.0, 0.25, 0.5, 0.75];
  const y = params.outcomeSeries.map((v) => Math.max(0, Number.isFinite(v) ? v : 0));
  const yMean = y.reduce((a, b) => a + b, 0) / n;
  const ridge = Math.max(0.01, params.ridgeLambda ?? 0.5);

  // Select best geometric adstock decay per channel by single-feature correlation with outcome
  const features: number[][] = [];
  const meta: Array<{ channel: string; decay: number; halfSat: number; totalVol: number; meanSat: number }> = [];

  for (const ch of names) {
    const raw = Array.from({ length: n }, (_, i) => Math.max(0, Number(params.channelSeries[ch]?.[i] ?? 0)));
    const totalVol = raw.reduce((a, b) => a + b, 0);
    let bestDecay = 0.25;
    let bestCorr = -Infinity;
    let bestSat: number[] = new Array<number>(n).fill(0);
    let bestHalfSat = 1;

    for (const d of decays) {
      const ad = applyGeometricAdstock(raw, d);
      const meanAd = ad.reduce((a, b) => a + b, 0) / n;
      const halfSat = Math.max(1e-3, meanAd);
      const sat = applyHillSaturation(ad, halfSat, 1.5);
      const sMean = sat.reduce((a, b) => a + b, 0) / n;
      let cov = 0;
      let varS = 0;
      for (let i = 0; i < n; i += 1) {
        cov += (sat[i] - sMean) * (y[i] - yMean);
        varS += (sat[i] - sMean) * (sat[i] - sMean);
      }
      const corr = varS > 1e-12 ? cov / Math.sqrt(varS) : -1;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestDecay = d;
        bestSat = sat;
        bestHalfSat = halfSat;
      }
    }
    const meanSat = bestSat.reduce((a, b) => a + b, 0) / n;
    features.push(bestSat);
    meta.push({ channel: ch, decay: bestDecay, halfSat: bestHalfSat, totalVol, meanSat });
  }

  // Non-negative ridge coordinate descent
  const weights = new Array<number>(names.length).fill(0);
  let baseline = Math.max(0, yMean * 0.25);

  for (let iter = 0; iter < 60; iter += 1) {
    // Update baseline
    let resSum = 0;
    for (let i = 0; i < n; i += 1) {
      let pred = 0;
      for (let j = 0; j < names.length; j += 1) pred += weights[j] * features[j][i];
      resSum += y[i] - pred;
    }
    baseline = Math.max(0, resSum / n);

    for (let j = 0; j < names.length; j += 1) {
      let num = 0;
      let den = ridge;
      for (let i = 0; i < n; i += 1) {
        let other = baseline;
        for (let k = 0; k < names.length; k += 1) {
          if (k !== j) other += weights[k] * features[k][i];
        }
        num += features[j][i] * (y[i] - other);
        den += features[j][i] * features[j][i];
      }
      weights[j] = Math.max(0, num / den);
    }
  }

  // Compute RSS, R^2, and per-channel contribution share
  let ssRes = 0;
  let ssTot = 0;
  const contribSums = new Array<number>(names.length).fill(0);
  for (let i = 0; i < n; i += 1) {
    let pred = baseline;
    for (let j = 0; j < names.length; j += 1) {
      const c = weights[j] * features[j][i];
      contribSums[j] += c;
      pred += c;
    }
    ssRes += (y[i] - pred) * (y[i] - pred);
    ssTot += (y[i] - yMean) * (y[i] - yMean);
  }
  const rSquared = ssTot > 1e-12 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;
  const totalContrib = contribSums.reduce((a, b) => a + b, 0);

  const channels: MmmChannelResult[] = meta.map((m, j) => {
    const sharePct = totalContrib > 1e-9 ? (contribSums[j] / totalContrib) * 100 : 0;
    const roiIndex = m.totalVol > 1e-9 ? contribSums[j] / m.totalVol : 0;
    return {
      channel: m.channel,
      totalVolume: Number(m.totalVol.toFixed(2)),
      adstockDecay: m.decay,
      halfSaturation: Number(m.halfSat.toFixed(3)),
      coefficient: Number(weights[j].toFixed(4)),
      contributionSharePct: Number(sharePct.toFixed(2)),
      saturationRatio: Number(m.meanSat.toFixed(4)),
      roiIndex: Number(roiIndex.toFixed(4)),
    };
  });
  channels.sort((a, b) => b.contributionSharePct - a.contributionSharePct);

  return {
    model: "adstock-hill-ridge-nnls",
    periods: n,
    baseline: Number(baseline.toFixed(3)),
    rSquared: Number(rSquared.toFixed(4)),
    channels,
  };
}
