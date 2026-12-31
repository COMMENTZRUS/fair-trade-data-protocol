/**
 * Zero-ID, Brave-P3A-style install & retention counter helper for Living History App.
 *
 * Completely decoupled from the 6-hour rotating `nodeId`, wallets, URLs, and browsing
 * topics: each browser stores ONLY local period markers (`installPingSent`, `installCohort`,
 * `lastActiveDay`, `lastActiveWeek`, `lastActiveMonth`) and sends stateless boolean pings
 * so 1 real browser install = 1 install / 1 DAU / 1 WAU / 1 MAU with zero user tracking.
 */

export function getUtcDateKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function getUtcMonthKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export function getIsoWeekKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function detectExtensionPlatform({ userAgent = "", isBrave = false, isAndroid = false } = {}) {
  const ua = String(userAgent || "");
  if (isBrave || /\bBrave\b/i.test(ua)) return "brave";
  if (/\bFirefox\b/i.test(ua)) return isAndroid || /\bAndroid\b/i.test(ua) ? "firefox-android" : "firefox";
  if (/\bEdg\//i.test(ua)) return "edge";
  if (/\bChrome\//i.test(ua) || /\bChromium\//i.test(ua)) return "chrome";
  return "other";
}

/**
 * Computes the next stateless ping payload (or `null` if already reported for this period).
 */
export function buildInstallPingPayload({
  localState = {},
  isInstallEvent = false,
  nowMs = Date.now(),
  platform = "other",
  version = "0.0.0",
} = {}) {
  const dayKey = getUtcDateKey(nowMs);
  const weekKey = getIsoWeekKey(nowMs);
  const monthKey = getUtcMonthKey(nowMs);

  const prev = localState && typeof localState === "object" ? localState : {};
  const installCohort =
    typeof prev.installCohort === "string" && /^\d{4}-W\d{2}$/.test(prev.installCohort)
      ? prev.installCohort
      : weekKey;

  const isFirstInstall = Boolean(isInstallEvent && !prev.installPingSent);
  const isFirstToday = prev.lastActiveDay !== dayKey;
  const isFirst7d = prev.lastActiveWeek !== weekKey;
  const isFirst30d = prev.lastActiveMonth !== monthKey;

  if (!isFirstInstall && !isFirstToday && !isFirst7d && !isFirst30d) {
    return { payload: null, nextLocalState: { ...prev, installCohort } };
  }

  return {
    payload: {
      event: isFirstInstall ? "first_install" : "active_ping",
      isFirstToday,
      isFirst7d,
      isFirst30d,
      platform,
      version,
      installCohort,
    },
    nextLocalState: {
      installPingSent: Boolean(prev.installPingSent || isFirstInstall),
      installCohort,
      lastActiveDay: isFirstToday ? dayKey : prev.lastActiveDay,
      lastActiveWeek: isFirst7d ? weekKey : prev.lastActiveWeek,
      lastActiveMonth: isFirst30d ? monthKey : prev.lastActiveMonth,
    },
  };
}
