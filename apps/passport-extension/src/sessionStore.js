/**
 * Living History App — Local-First Session Memory Store & Client-Side Search (MIT)
 *
 * Keeps browsing sessions right on the user's own device so search, time-travel filtering
 * ("6 months ago"), and session browsing cost ZERO server database/RAM load.
 */

import { scrubLocalPath } from "./firewall.js";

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

  const safePathClean = scrubLocalPath(visit.pathClean || "/", 140);
  const entry = {
    host: visit.host,
    pathClean: safePathClean,
    cleanUrl: `https://${visit.host}${safePathClean}`,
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
      if (visit.dwellMode === "max") {
        last.dwellSeconds = Math.max(last.dwellSeconds || 0, entry.dwellSeconds);
      } else {
        last.dwellSeconds += entry.dwellSeconds;
      }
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
 * Attaches a zero-keystroke engagement milestone (e.g. "📖 75% read", "🛒 Cart intent",
 * "🎬 75% watched", "✨ Lead CTA") onto the user's current local Living History session.
 */
export function attachSessionEngagement(
  existingSessions,
  { badge, scrollDepthPct = 0, visitedAt = Math.floor(Date.now() / 1000) } = {}
) {
  if (!badge) return existingSessions;
  const list = Array.isArray(existingSessions)
    ? existingSessions.map((s) => ({
        ...s,
        entries: [...(s.entries || [])],
        highlights: Array.isArray(s.highlights) ? [...s.highlights] : [],
      }))
    : [];
  const sessionId = `lh_${Math.floor(visitedAt / 7200)}`;
  const target = list.find((s) => s.sessionId === sessionId);
  if (!target) return list;

  // Replace lower reading/video milestone with higher milestone so badges stay tidy
  const isRead = badge.startsWith("📖");
  const isVideo = badge.startsWith("🎬");
  let nextHighlights = target.highlights.filter((h) => {
    if (isRead && h.startsWith("📖")) return false;
    if (isVideo && h.startsWith("🎬")) return false;
    return h !== badge;
  });
  nextHighlights.push(badge);
  target.highlights = nextHighlights.slice(-4);
  if (scrollDepthPct > (target.maxScrollPct || 0)) {
    target.maxScrollPct = scrollDepthPct;
  }
  return list;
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
 * Computes a compact behavioral pattern snapshot across ALL local sessions (runs 100% in browser)
 * so Gemini can read time-of-day rhythms, deep-reading vs tab-hopping, and recurring obsessions.
 */
export function buildLocalHistoryProfile(sessions, tzOffsetMinutes = new Date().getTimezoneOffset()) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length === 0) return null;

  let minTs = Infinity;
  let maxTs = 0;
  let totalSec = 0;
  let pageCount = 0;
  const topicSec = new Map();
  const topicSessions = new Map();
  const domainMap = new Map();
  const timeOfDay = { morning: 0, afternoon: 0, evening: 0, lateNight: 0 };
  const channelCounts = new Map();
  const highlightCounts = new Map();

  for (const s of list) {
    const startSec = Number(s?.startedAt || 0);
    if (startSec > 0) {
      if (startSec < minTs) minTs = startSec;
      if (startSec > maxTs) maxTs = startSec;
      const d = new Date(startSec * 1000 - tzOffsetMinutes * 60_000);
      const hr = d.getUTCHours();
      if (hr >= 5 && hr < 12) timeOfDay.morning += 1;
      else if (hr >= 12 && hr < 17) timeOfDay.afternoon += 1;
      else if (hr >= 17 && hr < 22) timeOfDay.evening += 1;
      else timeOfDay.lateNight += 1;
    }

    const seenSessionTopics = new Set();
    if (Array.isArray(s?.highlights)) {
      for (const h of s.highlights) {
        if (typeof h === "string" && h.trim()) {
          highlightCounts.set(h, (highlightCounts.get(h) || 0) + 1);
        }
      }
    }

    for (const e of Array.isArray(s?.entries) ? s.entries : []) {
      const sec = Math.max(1, Number(e?.dwellSeconds || 20));
      totalSec += sec;
      pageCount += 1;
      const topic = String(e?.topic || s?.topics?.[0] || "general-web").trim().toLowerCase();
      if (topic) {
        topicSec.set(topic, (topicSec.get(topic) || 0) + sec);
        seenSessionTopics.add(topic);
      }
      const host = String(e?.host || "").trim().toLowerCase().replace(/^www\./, "");
      if (host) {
        const prev = domainMap.get(host) || { visits: 0, sec: 0 };
        prev.visits += 1;
        prev.sec += sec;
        domainMap.set(host, prev);
      }
      const ch = String(e?.intentChannel || "web").trim().toLowerCase();
      if (ch) channelCounts.set(ch, (channelCounts.get(ch) || 0) + 1);
    }

    for (const t of seenSessionTopics) {
      topicSessions.set(t, (topicSessions.get(t) || 0) + 1);
    }
  }

  const fmtDate = (sec) => {
    try {
      return new Date(sec * 1000 - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
    } catch {
      return undefined;
    }
  };

  return {
    totalSessions: list.length,
    ...(minTs < Infinity ? { earliestDate: fmtDate(minTs) } : {}),
    ...(maxTs > 0 ? { latestDate: fmtDate(maxTs) } : {}),
    totalMinutes: Math.max(1, Math.round(totalSec / 60)),
    avgPageMinutes: pageCount > 0 ? Math.round((totalSec / pageCount / 60) * 10) / 10 : undefined,
    topTopics: Array.from(topicSec.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([topic, sec]) => ({
        topic,
        minutes: Math.max(1, Math.round(sec / 60)),
        sessions: topicSessions.get(topic) || 1,
      })),
    topDomains: Array.from(domainMap.entries())
      .sort((a, b) => b[1].visits - a[1].visits || b[1].sec - a[1].sec)
      .slice(0, 8)
      .map(([host, info]) => ({
        host,
        visits: info.visits,
        minutes: Math.max(1, Math.round(info.sec / 60)),
      })),
    timeOfDay,
    channelMix: Array.from(channelCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([channel, count]) => ({ channel, count })),
    topHighlights: Array.from(highlightCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([h]) => h),
  };
}

/**
 * Selects only the top 1–12 locally relevant sessions in the browser before calling Gemini,
 * keeping token usage and server bandwidth tiny.
 */
export function selectSessionsForChat(sessions, question, focusedSessionId = "", nowSec = Math.floor(Date.now() / 1000)) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (focusedSessionId) {
    const exact = list.find((s) => s.sessionId === focusedSessionId);
    if (exact) return { selected: [exact], scopeLabel: `${exact.title}` };
  }

  const qLower = String(question || "").toLowerCase();

  // Reflective / "about me" queries: sample diverse deep-dives + chronological spread + distinct topics
  const isReflectiveQuery =
    /(about me|who am i|tell you about me|say about me|personality|habits?|patterns?|vibe|roast|obsess|interests?|kind of person|describe me|rabbit ?holes?|what am i into|analyze my)/.test(
      qLower
    );
  if (isReflectiveQuery && list.length > 0) {
    const maxSample = 12;
    if (list.length <= maxSample) {
      return { selected: [...list].sort((a, b) => b.startedAt - a.startedAt), scopeLabel: "Personal Pattern Read (Across Your History)" };
    }
    const chosen = new Map();
    const byDwell = [...list].sort((a, b) => (b.totalDwellSeconds || 0) - (a.totalDwellSeconds || 0));
    const seenTopics = new Set();
    for (const s of byDwell) {
      if (chosen.size >= 6) break;
      const primaryTopic = s.topics?.[0] || "general-web";
      if (!seenTopics.has(primaryTopic) || chosen.size < 3) {
        chosen.set(s.sessionId, s);
        seenTopics.add(primaryTopic);
      }
    }
    const chronological = [...list].sort((a, b) => a.startedAt - b.startedAt);
    const chronoSlots = 6;
    for (let i = 0; i < chronoSlots && chosen.size < maxSample; i++) {
      const idx = Math.round((i * (chronological.length - 1)) / (chronoSlots - 1));
      const s = chronological[idx];
      if (s) chosen.set(s.sessionId, s);
    }
    for (const s of byDwell) {
      if (chosen.size >= maxSample) break;
      chosen.set(s.sessionId, s);
    }
    return {
      selected: Array.from(chosen.values()).sort((a, b) => b.startedAt - a.startedAt),
      scopeLabel: "Personal Pattern Read (Across Your History)",
    };
  }

  // Idea Evolution queries: sample evenly across the user's chronological timeline (oldest -> newest)
  const isEvolutionQuery = /(evolv|chang|over time|from .+ to|arc|progress|journey|timeline|compare .* earlier)/.test(
    qLower
  );
  if (isEvolutionQuery && list.length >= 2) {
    const chronological = [...list].sort((a, b) => a.startedAt - b.startedAt);
    const maxSample = 8;
    let sampled = chronological;
    if (chronological.length > maxSample) {
      sampled = [];
      for (let i = 0; i < maxSample; i++) {
        const idx = Math.round((i * (chronological.length - 1)) / (maxSample - 1));
        sampled.push(chronological[idx]);
      }
    }
    return { selected: sampled, scopeLabel: "Idea Evolution (Oldest → Newest)" };
  }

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

/**
 * Finds a meaningful past memory ("6 months ago", "3 months ago", "1 month ago", or ≥ 7 days ago)
 * for the gentle "Looking Back" card at the top of the History tab.
 */
export function findLookingBackSession(sessions, nowSec = Math.floor(Date.now() / 1000)) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length === 0) return null;

  const targets = [
    { days: 182, tol: 30, label: "6 months ago" },
    { days: 91, tol: 20, label: "3 months ago" },
    { days: 30, tol: 12, label: "1 month ago" },
  ];

  for (const t of targets) {
    const targetTs = nowSec - t.days * 86400;
    const match = list.find((s) => Math.abs((s.startedAt || 0) - targetTs) <= t.tol * 86400);
    if (match) return { session: match, agoLabel: t.label };
  }

  // Fallback: any session at least 7 days old
  const older = list.find((s) => nowSec - (s.startedAt || nowSec) >= 7 * 86400);
  if (older) {
    const daysOld = Math.max(7, Math.round((nowSec - older.startedAt) / 86400));
    const agoLabel = daysOld >= 45 ? `${Math.round(daysOld / 30)} months ago` : `${Math.round(daysOld / 7)} weeks ago`;
    return { session: older, agoLabel };
  }

  return null;
}

/**
 * Formats any single Living History session into clean, paste-ready Markdown for
 * Claude, ChatGPT, Gemini, Cursor, or Obsidian (1-click "Copy to AI Agent").
 */
export function formatSessionMarkdown(session) {
  if (!session) return "";
  const dateStr = new Date((session.startedAt || 0) * 1000).toISOString().slice(0, 10);
  const mins = Math.max(1, Math.round((session.totalDwellSeconds || 60) / 60));
  const topics = (session.topics || []).map((t) => `#${t}`).join(" ");
  const lines = [
    `# Living History Session: ${session.title || "Browsing Session"}`,
    `- **Date:** ${dateStr} (${mins} min)`,
    ...(topics ? [`- **Topics:** ${topics}`] : []),
    "",
    "## Visited Pages (Clean URLs)",
    ...(session.entries || []).map(
      (e) => `- [${e.titleClean || e.host}](${e.cleanUrl || `https://${e.host}${e.pathClean || "/"}`}) (${Math.max(1, Math.round((e.dwellSeconds || 30) / 60))}m)`
    ),
  ];
  return lines.join("\n");
}
