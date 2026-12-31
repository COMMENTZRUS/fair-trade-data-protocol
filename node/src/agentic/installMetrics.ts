import type { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";

export const ALLOWED_INSTALL_PLATFORMS = new Set([
  "chrome",
  "brave",
  "firefox",
  "firefox-android",
  "edge",
  "other",
]);

export const ALLOWED_DOWNLOAD_CHANNELS = new Set([
  "chrome-store",
  "firefox-amo",
  "brave-store",
  "zip-chrome",
  "zip-firefox",
]);

const ALLOWED_PING_KEYS = new Set([
  "event",
  "isFirstToday",
  "isFirst7d",
  "isFirst30d",
  "platform",
  "version",
  "installCohort",
]);

const ALLOWED_INTENT_KEYS = new Set(["channel", "version"]);

const SEMVER_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const ISO_WEEK_RE = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const BOT_UA_RE = /\b(bot|crawler|spider|headlesschrome|phantomjs|slurp|bingpreview|curl|wget|python-requests|go-http-client)\b/i;

const MAX_DAILY_BUCKETS = 90;
const MAX_WEEKLY_BUCKETS = 52;
const MAX_MONTHLY_BUCKETS = 24;
const MAX_VERSION_KEYS = 40;

export interface CohortBucket {
  installs: number;
  active: number;
}

export interface InstallMetricsState {
  totalFirstInstalls: number;
  dailyActive: Record<string, number>;
  weeklyActive: Record<string, number>;
  monthlyActive: Record<string, number>;
  byPlatform: Record<string, number>;
  byVersion: Record<string, number>;
  byCohortWeek: Record<string, CohortBucket>;
  downloadClicks: {
    total: number;
    byChannel: Record<string, number>;
    byDay: Record<string, number>;
  };
  lastPingAt: number | null;
}

function defaultState(): InstallMetricsState {
  return {
    totalFirstInstalls: 0,
    dailyActive: {},
    weeklyActive: {},
    monthlyActive: {},
    byPlatform: {},
    byVersion: {},
    byCohortWeek: {},
    downloadClicks: {
      total: 0,
      byChannel: {},
      byDay: {},
    },
    lastPingAt: null,
  };
}

function ensureInstallMetricsState(store: FtdpStore): InstallMetricsState {
  const ag = ensureAgenticState(store) as unknown as Record<string, unknown>;
  const existing = ag.installMetrics as InstallMetricsState | undefined;
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    const fresh = defaultState();
    ag.installMetrics = fresh;
    return fresh;
  }
  if (!existing.dailyActive || typeof existing.dailyActive !== "object") existing.dailyActive = {};
  if (!existing.weeklyActive || typeof existing.weeklyActive !== "object") existing.weeklyActive = {};
  if (!existing.monthlyActive || typeof existing.monthlyActive !== "object") existing.monthlyActive = {};
  if (!existing.byPlatform || typeof existing.byPlatform !== "object") existing.byPlatform = {};
  if (!existing.byVersion || typeof existing.byVersion !== "object") existing.byVersion = {};
  if (!existing.byCohortWeek || typeof existing.byCohortWeek !== "object") existing.byCohortWeek = {};
  if (!existing.downloadClicks || typeof existing.downloadClicks !== "object") {
    existing.downloadClicks = { total: 0, byChannel: {}, byDay: {} };
  }
  if (!existing.downloadClicks.byChannel || typeof existing.downloadClicks.byChannel !== "object") {
    existing.downloadClicks.byChannel = {};
  }
  if (!existing.downloadClicks.byDay || typeof existing.downloadClicks.byDay !== "object") {
    existing.downloadClicks.byDay = {};
  }
  return existing;
}

