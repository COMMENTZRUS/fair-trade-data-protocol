import { dpBoundedMean, dpLaplaceNoise, dpNoisyHistogram } from "./openPrivacyAlgos";
import { createDeterministicByteStream } from "./privacyMath";

export type SentimentPolarity = "positive" | "neutral" | "negative";

export type SentimentAspect =
  | "price"
  | "quality"
  | "ux"
  | "trust"
  | "support"
  | "content"
  | "speed"
  | "security";

export type SentimentEmotion =
  | "joy"
  | "trust"
  | "anticipation"
  | "anger"
  | "sadness"
  | "confusion";

export const SENTIMENT_ASPECTS: readonly SentimentAspect[] = [
  "price",
  "quality",
  "ux",
  "trust",
  "support",
  "content",
  "speed",
  "security",
] as const;

export const SENTIMENT_EMOTIONS: readonly SentimentEmotion[] = [
  "joy",
  "trust",
  "anticipation",
  "anger",
  "sadness",
  "confusion",
] as const;

const POSITIVE_WORDS: Readonly<Record<string, number>> = {
  amazing: 0.9,
  awesome: 0.85,
  accurate: 0.55,
  best: 0.85,
  brilliant: 0.85,
  clean: 0.55,
  clear: 0.45,
  comfortable: 0.55,
  convenient: 0.6,
  cool: 0.5,
  delight: 0.8,
  delighted: 0.85,
  dependable: 0.65,
  easy: 0.55,
  effective: 0.6,
  efficient: 0.6,
  enjoy: 0.65,
  enjoyed: 0.7,
  excellent: 0.9,
  fair: 0.55,
  fantastic: 0.9,
  fast: 0.55,
  favorite: 0.75,
  friendly: 0.6,
  fun: 0.6,
  glad: 0.6,
  good: 0.55,
  great: 0.8,
  happy: 0.75,
  helpful: 0.65,
  honest: 0.6,
  impressive: 0.8,
  incredible: 0.85,
  intuitive: 0.65,
  legit: 0.55,
  like: 0.45,
  liked: 0.5,
  love: 0.9,
  loved: 0.9,
  nice: 0.5,
  outstanding: 0.9,
  perfect: 0.95,
  pleasant: 0.6,
  polished: 0.6,
  positive: 0.55,
  powerful: 0.6,
  private: 0.4,
  quick: 0.5,
  recommend: 0.8,
  recommended: 0.8,
  reliable: 0.65,
  responsive: 0.55,
  safe: 0.55,
  satisfied: 0.7,
  seamless: 0.75,
  secure: 0.65,
  simple: 0.45,
  smooth: 0.65,
  solid: 0.6,
  strong: 0.5,
  superb: 0.9,
  thank: 0.6,
  thanks: 0.65,
  transparent: 0.6,
  trust: 0.65,
  trusted: 0.7,
  trustworthy: 0.75,
  useful: 0.6,
  valuable: 0.65,
  win: 0.65,
  wonderful: 0.85,
  worth: 0.55,
  yay: 0.75,
};

const NEGATIVE_WORDS: Readonly<Record<string, number>> = {
  annoying: -0.65,
  awful: -0.9,
  bad: -0.65,
  boring: -0.5,
  broken: -0.8,
  bug: -0.55,
  buggy: -0.7,
  cheap: -0.45,
  clunky: -0.6,
  complicated: -0.5,
  confusing: -0.55,
  confused: -0.45,
  crash: -0.8,
  crashed: -0.8,
  crashes: -0.8,
  creepy: -0.75,
  dangerous: -0.75,
  dead: -0.6,
  delay: -0.45,
  delayed: -0.5,
  disappointed: -0.75,
  disappointing: -0.75,
  disaster: -0.9,
  dislike: -0.6,
  error: -0.5,
  expensive: -0.55,
  fail: -0.7,
  failed: -0.7,
  failing: -0.7,
  fake: -0.8,
  fraud: -0.95,
  frustrating: -0.75,
  frustrated: -0.75,
  garbage: -0.9,
  glitch: -0.55,
  greedy: -0.7,
  hard: -0.3,
  hate: -0.9,
  hated: -0.9,
  horrible: -0.9,
  incomplete: -0.45,
  inconsistent: -0.5,
  invasive: -0.75,
  issue: -0.35,
  lag: -0.5,
  laggy: -0.6,
  late: -0.4,
  leak: -0.7,
  leaked: -0.75,
  lie: -0.8,
  lies: -0.8,
  misleading: -0.75,
  missing: -0.45,
  nightmare: -0.9,
  noisy: -0.4,
  overpriced: -0.75,
  painful: -0.7,
  poor: -0.65,
  problem: -0.45,
  problems: -0.45,
  refund: -0.55,
  regret: -0.7,
  ripoff: -0.9,
  risky: -0.55,
  rude: -0.75,
  scam: -0.95,
  shady: -0.8,
  sketchy: -0.75,
  slow: -0.55,
  spam: -0.75,
  spammy: -0.75,
  stuck: -0.55,
  sucks: -0.85,
  terrible: -0.9,
  trash: -0.9,
  ugly: -0.6,
  unfair: -0.7,
  unhelpful: -0.7,
  unreliable: -0.7,
  unsafe: -0.8,
  unstable: -0.65,
  unusable: -0.85,
  useless: -0.85,
  worst: -0.95,
  wrong: -0.55,
};

