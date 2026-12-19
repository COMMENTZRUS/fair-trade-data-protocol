import crypto from "crypto";
import { AuthSession } from "../auth";
import { EncryptedPiiEnvelope, PiiEnvelopeCrypto } from "../piiCrypto";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";
import { SafeFetchOptions } from "./ssrfGuard";
import { callHostedChatLlm, resolveHostedChatLlmConfig, UnionChatTurn } from "./unionChat";

export interface LivingHistoryEntry {
  host: string;
  pathClean: string;
  cleanUrl: string;
  titleClean: string;
  topic: string;
  intentChannel?: "ecommerce" | "search" | "video" | "social" | "news" | "web";
  intentStage?: string;
  dwellSeconds: number;
  visitedAt: number; // unix seconds
}

export interface DecryptedLivingHistorySession {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  monthKey: string; // YYYY-MM
  topics: string[];
  entries: LivingHistoryEntry[];
  summary: string;
  note?: string;
  totalDwellSeconds: number;
  lightNodeVerified: boolean;
  source: "extension" | "manual-note" | "import";
  createdAt: number;
  updatedAt: number;
}

export interface StoredLivingHistorySessionEnvelope {
  sessionId: string;
  ownerKey: string;
  startedAt: number;
  endedAt: number;
  monthKey: string;
  entryCount: number;
  totalDwellSeconds: number;
  topics: string[];
  lightNodeVerified: boolean;
  encryptedPayload: EncryptedPiiEnvelope;
  createdAt: number;
  updatedAt: number;
}

export interface StoredLivingHistorySyncKey {
  keyHash: string; // SHA-256 hex of full token (plaintext NEVER stored)
  keyPrefix: string; // e.g. "ftdp_lh_a1b2c3d4"
  ownerKey: string;
  createdAt: number;
  lastUsedAt?: number;
}

const SENSITIVE_HOST_PATTERNS: RegExp[] = [
  /(^|\.)(chase|bankofamerica|wellsfargo|citibank|citi|capitalone|amex|americanexpress|discover|usbank|pnc|td|hsbc|barclays|revolut|chime|sofi|schwab|fidelity|vanguard|etrade|robinhood|coinbase|kraken|binance|gemini|paypal|venmo|stripe|wise|mint|intuit|turbotax|creditkarma|metamask|phantom|ledger|trezor)\./i,
  /(^|\.)(cash\.app|jup\.ag|safe\.global)$/i,
  /(^|\.)(mychart|epic|uhc|unitedhealthcare|anthem|aetna|cigna|humana|kaiserpermanente|cvs|walgreens|webmd|mayoclinic|zocdoc|questdiagnostics|labcorp|teladoc|betterhelp|talkspace|23andme|ancestry)\./i,
  /(^|\.)(mail\.google|gmail|outlook\.live|outlook\.office|mail\.yahoo|protonmail|icloud|fastmail|tutanota|tuta)\./i,
  /(^|\.)(proton\.me|zoho\.com)$/i,
  /(^|\.)(login|signin|sign-in|auth|oauth|sso|accounts|account|id|identity|password|1password|bitwarden|lastpass|dashlane|okta|auth0)\./i,
  /\.gov(\.[a-z]{2})?$/i,
  /\.gouv\.[a-z]{2}$/i,
  /\.mil$/i,
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\[::1\])/i,
];

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const SECRET_PARAM_RE = /(password|passwd|token|secret|apikey|api_key|auth|session|cookie|ssn|cvv)=[^&\s]+/gi;

const MAX_SESSIONS_PER_OWNER = 500;
const MAX_ENTRIES_PER_SESSION = 60;

export function resolveLivingHistoryOwnerKey(session: AuthSession | null): string | null {
  if (!session) return null;
  const raw = (session.privyUserId || session.verifiedWallet || session.subject || "").trim();
  if (!raw) return null;
  return raw.toLowerCase();
}

function hashSyncKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey.trim(), "utf8").digest("hex");
}

function isSensitiveHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^www\./, "");
  if (!clean) return true;
  return SENSITIVE_HOST_PATTERNS.some((re) => re.test(clean));
}