export function getUtcDateKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function getUtcMonthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export function getIsoWeekKey(nowMs: number): string {
  const d = new Date(nowMs);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function pruneOldestKeys<T>(map: Record<string, T>, maxKeys: number): void {
  const keys = Object.keys(map);
  if (keys.length <= maxKeys) return;
  keys.sort();
  const toDelete = keys.length - maxKeys;
  for (let i = 0; i < toDelete; i += 1) {
    delete map[keys[i]];
  }
}

function isLikelyBotUserAgent(ua: string | undefined): boolean {
  if (!ua || typeof ua !== "string") return false;
  return BOT_UA_RE.test(ua);
}

function sanitizeVersion(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const trimmed = raw.trim();
  return SEMVER_RE.test(trimmed) ? trimmed : "unknown";
}

function sanitizePlatform(raw: unknown): string {
  if (typeof raw !== "string") return "other";
  const clean = raw.trim().toLowerCase();
  return ALLOWED_INSTALL_PLATFORMS.has(clean) ? clean : "other";
}

/**
 * Records a zero-ID, Brave-P3A-style install or active-period ping.
 * Clients track dedup flags locally in extension storage; the server NEVER receives
 * or persists a user ID, nodeId, wallet address, IP address, or browsing signal.
 */
export function recordInstallPing(params: {
  store: FtdpStore;
  rawBody: unknown;
  userAgent?: string;
  nowSec?: number;
}): { status: number; payload: Record<string, unknown> } {
  if (isLikelyBotUserAgent(params.userAgent)) {
    return { status: 202, payload: { accepted: false, ignored: "bot_user_agent" } };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { status: 400, payload: { error: "invalid_payload", message: "Expected JSON object" } };
  }
  const body = params.rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_PING_KEYS.has(key)) {
      return {
        status: 400,
        payload: {
          error: "unexpected_field",
          message: `Install pings accept zero identifiers or browsing fields (rejected: ${key})`,
        },
      };
    }
  }

  const event = typeof body.event === "string" ? body.event.trim() : "";
  if (event !== "first_install" && event !== "active_ping") {
    return {
      status: 400,
      payload: { error: "invalid_event", message: "event must be 'first_install' or 'active_ping'" },
    };
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  const dayKey = getUtcDateKey(nowMs);
  const weekKey = getIsoWeekKey(nowMs);
  const monthKey = getUtcMonthKey(nowMs);
  const platform = sanitizePlatform(body.platform);
  const version = sanitizeVersion(body.version);
  const cohortRaw = typeof body.installCohort === "string" ? body.installCohort.trim() : "";
  const cohort = ISO_WEEK_RE.test(cohortRaw) ? cohortRaw : weekKey;

  const isFirstToday = body.isFirstToday === true;
  const isFirst7d = body.isFirst7d === true;
  const isFirst30d = body.isFirst30d === true;

  const state = ensureInstallMetricsState(params.store);

  if (event === "first_install") {
    state.totalFirstInstalls += 1;
    state.byPlatform[platform] = (state.byPlatform[platform] || 0) + 1;
    const cb = state.byCohortWeek[cohort] || { installs: 0, active: 0 };
    cb.installs += 1;
    state.byCohortWeek[cohort] = cb;
  }

  if (isFirstToday) {
    state.dailyActive[dayKey] = (state.dailyActive[dayKey] || 0) + 1;
    state.byVersion[version] = (state.byVersion[version] || 0) + 1;
    if (event === "active_ping") {
      state.byPlatform[platform] = (state.byPlatform[platform] || 0) + 1;
    }
  }
  if (isFirst7d) {
    state.weeklyActive[weekKey] = (state.weeklyActive[weekKey] || 0) + 1;
    const cb = state.byCohortWeek[cohort] || { installs: 0, active: 0 };
    cb.active += 1;
    state.byCohortWeek[cohort] = cb;
  }
  if (isFirst30d) {
    state.monthlyActive[monthKey] = (state.monthlyActive[monthKey] || 0) + 1;
  }

  state.lastPingAt = nowSec;
  pruneOldestKeys(state.dailyActive, MAX_DAILY_BUCKETS);
  pruneOldestKeys(state.weeklyActive, MAX_WEEKLY_BUCKETS);
  pruneOldestKeys(state.monthlyActive, MAX_MONTHLY_BUCKETS);
  pruneOldestKeys(state.byCohortWeek, MAX_WEEKLY_BUCKETS);
  if (Object.keys(state.byVersion).length > MAX_VERSION_KEYS) {
    const keep = Object.entries(state.byVersion)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_VERSION_KEYS);
    state.byVersion = Object.fromEntries(keep);
  }

  params.store.saveAgentic();

  return {
    status: 201,
    payload: {
      accepted: true,
      event,
      zeroUserIds: true,
      zeroIpStored: true,
    },
  };
}