const NEGATION_WORDS = new Set([
  "no",
  "not",
  "never",
  "none",
  "nothing",
  "neither",
  "nobody",
  "nowhere",
  "hardly",
  "barely",
  "without",
  "dont",
  "don't",
  "doesnt",
  "doesn't",
  "didnt",
  "didn't",
  "cant",
  "can't",
  "cannot",
  "wont",
  "won't",
  "wouldnt",
  "wouldn't",
  "isnt",
  "isn't",
  "arent",
  "aren't",
  "wasnt",
  "wasn't",
  "werent",
  "weren't",
]);

const INTENSIFIERS: Readonly<Record<string, number>> = {
  very: 1.35,
  super: 1.35,
  really: 1.25,
  extremely: 1.5,
  incredibly: 1.45,
  absolutely: 1.4,
  totally: 1.3,
  completely: 1.35,
  especially: 1.2,
  highly: 1.3,
  so: 1.2,
  slightly: 0.65,
  somewhat: 0.7,
  kinda: 0.7,
  barely: 0.5,
};

const POSITIVE_EMOJIS = ["👍", "❤️", "❤", "🔥", "😍", "🎉", "🙌", "⭐", "🌟", "💯", "✅", "😊", "😄", "👏"];
const NEGATIVE_EMOJIS = ["👎", "😡", "🤬", "💩", "😢", "😭", "😠", "🤮", "⚠", "🚫", "❌", "😞", "😤"];

const ASPECT_KEYWORDS: Readonly<Record<SentimentAspect, readonly string[]>> = {
  price: ["price", "pricing", "cost", "cheap", "expensive", "overpriced", "fee", "fees", "payout", "usdc", "refund", "worth", "free", "value", "money", "paid", "pay"],
  quality: ["quality", "build", "material", "durable", "broken", "polished", "solid", "awesome", "garbage", "trash", "craft"],
  ux: ["ui", "ux", "design", "interface", "easy", "intuitive", "confusing", "clunky", "simple", "seamless", "layout", "mobile", "dashboard", "navigation", "flow", "button"],
  trust: ["trust", "trusted", "trustworthy", "honest", "transparent", "scam", "fraud", "fake", "legit", "shady", "sketchy", "fair", "unfair", "verified", "proof", "audit"],
  support: ["support", "help", "helpful", "unhelpful", "service", "team", "response", "reply", "customer", "rude", "friendly"],
  content: ["article", "video", "music", "news", "story", "content", "guide", "docs", "documentation", "post", "review", "read", "course", "ebook"],
  speed: ["fast", "quick", "slow", "lag", "laggy", "instant", "speed", "loading", "delay", "delayed", "responsive", "performance", "crash", "crashes"],
  security: ["privacy", "private", "secure", "security", "pii", "encrypted", "safe", "unsafe", "leak", "leaked", "spam", "invasive", "creepy", "consent", "gdpr", "ccpa"],
};

