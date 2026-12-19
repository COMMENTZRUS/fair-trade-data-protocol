/**
 * Living History App — Local-First Session Memory Store & Client-Side Search (MIT)
 *
 * Keeps browsing sessions right on the user's own device so search, time-travel filtering
 * ("6 months ago"), and session browsing cost ZERO server database/RAM load.
 */

const MAX_LOCAL_SESSIONS = 300;
const MAX_ENTRIES_PER_SESSION = 40;

const TOPIC_HUMAN_LABELS = {
  "running-shoes": "Running & Footwear",
  "clean-energy": "Clean Energy & Solar",
  "automotive-ev": "Cars & EVs",
  "artificial-intelligence": "AI & Machine Learning",
  "developer-tools": "Coding & Dev Tools",
  "cloud-infrastructure": "Cloud & Infrastructure",
  cybersecurity: "Privacy & Security",
  "web3-open-protocols": "Open Protocols & Web3",
  "macro-finance": "Markets & Finance",
  "consumer-tech": "Tech & Gadgets",
  "ecommerce-apparel": "Clothing & Style",
  "ecommerce-shopping": "Online Shopping",
  "home-improvement": "Home & Garden",
  "travel-hospitality": "Travel & Trips",
  "fitness-outdoors": "Fitness & Outdoors",
  "food-cooking": "Food & Recipes",
  "gaming-esports": "Gaming",
  "sports-news": "Sports",
  "real-estate": "Real Estate",
  "saas-productivity": "Work & Productivity",
  "education-careers": "Learning & Courses",
  "science-space": "Science & Space",
  "media-entertainment": "Videos & Entertainment",
  "design-creative": "Design & Creative",
  "world-news": "News & Reading",
  "search-discovery": "Web Search",
  "general-web": "Web Browsing",
};