export function scrubSensitiveText(raw: string, maxLen = 220): string {
  return raw
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(SSN_RE, "[redacted-id]")
    .replace(JWT_RE, "[redacted-token]")
    .replace(SECRET_PARAM_RE, "$1=[redacted]")
    .replace(CARD_RE, (m) => (m.replace(/\D/g, "").length >= 13 ? "[redacted-number]" : m))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function cleanHostAndPath(rawHost?: unknown, rawPath?: unknown): { host: string; pathClean: string } | null {
  let host = typeof rawHost === "string" ? rawHost.trim().toLowerCase() : "";
  let pathClean = typeof rawPath === "string" ? rawPath.trim() : "/";

  if (host.startsWith("http://") || host.startsWith("https://")) {
    try {
      const parsed = new URL(host);
      host = parsed.hostname.toLowerCase();
      if (!rawPath) pathClean = parsed.pathname || "/";
    } catch {
      return null;
    }
  }

  host = host.replace(/^www\./, "").replace(/[^a-z0-9.-]/g, "").slice(0, 120);
  if (!host || !host.includes(".") || isSensitiveHost(host)) return null;

  // Strip query string and hash fragment strictly
  const noQuery = pathClean.split("?")[0].split("#")[0].trim();
  const normalizedPath = (noQuery.startsWith("/") ? noQuery : `/${noQuery}`)
    .replace(/\/{2,}/g, "/")
    .slice(0, 140);

  return { host, pathClean: scrubSensitiveText(normalizedPath || "/", 140) || "/" };
}

function toMonthKey(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function issueLivingHistorySyncKey(
  store: FtdpStore,
  ownerKey: string,
  nowSec: number
): { syncKey: string; keyPrefix: string; createdAt: number } {
  const ag = ensureAgenticState(store);
  if (!ag.livingHistorySyncKeys) ag.livingHistorySyncKeys = {};

  // Revoke any previous sync key for this owner so only the latest key is active
  for (const [hash, rec] of Object.entries(ag.livingHistorySyncKeys)) {
    if (rec.ownerKey === ownerKey) {
      delete ag.livingHistorySyncKeys[hash];
    }
  }

  const syncKey = `ftdp_lh_${crypto.randomBytes(24).toString("hex")}`;
  const keyHash = hashSyncKey(syncKey);
  const keyPrefix = syncKey.slice(0, 16);

  ag.livingHistorySyncKeys[keyHash] = {
    keyHash,
    keyPrefix,
    ownerKey,
    createdAt: nowSec,
  };
  store.persist();

  return { syncKey, keyPrefix, createdAt: nowSec };
}

export function getLivingHistorySyncKeyStatus(
  store: FtdpStore,
  ownerKey: string
): { hasSyncKey: boolean; keyPrefix?: string; createdAt?: number; lastUsedAt?: number } {
  const ag = ensureAgenticState(store);
  const keys = Object.values(ag.livingHistorySyncKeys || {});
  const found = keys.find((k) => k.ownerKey === ownerKey);
  if (!found) return { hasSyncKey: false };
  return {
    hasSyncKey: true,
    keyPrefix: found.keyPrefix,
    createdAt: found.createdAt,
    lastUsedAt: found.lastUsedAt,
  };
}

export function authenticateLivingHistorySyncKey(
  store: FtdpStore,
  rawKey: string | undefined,
  nowSec: number
): string | null {
  if (!rawKey || typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  if (!trimmed.startsWith("ftdp_lh_") || trimmed.length < 24 || trimmed.length > 128) return null;

  const ag = ensureAgenticState(store);
  const keys = ag.livingHistorySyncKeys || {};
  const targetHash = hashSyncKey(trimmed);
  const targetBuf = Buffer.from(targetHash, "hex");

  for (const [storedHash, rec] of Object.entries(keys)) {
    const storedBuf = Buffer.from(storedHash, "hex");
    if (storedBuf.length === targetBuf.length && crypto.timingSafeEqual(storedBuf, targetBuf)) {
      rec.lastUsedAt = nowSec;
      return rec.ownerKey;
    }
  }
  return null;
}

function vaultNamespace(ownerKey: string): string {
  return `living-history:${ownerKey.toLowerCase()}`;
}

export function saveLivingHistorySession(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  ownerKey: string;
  rawBody: unknown;
  nowSec: number;
}):
  | { ok: true; status: number; session: DecryptedLivingHistorySession; skippedSensitiveEntries: number }
  | { ok: false; status: number; error: string } {
  const { store, piiCrypto, ownerKey, rawBody, nowSec } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Session payload must be a JSON object" };
  }

  const body = rawBody as Record<string, unknown>;
  const rawSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const sessionId =
    rawSessionId && /^[a-zA-Z0-9._:-]{4,80}$/.test(rawSessionId)
      ? rawSessionId
      : `lh_${nowSec}_${crypto.randomBytes(4).toString("hex")}`;

  const startedAtRaw = typeof body.startedAt === "number" && Number.isFinite(body.startedAt) ? Math.floor(body.startedAt) : nowSec;
  const startedAt = startedAtRaw > 1e12 ? Math.floor(startedAtRaw / 1000) : startedAtRaw;
  const endedAtRaw = typeof body.endedAt === "number" && Number.isFinite(body.endedAt) ? Math.floor(body.endedAt) : Math.max(startedAt, nowSec);
  const endedAt = Math.max(startedAt, endedAtRaw > 1e12 ? Math.floor(endedAtRaw / 1000) : endedAtRaw);

  const rawEntries = Array.isArray(body.entries) ? body.entries : [];
  const sanitizedEntries: LivingHistoryEntry[] = [];
  let skippedSensitiveEntries = 0;

  for (const item of rawEntries.slice(0, MAX_ENTRIES_PER_SESSION)) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const hp = cleanHostAndPath(e.host ?? e.url, e.pathClean ?? e.path);
    if (!hp) {
      skippedSensitiveEntries += 1;
      continue;
    }
    const topic =
      typeof e.topic === "string" && e.topic.trim()
        ? e.topic.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48)
        : "general-web";
    const titleClean = scrubSensitiveText(typeof e.titleClean === "string" ? e.titleClean : typeof e.title === "string" ? e.title : hp.host, 140);
    const dwellSeconds = Math.max(1, Math.min(86_400, Math.floor(Number(e.dwellSeconds || 15))));
    const visitedAtRaw = typeof e.visitedAt === "number" && Number.isFinite(e.visitedAt) ? Math.floor(e.visitedAt) : endedAt;
    const visitedAt = visitedAtRaw > 1e12 ? Math.floor(visitedAtRaw / 1000) : visitedAtRaw;

    const rawChannel = typeof e.intentChannel === "string" ? e.intentChannel.trim().toLowerCase() : "";
    const intentChannel =
      rawChannel === "ecommerce" ||
      rawChannel === "search" ||
      rawChannel === "video" ||
      rawChannel === "social" ||
      rawChannel === "news" ||
      rawChannel === "web"
        ? rawChannel
        : undefined;
    const intentStage =
      typeof e.intentStage === "string" && /^[a-z0-9-]{2,36}$/i.test(e.intentStage.trim())
        ? e.intentStage.trim().toLowerCase()
        : undefined;

    sanitizedEntries.push({
      host: hp.host,
      pathClean: hp.pathClean,
      cleanUrl: `https://${hp.host}${hp.pathClean}`,
      titleClean: titleClean || hp.host,
      topic,
      ...(intentChannel ? { intentChannel } : {}),
      ...(intentStage ? { intentStage } : {}),
      dwellSeconds,
      visitedAt,
    });
  }

  const rawNote = typeof body.note === "string" ? scrubSensitiveText(body.note, 600) : "";
  const rawSummary = typeof body.summary === "string" ? scrubSensitiveText(body.summary, 400) : "";
  const rawTopics = Array.isArray(body.topics)
    ? body.topics
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 48))
    : [];

  if (sanitizedEntries.length === 0 && !rawNote && !rawSummary) {
    return {
      ok: false,
      status: 400,
      error:
        skippedSensitiveEntries > 0
          ? "All submitted entries were blocked by the Living History Privacy Shield (sensitive domains are never saved)."
          : "At least one non-sensitive browsing entry, note, or summary is required.",
    };
  }

  const ag = ensureAgenticState(store);
  if (!ag.livingHistorySessions) ag.livingHistorySessions = {};
  if (!ag.livingHistorySessions[ownerKey]) ag.livingHistorySessions[ownerKey] = [];

  const ownerList = ag.livingHistorySessions[ownerKey];
  const existingIdx = ownerList.findIndex((s) => s.sessionId === sessionId);

  let mergedEntries = sanitizedEntries;
  let mergedStartedAt = startedAt;
  let mergedEndedAt = endedAt;
  let mergedNote = rawNote || undefined;
  let createdAt = nowSec;

  if (existingIdx >= 0) {
    try {
      const prevEnv = ownerList[existingIdx];
      const prevDec = piiCrypto.decrypt(
        vaultNamespace(ownerKey),
        prevEnv.encryptedPayload.piiCiphertext,
        prevEnv.encryptedPayload.kmsKeyVersion
      ) as unknown as DecryptedLivingHistorySession;
      const combined = [...(prevDec.entries || []), ...sanitizedEntries];
      // Dedup adjacent identical host+pathClean visits while accumulating dwell time
      const deduped: LivingHistoryEntry[] = [];
      for (const entry of combined) {
        const last = deduped[deduped.length - 1];
        if (last && last.host === entry.host && last.pathClean === entry.pathClean) {
          last.dwellSeconds += entry.dwellSeconds;
          last.visitedAt = Math.max(last.visitedAt, entry.visitedAt);
        } else {
          deduped.push({ ...entry });
        }
      }
      mergedEntries = deduped.slice(-MAX_ENTRIES_PER_SESSION);
      mergedStartedAt = Math.min(prevDec.startedAt, startedAt);
      mergedEndedAt = Math.max(prevDec.endedAt, endedAt);
      mergedNote = rawNote || prevDec.note;
      createdAt = prevDec.createdAt || prevEnv.createdAt;
    } catch {
      // Replace corrupted envelope cleanly
    }
  }

  const topicSet = new Set<string>([...rawTopics, ...mergedEntries.map((e) => e.topic)]);
  if (topicSet.size === 0) topicSet.add("personal-reflection");
  const topics = Array.from(topicSet).slice(0, 12);
  const totalDwellSeconds = mergedEntries.reduce((sum, e) => sum + e.dwellSeconds, 0);
  const topHosts = Array.from(new Set(mergedEntries.map((e) => e.host))).slice(0, 4);

  const summary =
    rawSummary ||
    (mergedEntries.length > 0
      ? `Explored ${topics.slice(0, 3).join(", ")} across ${topHosts.join(", ")} (${mergedEntries.length} page${mergedEntries.length === 1 ? "" : "s"}, ${Math.max(1, Math.round(totalDwellSeconds / 60))}m).`
      : mergedNote!.slice(0, 160));

  const source: DecryptedLivingHistorySession["source"] =
    body.source === "manual-note" ? "manual-note" : body.source === "import" ? "import" : "extension";

  const fullSession: DecryptedLivingHistorySession = {
    sessionId,
    startedAt: mergedStartedAt,
    endedAt: mergedEndedAt,
    monthKey: toMonthKey(mergedStartedAt),
    topics,
    entries: mergedEntries,
    summary,
    ...(mergedNote ? { note: mergedNote } : {}),
    totalDwellSeconds,
    lightNodeVerified: body.lightNodeVerified === true,
    source,
    createdAt,
    updatedAt: nowSec,
  };

  const encryptedPayload = piiCrypto.encrypt(
    vaultNamespace(ownerKey),
    fullSession as unknown as Record<string, unknown>
  );

  const envelope: StoredLivingHistorySessionEnvelope = {
    sessionId,
    ownerKey,
    startedAt: fullSession.startedAt,
    endedAt: fullSession.endedAt,
    monthKey: fullSession.monthKey,
    entryCount: fullSession.entries.length,
    totalDwellSeconds: fullSession.totalDwellSeconds,
    topics: fullSession.topics,
    lightNodeVerified: fullSession.lightNodeVerified,
    encryptedPayload,
    createdAt,
    updatedAt: nowSec,
  };

  if (existingIdx >= 0) {
    ownerList[existingIdx] = envelope;
  } else {
    ownerList.push(envelope);
    if (ownerList.length > MAX_SESSIONS_PER_OWNER) {
      ownerList.sort((a, b) => a.startedAt - b.startedAt);
      ag.livingHistorySessions[ownerKey] = ownerList.slice(-MAX_SESSIONS_PER_OWNER);
    }
  }

  store.persist();
  return { ok: true, status: existingIdx >= 0 ? 200 : 201, session: fullSession, skippedSensitiveEntries };
}