const EMOTION_KEYWORDS: Readonly<Record<SentimentEmotion, readonly string[]>> = {
  joy: ["love", "loved", "amazing", "awesome", "great", "happy", "glad", "yay", "fun", "delight", "delighted", "wonderful", "fantastic", "best"],
  trust: ["trust", "trusted", "trustworthy", "reliable", "dependable", "honest", "transparent", "verified", "secure", "safe", "legit", "fair"],
  anticipation: ["excited", "looking forward", "soon", "roadmap", "wait", "waiting", "hopeful", "upcoming", "plan", "planning", "interested"],
  anger: ["hate", "hated", "scam", "fraud", "ripoff", "greedy", "terrible", "awful", "horrible", "trash", "garbage", "angry", "furious", "unfair", "sucks"],
  sadness: ["disappointed", "disappointing", "sad", "regret", "miss", "missing", "unfortunately", "sorry", "lost", "broken"],
  confusion: ["confusing", "confused", "complicated", "unclear", "lost", "how", "why", "unsure", "weird", "stuck"],
};

const NEGATIVE_DEADZONE = -0.12;
const POSITIVE_DEADZONE = 0.12;
const MAX_TEXT_LENGTH = 2_000;
const MAX_BATCH_ITEMS = 100;

export interface ZeroPiiSentimentItemResult {
  index: number;
  score: number;
  polarity: SentimentPolarity;
  intensity: number;
  aspects: SentimentAspect[];
  emotions: SentimentEmotion[];
  piiDetectedAndDiscarded: boolean;
}

export interface ZeroPiiSentimentBatchSummary {
  itemCount: number;
  polarityCounts: Record<SentimentPolarity, number>;
  polaritySharesPct: Record<SentimentPolarity, number>;
  meanSentiment: number;
  netSentimentScore: number;
  aspectBreakdown: Record<string, { total: number; positive: number; neutral: number; negative: number; meanScore: number }>;
  emotionCounts: Record<string, number>;
  items: ZeroPiiSentimentItemResult[];
  piiFields: 0;
  rawTextStored: false;
  rawTextReturned: false;
}

export function classifyPolarity(score: number): SentimentPolarity {
  if (score >= POSITIVE_DEADZONE) return "positive";
  if (score <= NEGATIVE_DEADZONE) return "negative";
  return "neutral";
}

function containsRawPiiHint(text: string): boolean {
  return (
    /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text) ||
    /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/.test(text) ||
    /\b\d{3}-\d{2}-\d{4}\b/.test(text) ||
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text) ||
    /\b(?:\d[ -]*?){13,19}\b/.test(text) ||
    /\b(?:bearer\s+[a-z0-9._~+/-]+=*|sk-[a-z0-9_-]{16,}|ghp_[a-z0-9]{20,}|ftdp_(?:agt|lh)_[a-z0-9]{16,})\b/i.test(text)
  );
}

/**
 * Ephemeral local sentiment scorer — returns ONLY numeric polarity, coarse aspects, and emotions.
 * Never echoes, stores, or logs raw input text.
 */