/**
 * Records an anonymous first-party portal download / store click intent.
 * Zero cookies, zero IPs stored, strict channel allowlist.
 */
export function recordDownloadClick(params: {
  store: FtdpStore;
  rawBody: unknown;
  userAgent?: string;
  nowSec?: number;
}): { status: number; payload: Record<string, unknown> } {
  if (isLikelyBotUserAgent(params.userAgent)) {
    return { status: 202, payload: { accepted: false, ignored: "bot_user_agent" } };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { status: 400, payload: { error: "invalid_payload", message: "Expected JSON object" } };
  }
  const body = params.rawBody as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_INTENT_KEYS.has(key)) {
      return {
        status: 400,
        payload: { error: "unexpected_field", message: `Unexpected field: ${key}` },
      };
    }
  }
  const channel = typeof body.channel === "string" ? body.channel.trim().toLowerCase() : "";
  if (!ALLOWED_DOWNLOAD_CHANNELS.has(channel)) {
    return {
      status: 400,
      payload: {
        error: "invalid_channel",
        message: "channel must be one of chrome-store, firefox-amo, brave-store, zip-chrome, zip-firefox",
      },
    };
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const dayKey = getUtcDateKey(nowSec * 1000);
  const state = ensureInstallMetricsState(params.store);
  state.downloadClicks.total += 1;
  state.downloadClicks.byChannel[channel] = (state.downloadClicks.byChannel[channel] || 0) + 1;
  state.downloadClicks.byDay[dayKey] = (state.downloadClicks.byDay[dayKey] || 0) + 1;
  pruneOldestKeys(state.downloadClicks.byDay, MAX_DAILY_BUCKETS);
  params.store.saveAgentic();

  return {
    status: 201,
    payload: { accepted: true, channel, zeroIpStored: true },
  };
}

export function buildInstallMetricsSummary(
  store: FtdpStore,
  nowSec = Math.floor(Date.now() / 1000)
): Record<string, unknown> {
  const nowMs = nowSec * 1000;
  const dayKey = getUtcDateKey(nowMs);
  const weekKey = getIsoWeekKey(nowMs);
  const monthKey = getUtcMonthKey(nowMs);
  const state = ensureInstallMetricsState(store);

  const recentCohorts = Object.keys(state.byCohortWeek)
    .sort()
    .slice(-12)
    .map((week) => ({
      week,
      installs: state.byCohortWeek[week]?.installs || 0,
      active: state.byCohortWeek[week]?.active || 0,
    }));

  const recentClickDays = Object.keys(state.downloadClicks.byDay)
    .sort()
    .slice(-14)
    .map((day) => ({ day, clicks: state.downloadClicks.byDay[day] || 0 }));

  return {
    totalFirstInstalls: state.totalFirstInstalls,
    activeHumans24h: state.dailyActive[dayKey] || 0,
    activeHumans7d: state.weeklyActive[weekKey] || 0,
    activeHumans30d: state.monthlyActive[monthKey] || 0,
    currentUtcDay: dayKey,
    currentIsoWeek: weekKey,
    currentUtcMonth: monthKey,
    byPlatform: { ...state.byPlatform },
    byVersion: { ...state.byVersion },
    recentCohorts,
    downloadClicks: {
      total: state.downloadClicks.total,
      byChannel: { ...state.downloadClicks.byChannel },
      recentDays: recentClickDays,
    },
    lastPingAt: state.lastPingAt,
    privacyGuarantees: {
      zeroUserIds: true,
      zeroIpStored: true,
      zeroBrowsingData: true,
      method: "client-deduplicated-p3a-cohort",
    },
    methodology:
      "Each browser tracks its own day/week/month flags locally in extension storage and sends stateless zero-ID pings (similar to Brave P3A). Unlike the 6-hour rotating nodeId witness counters on /v1/passport/network, 1 real browser install equals exactly 1 DAU / WAU / MAU.",
  };
}