export function humanizeTopic(slug) {
  if (!slug) return "Web Browsing";
  if (TOPIC_HUMAN_LABELS[slug]) return TOPIC_HUMAN_LABELS[slug];
  return slug
    .split("-")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

export function buildFriendlySessionTitle(entries, topics) {
  const topTopic = (topics || []).find((t) => t !== "general-web") || topics?.[0] || "general-web";
  const channel = entries?.find((e) => e.intentChannel && e.intentChannel !== "web")?.intentChannel;
  const label = humanizeTopic(topTopic);
  if (channel === "ecommerce") return `Shopping: ${label}`;
  if (channel === "video") return `Watching: ${label}`;
  if (channel === "search") return `Researching: ${label}`;
  if (channel === "news") return `Reading: ${label}`;
  return label;
}

/**
 * Merges a new clean tab visit into the user's local 2-hour session list.
 */
export function upsertLocalSessionEntry(existingSessions, visit) {
  const list = Array.isArray(existingSessions) ? existingSessions.map((s) => ({ ...s, entries: [...(s.entries || [])] })) : [];
  const nowSec = Math.floor((visit.visitedAt || Date.now() / 1000));
  const sessionBucket = Math.floor(nowSec / 7200);
  const sessionId = `lh_${sessionBucket}`;

  const entry = {
    host: visit.host,
    pathClean: visit.pathClean || "/",
    cleanUrl: `https://${visit.host}${visit.pathClean || "/"}`,
    titleClean: (visit.titleClean || visit.host).slice(0, 120),
    topic: visit.topic || "general-web",
    intentChannel: visit.intentChannel || "web",
    intentStage: visit.intentStage || "open-web",
    dwellSeconds: Math.max(10, Math.floor(visit.dwellSeconds || 15)),
    visitedAt: nowSec,
  };

  let target = list.find((s) => s.sessionId === sessionId);
  if (!target) {
    target = {
      sessionId,
      startedAt: Math.max(1, nowSec - entry.dwellSeconds),
      endedAt: nowSec,
      topics: [entry.topic],
      primaryChannel: entry.intentChannel,
      entries: [entry],
      totalDwellSeconds: entry.dwellSeconds,
      title: buildFriendlySessionTitle([entry], [entry.topic]),
      summary: `${entry.titleClean} (${entry.host})`,
    };
    list.unshift(target);
  } else {
    const last = target.entries[target.entries.length - 1];
    if (last && last.cleanUrl === entry.cleanUrl) {
      last.dwellSeconds += entry.dwellSeconds;
      last.visitedAt = Math.max(last.visitedAt, entry.visitedAt);
    } else {
      target.entries.push(entry);
      if (target.entries.length > MAX_ENTRIES_PER_SESSION) {
        target.entries = target.entries.slice(-MAX_ENTRIES_PER_SESSION);
      }
    }
    target.endedAt = Math.max(target.endedAt, nowSec);
    target.totalDwellSeconds = target.entries.reduce((sum, e) => sum + (e.dwellSeconds || 0), 0);
    const topicSet = new Set([...(target.topics || []), entry.topic]);
    if (topicSet.size > 1) topicSet.delete("general-web");
    target.topics = Array.from(topicSet).slice(0, 8);
    if (entry.intentChannel && entry.intentChannel !== "web") {
      target.primaryChannel = entry.intentChannel;
    }
    target.title = buildFriendlySessionTitle(target.entries, target.topics);
    const hosts = Array.from(new Set(target.entries.map((e) => e.host))).slice(0, 3);
    target.summary = `${target.entries.length} page${target.entries.length === 1 ? "" : "s"} across ${hosts.join(", ")}`;
  }

  list.sort((a, b) => b.startedAt - a.startedAt);
  return list.slice(0, MAX_LOCAL_SESSIONS);
}

/**
 * Filters local sessions 100% in the user's browser CPU by keyword and friendly time preset.
 */
export function filterLocalSessions(sessions, { q = "", preset = "all", nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  let fromSec = null;
  let toSec = null;

  if (preset === "today") {
    fromSec = nowSec - 24 * 3600;
  } else if (preset === "7d") {
    fromSec = nowSec - 7 * 86400;
  } else if (preset === "1m") {
    const c = nowSec - 30 * 86400;
    fromSec = c - 20 * 86400;
    toSec = c + 20 * 86400;
  } else if (preset === "3m") {
    const c = nowSec - 91 * 86400;
    fromSec = c - 35 * 86400;
    toSec = c + 35 * 86400;
  } else if (preset === "6m") {
    const c = nowSec - 182 * 86400;
    fromSec = c - 45 * 86400;
    toSec = c + 45 * 86400;
  }

  const terms = String(q || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  return list.filter((s) => {
    if (fromSec !== null && (s.endedAt || s.startedAt) < fromSec) return false;
    if (toSec !== null && s.startedAt > toSec) return false;
    if (terms.length > 0) {
      const hay = [
        s.title,
        s.summary,
        ...(s.topics || []),
        ...(s.entries || []).map((e) => `${e.titleClean} ${e.host} ${e.pathClean} ${e.intentChannel}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!terms.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
}

/**
 * Selects only the top 1–8 locally relevant sessions in the browser before calling Gemini,
 * keeping token usage and server bandwidth tiny.
 */
export function selectSessionsForChat(sessions, question, focusedSessionId = "", nowSec = Math.floor(Date.now() / 1000)) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (focusedSessionId) {
    const exact = list.find((s) => s.sessionId === focusedSessionId);
    if (exact) return { selected: [exact], scopeLabel: `${exact.title}` };
  }

  const qLower = String(question || "").toLowerCase();
  let preset = "all";
  const mMatch = qLower.match(/(\d+)\s*months?\s*ago/);
  if (mMatch) {
    const n = Number(mMatch[1]);
    if (n >= 5) preset = "6m";
    else if (n >= 2) preset = "3m";
    else preset = "1m";
  } else if (/\blast\s+month\b/.test(qLower)) {
    preset = "1m";
  } else if (/\btoday\b|\byesterday\b/.test(qLower)) {
    preset = "today";
  } else if (/\blast\s+week\b|\bthis\s+week\b/.test(qLower)) {
    preset = "7d";
  }

  let pool = filterLocalSessions(list, { preset, nowSec });
  if (pool.length === 0 && preset !== "all") {
    // Fall back to full list if user asks about a timeframe before they installed, so Gemini can tell them honestly
    pool = list.slice(0, 6);
  }

  const words = qLower
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const scored = pool.map((s) => {
    const text = [s.title, s.summary, ...(s.topics || []), ...(s.entries || []).map((e) => `${e.titleClean} ${e.host}`)]
      .join(" ")
      .toLowerCase();
    let score = 1;
    for (const w of words) {
      if (text.includes(w)) score += 3;
    }
    return { s, score };
  });

  scored.sort((a, b) => b.score - a.score || b.s.startedAt - a.s.startedAt);
  return { selected: scored.slice(0, 8).map((x) => x.s), scopeLabel: "" };
}