export function scoreTextLocalZeroPii(rawText: string, index = 0): ZeroPiiSentimentItemResult {
  const safeText = typeof rawText === "string" ? rawText.slice(0, MAX_TEXT_LENGTH) : "";
  const piiDetectedAndDiscarded = containsRawPiiHint(safeText);
  const lower = safeText.toLowerCase();
  const tokens = lower.match(/[a-z0-9']+/g) || [];

  let sum = 0;
  let hits = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const base =
      Object.hasOwn(POSITIVE_WORDS, tok)
        ? POSITIVE_WORDS[tok]
        : Object.hasOwn(NEGATIVE_WORDS, tok)
        ? NEGATIVE_WORDS[tok]
        : 0;
    if (base === 0) continue;

    let multiplier = 1;
    let negated = false;
    const lookbackStart = Math.max(0, i - 3);
    for (let j = lookbackStart; j < i; j += 1) {
      const prev = tokens[j];
      if (NEGATION_WORDS.has(prev)) {
        negated = !negated;
      } else if (Object.hasOwn(INTENSIFIERS, prev)) {
        multiplier *= INTENSIFIERS[prev];
      }
    }
    const contribution = Math.max(-1, Math.min(1, base * multiplier * (negated ? -0.85 : 1)));
    sum += contribution;
    hits += 1;
  }

  for (const em of POSITIVE_EMOJIS) {
    if (safeText.includes(em)) {
      sum += 0.65;
      hits += 1;
    }
  }
  for (const em of NEGATIVE_EMOJIS) {
    if (safeText.includes(em)) {
      sum -= 0.7;
      hits += 1;
    }
  }

  const exclamations = (safeText.match(/!/g) || []).length;
  let rawScore = hits > 0 ? sum / Math.sqrt(hits) : 0;
  if (exclamations > 0 && rawScore !== 0) {
    rawScore *= Math.min(1.25, 1 + 0.08 * exclamations);
  }
  const score = Number(Math.max(-1, Math.min(1, rawScore)).toFixed(3));
  const polarity = classifyPolarity(score);
  const intensity = Number(Math.abs(score).toFixed(3));

  const tokenSet = new Set(tokens);
  const aspects: SentimentAspect[] = [];
  for (const aspect of SENTIMENT_ASPECTS) {
    if (ASPECT_KEYWORDS[aspect].some((kw) => tokenSet.has(kw))) {
      aspects.push(aspect);
    }
  }

  const emotions: SentimentEmotion[] = [];
  for (const emotion of SENTIMENT_EMOTIONS) {
    const kws = EMOTION_KEYWORDS[emotion];
    if (kws.some((kw) => (kw.includes(" ") ? lower.includes(kw) : tokenSet.has(kw)))) {
      emotions.push(emotion);
    }
  }

  return {
    index,
    score,
    polarity,
    intensity,
    aspects,
    emotions,
    piiDetectedAndDiscarded,
  };
}

export function analyzeSentimentBatchZeroPii(rawItems: unknown[]): {
  ok: true;
  result: ZeroPiiSentimentBatchSummary;
} | {
  ok: false;
  error: string;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: "items must be a non-empty array of strings (max 100)." };
  }
  if (rawItems.length > MAX_BATCH_ITEMS) {
    return { ok: false, error: `Maximum ${MAX_BATCH_ITEMS} items per sentiment analysis request.` };
  }

  const items: ZeroPiiSentimentItemResult[] = [];
  const polarityCounts: Record<SentimentPolarity, number> = { positive: 0, neutral: 0, negative: 0 };
  const aspectTotals = new Map<string, { total: number; positive: number; neutral: number; negative: number; scoreSum: number }>();
  const emotionCounts: Record<string, number> = {};
  let scoreSum = 0;

  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i];
    if (typeof entry !== "string") {
      return { ok: false, error: `items[${i}] must be a string.` };
    }
    const scored = scoreTextLocalZeroPii(entry, i);
    items.push(scored);
    polarityCounts[scored.polarity] += 1;
    scoreSum += scored.score;

    for (const asp of scored.aspects) {
      const cur = aspectTotals.get(asp) || { total: 0, positive: 0, neutral: 0, negative: 0, scoreSum: 0 };
      cur.total += 1;
      cur[scored.polarity] += 1;
      cur.scoreSum += scored.score;
      aspectTotals.set(asp, cur);
    }
    for (const em of scored.emotions) {
      emotionCounts[em] = (emotionCounts[em] || 0) + 1;
    }
  }

  const n = items.length;
  const polaritySharesPct: Record<SentimentPolarity, number> = {
    positive: Number(((polarityCounts.positive / n) * 100).toFixed(1)),
    neutral: Number(((polarityCounts.neutral / n) * 100).toFixed(1)),
    negative: Number(((polarityCounts.negative / n) * 100).toFixed(1)),
  };
  const meanSentiment = Number((scoreSum / n).toFixed(3));
  const netSentimentScore = Number((((polarityCounts.positive - polarityCounts.negative) / n) * 100).toFixed(1));

  const aspectBreakdown: ZeroPiiSentimentBatchSummary["aspectBreakdown"] = {};
  for (const [asp, stats] of aspectTotals.entries()) {
    aspectBreakdown[asp] = {
      total: stats.total,
      positive: stats.positive,
      neutral: stats.neutral,
      negative: stats.negative,
      meanScore: Number((stats.scoreSum / stats.total).toFixed(3)),
    };
  }

  return {
    ok: true,
    result: {
      itemCount: n,
      polarityCounts,
      polaritySharesPct,
      meanSentiment,
      netSentimentScore,
      aspectBreakdown,
      emotionCounts,
      items,
      piiFields: 0,
      rawTextStored: false,
      rawTextReturned: false,
    },
  };
}

export interface SentimentObservation {
  uidHash: string;
  topic: string;
  score: number;
  aspects?: SentimentAspect[];
  emotions?: SentimentEmotion[];
}

/**
 * Extracts an ephemeral zero-PII sentiment observation from an anonymous FTDP record.
 * Supports explicit `anon.sentiment` (-1..1), `anon.polarity`, `anon.rating` (1..5),
 * or local scoring of `anon.text` / `anon.body` / `anon.title` / `anon.reaction`.
 */