function decryptOwnerSessions(
  store: FtdpStore,
  piiCrypto: PiiEnvelopeCrypto,
  ownerKey: string
): DecryptedLivingHistorySession[] {
  const ag = ensureAgenticState(store);
  const envelopes = ag.livingHistorySessions?.[ownerKey] || [];
  const out: DecryptedLivingHistorySession[] = [];
  for (const env of envelopes) {
    try {
      const dec = piiCrypto.decrypt(
        vaultNamespace(ownerKey),
        env.encryptedPayload.piiCiphertext,
        env.encryptedPayload.kmsKeyVersion
      ) as unknown as DecryptedLivingHistorySession;
      if (dec && dec.sessionId) out.push(dec);
    } catch {
      // Skip unreadable entry if master key rotated
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

export function listLivingHistorySessions(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  ownerKey: string;
  q?: string;
  topic?: string;
  fromSec?: number;
  toSec?: number;
  monthsAgo?: number;
  limit?: number;
  nowSec: number;
}): {
  sessions: DecryptedLivingHistorySession[];
  totalInVault: number;
  matchedCount: number;
  timeline: {
    earliestAt: number | null;
    latestAt: number | null;
    totalEntries: number;
    topTopics: Array<{ topic: string; count: number }>;
    monthlyBuckets: Array<{ month: string; count: number }>;
  };
  syncKeyStatus: ReturnType<typeof getLivingHistorySyncKeyStatus>;
  vaultEncryption: "AES-256-GCM (Owner-Isolated HKDF)";
} {
  const { store, piiCrypto, ownerKey, nowSec } = params;
  const all = decryptOwnerSessions(store, piiCrypto, ownerKey);

  // Timeline stats across the full vault
  const topicCounts: Record<string, number> = {};
  const monthCounts: Record<string, number> = {};
  let totalEntries = 0;
  for (const s of all) {
    totalEntries += s.entries.length;
    monthCounts[s.monthKey] = (monthCounts[s.monthKey] || 0) + 1;
    for (const t of s.topics) {
      topicCounts[t] = (topicCounts[t] || 0) + 1;
    }
  }

  let fromSec = params.fromSec;
  let toSec = params.toSec;
  if (typeof params.monthsAgo === "number" && Number.isFinite(params.monthsAgo) && params.monthsAgo > 0) {
    const center = nowSec - Math.round(params.monthsAgo * 30.44 * 86_400);
    const halfWindow = 45 * 86_400; // +/- 45 days around N months ago
    fromSec = center - halfWindow;
    toSec = center + halfWindow;
  }

  const queryTerms = (params.q || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const topicFilter = (params.topic || "").trim().toLowerCase();

  const filtered = all.filter((s) => {
    if (typeof fromSec === "number" && s.endedAt < fromSec) return false;
    if (typeof toSec === "number" && s.startedAt > toSec) return false;
    if (topicFilter && !s.topics.some((t) => t.toLowerCase().includes(topicFilter))) return false;
    if (queryTerms.length > 0) {
      const haystack = [
        s.summary,
        s.note || "",
        s.monthKey,
        ...s.topics,
        ...s.entries.map((e) => `${e.host} ${e.pathClean} ${e.titleClean} ${e.topic}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!queryTerms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });

  const limit = Math.max(1, Math.min(200, params.limit || 50));
  const earliestAt = all.length > 0 ? all[all.length - 1].startedAt : null;
  const latestAt = all.length > 0 ? all[0].startedAt : null;

  return {
    sessions: filtered.slice(0, limit),
    totalInVault: all.length,
    matchedCount: filtered.length,
    timeline: {
      earliestAt,
      latestAt,
      totalEntries,
      topTopics: Object.entries(topicCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([topic, count]) => ({ topic, count })),
      monthlyBuckets: Object.entries(monthCounts)
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 12)
        .map(([month, count]) => ({ month, count })),
    },
    syncKeyStatus: getLivingHistorySyncKeyStatus(store, ownerKey),
    vaultEncryption: "AES-256-GCM (Owner-Isolated HKDF)",
  };
}

export function deleteLivingHistorySession(
  store: FtdpStore,
  ownerKey: string,
  sessionId?: string
): { deletedCount: number } {
  const ag = ensureAgenticState(store);
  const list = ag.livingHistorySessions?.[ownerKey];
  if (!list || list.length === 0) return { deletedCount: 0 };

  if (!sessionId) {
    const count = list.length;
    ag.livingHistorySessions![ownerKey] = [];
    store.persist();
    return { deletedCount: count };
  }

  const next = list.filter((s) => s.sessionId !== sessionId);
  const deletedCount = list.length - next.length;
  if (deletedCount > 0) {
    ag.livingHistorySessions![ownerKey] = next;
    store.persist();
  }
  return { deletedCount };
}

/**
 * Parses natural time-travel hints from a Living History chat question
 * (e.g. "6 months ago", "last month", "3 weeks ago", "yesterday", "in June").
 */
function parseNaturalTimeWindow(
  question: string,
  nowSec: number
): { fromSec?: number; toSec?: number; label: string } {
  const q = question.toLowerCase();

  const monthsMatch = q.match(/(\d+)\s*months?\s*ago/);
  if (monthsMatch) {
    const n = Math.max(1, Math.min(60, Number(monthsMatch[1])));
    const center = nowSec - Math.round(n * 30.44 * 86_400);
    return {
      fromSec: center - 45 * 86_400,
      toSec: center + 45 * 86_400,
      label: `~${n} month${n === 1 ? "" : "s"} ago`,
    };
  }

  const weeksMatch = q.match(/(\d+)\s*weeks?\s*ago/);
  if (weeksMatch) {
    const n = Math.max(1, Math.min(104, Number(weeksMatch[1])));
    const center = nowSec - n * 7 * 86_400;
    return {
      fromSec: center - 10 * 86_400,
      toSec: center + 10 * 86_400,
      label: `~${n} week${n === 1 ? "" : "s"} ago`,
    };
  }

  const daysMatch = q.match(/(\d+)\s*days?\s*ago/);
  if (daysMatch) {
    const n = Math.max(1, Math.min(365, Number(daysMatch[1])));
    const center = nowSec - n * 86_400;
    return {
      fromSec: center - 2 * 86_400,
      toSec: center + 2 * 86_400,
      label: `~${n} day${n === 1 ? "" : "s"} ago`,
    };
  }

  if (/\blast\s+year\b|\b1\s*year\s*ago\b|\ba\s+year\s+ago\b/.test(q)) {
    const center = nowSec - 365 * 86_400;
    return { fromSec: center - 60 * 86_400, toSec: center + 60 * 86_400, label: "~1 year ago" };
  }

  if (/\blast\s+month\b/.test(q)) {
    return { fromSec: nowSec - 62 * 86_400, toSec: nowSec - 15 * 86_400, label: "last month" };
  }

  if (/\blast\s+week\b|\bthis\s+week\b/.test(q)) {
    return { fromSec: nowSec - 10 * 86_400, toSec: nowSec, label: "past week" };
  }

  if (/\byesterday\b/.test(q)) {
    return { fromSec: nowSec - 2 * 86_400, toSec: nowSec, label: "yesterday" };
  }

  const monthNames = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ];
  for (let i = 0; i < monthNames.length; i++) {
    if (new RegExp(`\\b${monthNames[i]}\\b`).test(q)) {
      const nowDate = new Date(nowSec * 1000);
      let year = nowDate.getUTCFullYear();
      const yearMatch = q.match(/\b(202\d)\b/);
      if (yearMatch) {
        year = Number(yearMatch[1]);
      } else if (i > nowDate.getUTCMonth()) {
        year -= 1;
      }
      const start = Math.floor(Date.UTC(year, i, 1) / 1000);
      const end = Math.floor(Date.UTC(year, i + 1, 1) / 1000) - 1;
      return { fromSec: start, toSec: end, label: `${monthNames[i][0].toUpperCase()}${monthNames[i].slice(1)} ${year}` };
    }
  }

  return { label: "All Saved Sessions" };
}

function formatSessionDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toISOString().slice(0, 10);
  } catch {
    return "unknown-date";
  }
}

export async function handleLivingHistoryChat(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  ownerKey: string;
  message: string;
  sessionId?: string;
  history?: UnionChatTurn[];
  fromSec?: number;
  toSec?: number;
  nowSec: number;
  env?: NodeJS.ProcessEnv;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<
  | {
      ok: true;
      data: {
        reply: string;
        mode: "hosted_llm" | "grounded_local";
        provider: string;
        model: string;
        timeWindowLabel: string;
        totalSessionsInVault: number;
        matchedSessions: Array<{
          sessionId: string;
          date: string;
          topics: string[];
          summary: string;
          entryCount: number;
          note?: string;
        }>;
      };
    }
  | { ok: false; status: number; error: string }
> {
  const { store, piiCrypto, ownerKey, nowSec, env = process.env, outboundFetchOpts } = params;
  const message = typeof params.message === "string" ? params.message.trim() : "";
  if (!message) return { ok: false, status: 400, error: "message is required" };
  if (message.length > 1200) return { ok: false, status: 400, error: "message exceeds 1200 characters" };

  const all = decryptOwnerSessions(store, piiCrypto, ownerKey);
  const targetSessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
  const parsedWindow = parseNaturalTimeWindow(message, nowSec);
  const effectiveFrom = typeof params.fromSec === "number" ? params.fromSec : parsedWindow.fromSec;
  const effectiveTo = typeof params.toSec === "number" ? params.toSec : parsedWindow.toSec;
  const focusedSession = targetSessionId ? all.find((s) => s.sessionId === targetSessionId) : undefined;
  const timeWindowLabel = focusedSession
    ? `Session on ${formatSessionDate(focusedSession.startedAt)}`
    : typeof params.fromSec === "number" || typeof params.toSec === "number"
    ? `${effectiveFrom ? formatSessionDate(effectiveFrom) : "start"} → ${effectiveTo ? formatSessionDate(effectiveTo) : "now"}`
    : parsedWindow.label;

  const stopWords = new Set([
    "what",
    "were",
    "was",
    "about",
    "doing",
    "thinking",
    "months",
    "month",
    "weeks",
    "week",
    "days",
    "ago",
    "last",
    "that",
    "this",
    "with",
    "from",
    "have",
    "been",
    "your",
    "into",
    "when",
    "where",
    "show",
    "tell",
    "find",
    "summarize",
    "sessions",
    "session",
  ]);
  const keywords = message
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));

  let candidates = focusedSession
    ? [focusedSession]
    : all.filter((s) => {
        if (typeof effectiveFrom === "number" && s.endedAt < effectiveFrom) return false;
        if (typeof effectiveTo === "number" && s.startedAt > effectiveTo) return false;
        return true;
      });

  // Score candidates by keyword relevance + recency
  const scored = candidates.map((s) => {
    const text = [
      s.summary,
      s.note || "",
      ...s.topics,
      ...s.entries.map((e) => `${e.host} ${e.pathClean} ${e.titleClean} ${e.topic}`),
    ]
      .join(" ")
      .toLowerCase();
    let score = 1;
    for (const kw of keywords) {
      if (text.includes(kw)) score += 3;
    }
    return { session: s, score };
  });

  scored.sort((a, b) => b.score - a.score || b.session.startedAt - a.session.startedAt);
  const selected = scored.slice(0, 12).map((x) => x.session);

  const matchedSummaries = selected.map((s) => ({
    sessionId: s.sessionId,
    date: formatSessionDate(s.startedAt),
    topics: s.topics,
    summary: s.summary,
    entryCount: s.entries.length,
    ...(s.note ? { note: s.note } : {}),
  }));

  if (all.length === 0) {
    return {
      ok: true,
      data: {
        reply:
          "Your encrypted **Living History Vault** doesn't have any saved browsing sessions yet. Install the **Living History App** browser extension, paste your personal Sync Key, and browse normally (or log a quick reflection session above) — then come back anytime to search or chat with your sessions from weeks or months ago!",
        mode: "grounded_local",
        provider: "living-history-grounded",
        model: "vault-empty-v1",
        timeWindowLabel,
        totalSessionsInVault: 0,
        matchedSessions: [],
      },
    };
  }

  const contextLines =
    selected.length > 0
      ? selected.map((s) => {
          const pages = s.entries
            .slice(0, 6)
            .map(
              (e) =>
                `${e.titleClean} (${e.cleanUrl || `https://${e.host}${e.pathClean}`}, ${e.intentChannel ? `${e.intentChannel}:${e.intentStage || e.topic}` : e.topic}, ${e.dwellSeconds}s)`
            )
            .join("; ");
          return `- [${formatSessionDate(s.startedAt)}] Topics: ${s.topics.join(", ")} | Summary: ${s.summary}${s.note ? ` | Personal Note: "${s.note}"` : ""}${pages ? ` | Pages: ${pages}` : ""}`;
        })
      : [
          `No sessions fell inside "${timeWindowLabel}". Total sessions in vault: ${all.length} spanning ${formatSessionDate(all[all.length - 1].startedAt)} to ${formatSessionDate(all[0].startedAt)}.`,
        ];

  const systemPrompt = [
    "You are the user's private **Living History App** memory assistant on Fair Trade Data Protocol.",
    "You ONLY have access to this signed-in user's decrypted personal browsing sessions from their AES-256-GCM Living History Vault.",
    "STRICT RULES:",
    "1. Answer conversationally, insightfully, and accurately based ONLY on the saved sessions below.",
    "2. Cite specific dates, topics, sites, and notes from the sessions so the user can remember what they were researching, doing, and thinking about during that period.",
    "3. If no sessions exist for the requested timeframe (for example 6 months ago), say so honestly and mention the actual date range of sessions currently in their vault.",
    "4. Never fabricate pages, dates, or events that are not in the vault context below.",
    "",
    `TODAY'S DATE (UTC): ${formatSessionDate(nowSec)}`,
    `REQUESTED TIME WINDOW: ${timeWindowLabel}`,
    `TOTAL SESSIONS IN USER'S PRIVATE VAULT: ${all.length}`,
    "=== USER'S DECRYPTED LIVING HISTORY SESSIONS ===",
    ...contextLines,
  ].join("\n");

  const sanitizedHistory: UnionChatTurn[] = Array.isArray(params.history)
    ? params.history
        .filter((t): t is UnionChatTurn => Boolean(t) && (t.role === "user" || t.role === "assistant") && typeof t.content === "string")
        .slice(-6)
        .map((t) => ({ role: t.role, content: t.content.trim().slice(0, 800) }))
    : [];

  const llmConfig = resolveHostedChatLlmConfig(env);
  if (llmConfig) {
    const llmRes = await callHostedChatLlm({
      config: llmConfig,
      systemPrompt,
      history: sanitizedHistory,
      userMessage: message,
      temperature: 0.35,
      maxTokens: 600,
      outboundFetchOpts,
    });
    if (llmRes.ok) {
      return {
        ok: true,
        data: {
          reply: llmRes.content,
          mode: "hosted_llm",
          provider: llmConfig.provider,
          model: llmConfig.model,
          timeWindowLabel,
          totalSessionsInVault: all.length,
          matchedSessions: matchedSummaries,
        },
      };
    }
  }

  // Deterministic grounded fallback
  const fallbackReply =
    selected.length === 0
      ? `I didn't find any saved Living History sessions inside **${timeWindowLabel}**. Your vault currently holds **${all.length}** encrypted session${all.length === 1 ? "" : "s"} spanning **${formatSessionDate(all[all.length - 1].startedAt)}** to **${formatSessionDate(all[0].startedAt)}**.`
      : [
          `Here is what you were exploring during **${timeWindowLabel}** (${selected.length} matching session${selected.length === 1 ? "" : "s"}):`,
          ...selected.slice(0, 5).map(
            (s) =>
              `- **${formatSessionDate(s.startedAt)}** (${s.topics.slice(0, 3).join(", ")}): ${s.summary}${s.note ? ` — *"${s.note}"*` : ""}`
          ),
        ].join("\n");

  return {
    ok: true,
    data: {
      reply: fallbackReply,
      mode: "grounded_local",
      provider: "living-history-grounded",
      model: "vault-summary-v1",
      timeWindowLabel,
      totalSessionsInVault: all.length,
      matchedSessions: matchedSummaries,
    },
  };
}

/**
 * Ephemeral Local-First Living History Chat (`POST /v1/living-history/local-chat`).
 * Offloads session storage & search 100% to the user's browser — Railway stores ZERO user sessions!
 * Receives only the top browser-filtered sanitized sessions (or a single focused session),
 * scrubs sensitive hosts/PII defense-in-depth, and queries our hosted Gemini LLM directly.
 */
export async function handleLocalLivingHistoryChat(params: {
  rawBody: unknown;
  nowSec: number;
  env?: NodeJS.ProcessEnv;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<
  | {
      ok: true;
      data: {
        reply: string;
        mode: "hosted_llm" | "grounded_local";
        provider: string;
        model: string;
        timeWindowLabel: string;
        ephemeral: true;
        matchedSessions: Array<{
          sessionId: string;
          date: string;
          title: string;
          topics: string[];
          entryCount: number;
        }>;
      };
    }
  | { ok: false; status: number; error: string }
> {
  const { rawBody, nowSec, env = process.env, outboundFetchOpts } = params;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, status: 400, error: "Request body must be a JSON object" };
  }
  const body = rawBody as Record<string, unknown>;
  const rawMessage = typeof body.message === "string" ? body.message.trim() : "";
  if (!rawMessage) return { ok: false, status: 400, error: "message is required" };
  if (rawMessage.length > 1200) return { ok: false, status: 400, error: "message exceeds 1200 characters" };
  const message = scrubSensitiveText(rawMessage, 1200);

  const nodeId = typeof body.nodeId === "string" ? body.nodeId.trim().toLowerCase() : "";
  if (!/^node_[a-f0-9]{12,48}$/i.test(nodeId)) {
    return { ok: false, status: 400, error: "Valid anonymous nodeId (node_<hex>) is required" };
  }

  const rawSessions = Array.isArray(body.sessions) ? body.sessions.slice(0, 12) : [];
  const sanitizedSessions: Array<{
    sessionId: string;
    date: string;
    title: string;
    topics: string[];
    summary: string;
    note?: string;
    entries: Array<{ titleClean: string; cleanUrl: string; topic: string; intentChannel?: string; dwellSeconds: number }>;
  }> = [];

  for (const item of rawSessions) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const startedAtRaw = typeof s.startedAt === "number" && Number.isFinite(s.startedAt) ? Math.floor(s.startedAt) : nowSec;
    const startedAt = startedAtRaw > 1e12 ? Math.floor(startedAtRaw / 1000) : startedAtRaw;
    const rawEntries = Array.isArray(s.entries) ? s.entries.slice(0, 12) : [];
    const cleanEntries: Array<{
      titleClean: string;
      cleanUrl: string;
      topic: string;
      intentChannel?: string;
      dwellSeconds: number;
    }> = [];

    for (const rawE of rawEntries) {
      if (!rawE || typeof rawE !== "object") continue;
      const e = rawE as Record<string, unknown>;
      const hp = cleanHostAndPath(e.host ?? e.cleanUrl ?? e.url, e.pathClean ?? e.path);
      if (!hp) continue;
      cleanEntries.push({
        titleClean: scrubSensitiveText(typeof e.titleClean === "string" ? e.titleClean : hp.host, 120) || hp.host,
        cleanUrl: `https://${hp.host}${hp.pathClean}`,
        topic: typeof e.topic === "string" ? e.topic.trim().slice(0, 40) : "general-web",
        ...(typeof e.intentChannel === "string" ? { intentChannel: e.intentChannel.trim().slice(0, 20) } : {}),
        dwellSeconds: Math.max(1, Math.min(86_400, Math.floor(Number(e.dwellSeconds || 20)))),
      });
    }

    // If entries were submitted and EVERY entry was stripped as sensitive, drop the entire session
    if (rawEntries.length > 0 && cleanEntries.length === 0) continue;

    const topics = Array.isArray(s.topics)
      ? s.topics
          .filter((t): t is string => typeof t === "string")
          .map((t) => scrubSensitiveText(t, 40))
          .filter(Boolean)
          .slice(0, 8)
      : Array.from(new Set(cleanEntries.map((e) => e.topic))).slice(0, 8);
    const title = scrubSensitiveText(typeof s.title === "string" ? s.title : topics.join(", ") || "Browsing Session", 100);
    const summary = scrubSensitiveText(typeof s.summary === "string" ? s.summary : title, 320);
    const note = typeof s.note === "string" && s.note.trim() ? scrubSensitiveText(s.note, 400) : undefined;

    if (cleanEntries.length === 0 && !note && !summary) continue;

    sanitizedSessions.push({
      sessionId: typeof s.sessionId === "string" ? s.sessionId.slice(0, 80) : `local_${startedAt}`,
      date: formatSessionDate(startedAt),
      title: title || "Browsing Session",
      topics,
      summary,
      ...(note ? { note } : {}),
      entries: cleanEntries,
    });
  }

  const scopeLabel =
    typeof body.scopeLabel === "string" && body.scopeLabel.trim()
      ? scrubSensitiveText(body.scopeLabel, 80)
      : sanitizedSessions.length === 1
      ? `Session: ${sanitizedSessions[0].title} (${sanitizedSessions[0].date})`
      : parseNaturalTimeWindow(message, nowSec).label;

  const matchedSummaries = sanitizedSessions.map((s) => ({
    sessionId: s.sessionId,
    date: s.date,
    title: s.title,
    topics: s.topics,
    entryCount: s.entries.length,
  }));

  if (sanitizedSessions.length === 0) {
    return {
      ok: true,
      data: {
        reply:
          "I didn't find any saved local sessions matching that timeframe yet. Keep Living History switched ON as you browse normally — your sessions are saved privately right on your device, and you can chat with them anytime!",
        mode: "grounded_local",
        provider: "living-history-local",
        model: "ephemeral-v1",
        timeWindowLabel: scopeLabel,
        ephemeral: true,
        matchedSessions: [],
      },
    };
  }

  const contextLines = sanitizedSessions.map((s) => {
    const pages = s.entries
      .slice(0, 8)
      .map(
        (e) =>
          `${e.titleClean} (${e.cleanUrl}${e.intentChannel ? `, ${e.intentChannel}` : ""}, ${Math.max(1, Math.round(e.dwellSeconds / 60))}m)`
      )
      .join("; ");
    return `- [${s.date}] "${s.title}" | Topics: ${s.topics.join(", ")} | ${s.summary}${s.note ? ` | Note: "${s.note}"` : ""}${pages ? ` | Pages: ${pages}` : ""}`;
  });

  const systemPrompt = [
    "You are the user's friendly, helpful Living History memory assistant built directly into their browser.",
    "Speak in warm, clear, everyday language (no technical jargon).",
    "STRICT RULES:",
    "1. Ground every answer ONLY in the user's saved browser session(s) below. Never invent pages or dates.",
    "2. Help the user remember what they were exploring, comparing, reading, or thinking about — citing dates, page titles, and clean links when helpful.",
    "3. Keep answers concise, clear, and easy to scan in a compact browser side-panel.",
    "",
    `TODAY (UTC): ${formatSessionDate(nowSec)}`,
    `SCOPE: ${scopeLabel}`,
    "=== USER'S LOCAL BROWSER SESSIONS (EPHEMERAL, NOT STORED ON SERVER) ===",
    ...contextLines,
  ].join("\n");

  const sanitizedHistory: UnionChatTurn[] = Array.isArray(body.history)
    ? body.history
        .filter((t): t is UnionChatTurn => Boolean(t) && (t.role === "user" || t.role === "assistant") && typeof t.content === "string")
        .slice(-6)
        .map((t) => ({ role: t.role, content: scrubSensitiveText(t.content, 700) }))
    : [];

  const llmConfig = resolveHostedChatLlmConfig(env);
  if (llmConfig) {
    const llmRes = await callHostedChatLlm({
      config: llmConfig,
      systemPrompt,
      history: sanitizedHistory,
      userMessage: message,
      temperature: 0.35,
      maxTokens: 520,
      outboundFetchOpts,
    });
    if (llmRes.ok) {
      return {
        ok: true,
        data: {
          reply: llmRes.content,
          mode: "hosted_llm",
          provider: llmConfig.provider,
          model: llmConfig.model,
          timeWindowLabel: scopeLabel,
          ephemeral: true,
          matchedSessions: matchedSummaries,
        },
      };
    }
  }

  const fallbackReply = [
    `Here is what you were exploring (${scopeLabel}):`,
    ...sanitizedSessions.slice(0, 5).map(
      (s) =>
        `- **${s.date} — ${s.title}**: ${s.entries
          .slice(0, 3)
          .map((e) => e.titleClean)
          .join(", ") || s.summary}`
    ),
  ].join("\n");

  return {
    ok: true,
    data: {
      reply: fallbackReply,
      mode: "grounded_local",
      provider: "living-history-local",
      model: "ephemeral-fallback-v1",
      timeWindowLabel: scopeLabel,
      ephemeral: true,
      matchedSessions: matchedSummaries,
    },
  };
}