export function extractSentimentObservationFromAnon(
  uidHash: string,
  anon: Record<string, unknown>
): SentimentObservation | null {
  const cleanUid = uidHash.trim().toLowerCase();
  if (!cleanUid) return null;
  const topic =
    typeof anon.topic === "string" && anon.topic.trim()
      ? anon.topic.trim().toLowerCase().slice(0, 64)
      : "general";

  let score: number | null = null;
  let aspects: SentimentAspect[] | undefined;
  let emotions: SentimentEmotion[] | undefined;

  if (typeof anon.sentiment === "number" && Number.isFinite(anon.sentiment)) {
    score = Math.max(-1, Math.min(1, anon.sentiment));
  } else if (typeof anon.polarity === "string") {
    const p = anon.polarity.trim().toLowerCase();
    if (p === "positive") score = 0.75;
    else if (p === "negative") score = -0.75;
    else if (p === "neutral") score = 0;
  } else if (typeof anon.rating === "number" && Number.isFinite(anon.rating) && anon.rating >= 1 && anon.rating <= 5) {
    score = Number((((anon.rating - 3) / 2)).toFixed(3));
  } else {
    const textCandidate =
      typeof anon.text === "string"
        ? anon.text
        : typeof anon.body === "string"
        ? anon.body
        : typeof anon.reaction === "string"
        ? anon.reaction
        : typeof anon.title === "string"
        ? anon.title
        : null;
    if (textCandidate && textCandidate.trim().length >= 2) {
      const scored = scoreTextLocalZeroPii(textCandidate);
      score = scored.score;
      aspects = scored.aspects;
      emotions = scored.emotions;
    }
  }

  if (score === null) return null;
  return { uidHash: cleanUid, topic, score, aspects, emotions };
}

/**
 * User-level differentially private sentiment rollup (1 clamped average contribution per unique uidHash).
 * Enforces fail-closed k >= kThreshold before releasing any aggregate metrics.
 */
export function computeDpSentimentRollup(params: {
  observations: SentimentObservation[];
  kThreshold: number;
  epsilon: number;
  seedSecret: string;
  epochId: number;
  unionId: string;
}) {
  const { observations, kThreshold, epsilon, seedSecret, epochId, unionId } = params;
  const safeEps = Math.max(0.1, Math.min(3.0, epsilon));
  const stream = createDeterministicByteStream(
    seedSecret,
    `sentiment:${unionId}:${epochId}:${safeEps.toFixed(2)}`
  );

  // Clamp each unique user to ONE averaged sentiment observation (sensitivity = 1 user!)
  const byUser = new Map<
    string,
    { scoreSum: number; count: number; topics: Set<string>; aspects: Set<SentimentAspect>; emotions: Set<SentimentEmotion> }
  >();
  for (const obs of observations) {
    if (!obs.uidHash || !Number.isFinite(obs.score)) continue;
    const clampedScore = Math.max(-1, Math.min(1, obs.score));
    const entry = byUser.get(obs.uidHash) || {
      scoreSum: 0,
      count: 0,
      topics: new Set<string>(),
      aspects: new Set<SentimentAspect>(),
      emotions: new Set<SentimentEmotion>(),
    };
    entry.scoreSum += clampedScore;
    entry.count += 1;
    entry.topics.add(obs.topic || "general");
    if (obs.aspects) obs.aspects.forEach((a) => entry.aspects.add(a));
    if (obs.emotions) obs.emotions.forEach((e) => entry.emotions.add(e));
    byUser.set(obs.uidHash, entry);
  }

  const distinctUsers = byUser.size;
  if (distinctUsers < kThreshold) {
    return {
      algorithmFamily: "opendp-user-level-sentiment-pulse",
      suppressed: true,
      kThreshold,
      epsilonUsed: safeEps,
      piiFields: 0 as const,
      rawTextIncluded: false as const,
    };
  }

  const userScores: number[] = [];
  const rawPolarity: Record<SentimentPolarity, number> = { positive: 0, neutral: 0, negative: 0 };
  const rawTopics: Record<string, number> = {};
  const topicScoreSums = new Map<string, { sum: number; count: number }>();
  const rawAspects: Record<string, number> = {};
  const rawEmotions: Record<string, number> = {};

  const MAX_TOPICS_PER_USER = 3;
  const MAX_ASPECTS_PER_USER = 3;
  const MAX_EMOTIONS_PER_USER = 2;

  for (const u of byUser.values()) {
    const avg = u.scoreSum / u.count;
    userScores.push(avg);
    rawPolarity[classifyPolarity(avg)] += 1;
    let tc = 0;
    for (const t of u.topics) {
      if (tc >= MAX_TOPICS_PER_USER) break;
      tc += 1;
      rawTopics[t] = (rawTopics[t] || 0) + 1;
      const ts = topicScoreSums.get(t) || { sum: 0, count: 0 };
      ts.sum += avg;
      ts.count += 1;
      topicScoreSums.set(t, ts);
    }
    let ac = 0;
    for (const a of u.aspects) {
      if (ac >= MAX_ASPECTS_PER_USER) break;
      ac += 1;
      rawAspects[a] = (rawAspects[a] || 0) + 1;
    }
    let ec = 0;
    for (const e of u.emotions) {
      if (ec >= MAX_EMOTIONS_PER_USER) break;
      ec += 1;
      rawEmotions[e] = (rawEmotions[e] || 0) + 1;
    }
  }

  // Split privacy budget so sequential composition sums strictly to 1.00 * safeEps:
  // 0.25 (mean) + 0.20 (disjoint polarity) + 0.20 (topics) + 0.10 (aspects) + 0.10 (emotions) + 0.15 (byTopic means) = 1.00
  const meanStats = dpBoundedMean(userScores, -1, 1, safeEps * 0.25, stream);
  const noisyPositive = Math.max(0, Math.round(rawPolarity.positive + dpLaplaceNoise(1, safeEps * 0.2, stream)));
  const noisyNeutral = Math.max(0, Math.round(rawPolarity.neutral + dpLaplaceNoise(1, safeEps * 0.2, stream)));
  const noisyNegative = Math.max(0, Math.round(rawPolarity.negative + dpLaplaceNoise(1, safeEps * 0.2, stream)));
  const noisyTotal = Math.max(1, noisyPositive + noisyNeutral + noisyNegative);

  const topicHist = dpNoisyHistogram(rawTopics, safeEps * 0.2, kThreshold, stream, MAX_TOPICS_PER_USER);
  const aspectHist = dpNoisyHistogram(rawAspects, safeEps * 0.1, kThreshold, stream, MAX_ASPECTS_PER_USER);
  const emotionHist = dpNoisyHistogram(rawEmotions, safeEps * 0.1, kThreshold, stream, MAX_EMOTIONS_PER_USER);

  const byTopic = Object.entries(topicHist.buckets)
    .map(([topic, noisyUsers]) => {
      const ts = topicScoreSums.get(topic);
      const rawMean = ts && ts.count > 0 ? ts.sum / ts.count : 0;
      const noisyMean = Math.max(
        -1,
        Math.min(
          1,
          rawMean +
            dpLaplaceNoise(
              (2 * MAX_TOPICS_PER_USER) / Math.max(kThreshold, ts?.count || kThreshold),
              safeEps * 0.15,
              stream
            )
        )
      );
      return {
        topic,
        noisyUsers,
        meanSentiment: Number(noisyMean.toFixed(3)),
        polarity: classifyPolarity(noisyMean),
      };
    })
    .sort((a, b) => b.noisyUsers - a.noisyUsers);

  return {
    algorithmFamily: "opendp-user-level-sentiment-pulse",
    suppressed: false,
    kThreshold,
    epsilonUsed: safeEps,
    meanSentiment: Number(meanStats.mean.toFixed(3)),
    netSentimentScore: Number((((noisyPositive - noisyNegative) / noisyTotal) * 100).toFixed(1)),
    polarityCounts: {
      positive: noisyPositive,
      neutral: noisyNeutral,
      negative: noisyNegative,
    },
    polaritySharesPct: {
      positive: Number(((noisyPositive / noisyTotal) * 100).toFixed(1)),
      neutral: Number(((noisyNeutral / noisyTotal) * 100).toFixed(1)),
      negative: Number(((noisyNegative / noisyTotal) * 100).toFixed(1)),
    },
    byTopic,
    suppressedTopics: topicHist.suppressedCount,
    aspectCounts: aspectHist.buckets,
    emotionCounts: emotionHist.buckets,
    piiFields: 0 as const,
    rawTextIncluded: false as const,
  };
}
