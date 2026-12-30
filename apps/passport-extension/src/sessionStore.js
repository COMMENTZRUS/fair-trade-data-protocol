/**
 * Living History App — Local-First Session Memory Store & Client-Side Search (MIT)
 *
 * Keeps browsing sessions right on the user's own device so search, time-travel filtering
 * ("6 months ago"), and session browsing cost ZERO server database/RAM load.
 */

import { scrubLocalPath } from "./firewall.js";

const MAX_LOCAL_SESSIONS = 1500;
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

const MAX_PINNED_HIGHLIGHTS_PER_SESSION = 12;

function generateHighlightSuffix() {
  const bytes = new Uint8Array(4);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Date.now().toString(36).slice(-8);
}

/**
 * Pins a clean, PII-scrubbed highlight or AI takeaway directly onto a local session
 * (stored separately from short engagement milestone badges so neither evicts the other).
 */
export function pinSessionHighlight(
  existingSessions,
  {
    sessionId = "",
    text = "",
    domain = "",
    pathClean = "/",
    titleClean = "",
    kind = "highlight",
    pinnedAt = Math.floor(Date.now() / 1000),
  } = {}
) {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (cleanText.length < 8) {
    return { sessions: Array.isArray(existingSessions) ? existingSessions : [], pinned: null };
  }
  const nowSec = Math.floor(Number(pinnedAt) || Date.now() / 1000);
  const targetSessionId = sessionId || `lh_${Math.floor(nowSec / 7200)}`;
  const list = Array.isArray(existingSessions)
    ? existingSessions.map((s) => ({
        ...s,
        entries: [...(s.entries || [])],
        pinnedHighlights: Array.isArray(s.pinnedHighlights) ? [...s.pinnedHighlights] : [],
      }))
    : [];
  const target = list.find((s) => s.sessionId === targetSessionId);
  if (!target) {
    return { sessions: list, pinned: null };
  }

  const normalizedKey = cleanText.toLowerCase();
  const existingIdx = target.pinnedHighlights.findIndex(
    (h) => String(h.text || "").trim().toLowerCase() === normalizedKey
  );
  const highlightKind = kind === "takeaway" || kind === "summary" ? kind : "highlight";
  const safeDomain = String(domain || "").toLowerCase().replace(/^www\./, "").slice(0, 120);
  const safePath = scrubLocalPath(pathClean || "/", 140);
  const record = {
    id:
      existingIdx >= 0 && target.pinnedHighlights[existingIdx]?.id
        ? target.pinnedHighlights[existingIdx].id
        : `hl_${nowSec}_${generateHighlightSuffix()}`,
    text: cleanText,
    domain: safeDomain,
    pathClean: safePath,
    titleClean: String(titleClean || safeDomain || "Saved page").slice(0, 120),
    kind: highlightKind,
    pinnedAt: nowSec,
  };
  if (existingIdx >= 0) {
    target.pinnedHighlights[existingIdx] = record;
  } else {
    target.pinnedHighlights.unshift(record);
    target.pinnedHighlights = target.pinnedHighlights.slice(0, MAX_PINNED_HIGHLIGHTS_PER_SESSION);
  }
  return { sessions: list, pinned: record, sessionId: targetSessionId };
}

/**
 * Removes a pinned highlight from a local session by ID.
 */
export function removeSessionHighlight(existingSessions, sessionId, highlightId) {
  const list = Array.isArray(existingSessions) ? existingSessions : [];
  if (!sessionId || !highlightId) return list;
  return list.map((s) => {
    if (s.sessionId !== sessionId) return s;
    const pinned = Array.isArray(s.pinnedHighlights)
      ? s.pinnedHighlights.filter((h) => h.id !== highlightId)
      : [];
    return { ...s, pinnedHighlights: pinned };
  });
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
  } else if (preset === "1y") {
    fromSec = nowSec - 365 * 86400;
  } else if (preset === "2y") {
    fromSec = nowSec - 730 * 86400;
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

const REFLECTIVE_INSIGHT_RE =
  /(about me|who am i|tell you about me|say about me|personality|habits?|patterns?|vibe|roast|obsess|interests?|kind of person|describe me|rabbit ?holes?|what am i into|analyze my|sleep|chronotype|night owl|early bird|insomnia|work schedule|profession|job hunt|career|travel|location|media|taste|shopping psychology|brand loyalty|deal hunt|cognitive|curiosit|attention span|insecu|anxiet|worr|late[- ]night|hobb|resolution|season|trajectory|stabil|upheaval|milestone|life change|routine|social circle|gift|household|20 things|insights?)/i;

const REFERENCE_HOST_RE = /(wikipedia\.org|arxiv\.org|github\.com|gitlab\.com|stackoverflow\.com|developer\.mozilla\.org|docs\.|medium\.com|substack\.com|scholar\.google|pubmed\.ncbi)/i;
const AGGREGATOR_HOST_RE = /(news\.ycombinator\.com|reddit\.com|x\.com|twitter\.com|tiktok\.com|instagram\.com|threads\.net|bsky\.app|facebook\.com|linkedin\.com)/i;
const MEDIA_HOST_RE = /(youtube\.com|netflix\.com|spotify\.com|twitch\.tv|imdb\.com|letterboxd\.com|goodreads\.com|hulu\.com|max\.com|disneyplus\.com|soundcloud\.com|podcasts\.apple\.com|steam|ign\.com|fandom\.com)/i;
const NEWS_HOST_RE = /(nytimes\.com|wsj\.com|washingtonpost\.com|theguardian\.com|bbc\.|reuters\.com|apnews\.com|bloomberg\.com|ft\.com|economist\.com|theatlantic\.com|substack\.com|npr\.org|techcrunch\.com|theverge\.com|arstechnica\.com|coindesk\.com|cointelegraph\.com)/i;

const TRAVEL_CUE_RE = /\b(flight|airline|airport|hotel|airbnb|vrbo|booking\.com|expedia|kayak|itinerary|transit|subway|train|weather|trip|vacation|passport|maps)\b/i;
const CAREER_CUE_RE = /\b(resume|cv|interview|salary|glassdoor|indeed|linkedin\.com\/jobs|levels\.fyi|job|hiring|onboarding|cover letter|portfolio|certification)\b/i;
const HOUSEHOLD_CUE_RE = /\b(mortgage|home inspection|diy|repair|ikea|homedepot|lowes|zillow|redfin|apartment|moving|pet|dog|cat|puppy|vet|baby|nursery|stroller|parenting|garden|renovat)\b/i;
const SOCIAL_GIFT_CUE_RE = /\b(gift|birthday|anniversary|wedding|party|invite|group trip|restaurant|dinner|date idea|present|florist)\b/i;
const FINANCE_PUBLIC_CUE_RE = /\b(stock|ticker|etf|index fund|retirement|401k|roth|tax|budget|interest rate|inflation|macro|earnings|sec\.gov|investopedia|marketwatch|yahoo finance)\b/i;

function computeJaccardPct(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? Math.round((inter / union) * 100) : 0;
}

/**
 * Computes a rich behavioral pattern snapshot across ALL local sessions (runs 100% in browser)
 * covering routines/chronotype, work rhythm, shopping psychology, cognitive style, evolving
 * vs. faded hobbies, seasonal cycles, and stability vs. upheaval — with zero fabricated claims.
 */
export function buildLocalHistoryProfile(sessions, tzOffsetMinutes = new Date().getTimezoneOffset()) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (list.length === 0) return null;

  let minTs = Infinity;
  let maxTs = 0;
  let totalSec = 0;
  let pageCount = 0;
  let deepDiveSessions = 0;
  let skimSessions = 0;
  let scrollSum = 0;
  let scrollCount = 0;
  let videoSignals = 0;
  let comparisonSignals = 0;
  let cartSignals = 0;
  let researchSignals = 0;
  let shoppingSessions = 0;
  let weekdayDaytimeSessions = 0;
  let weekendSessions = 0;
  let lateNightSessions = 0;
  let twoToFourAmCount = 0;
  let travelCues = 0;
  let careerCues = 0;
  let householdCues = 0;
  let socialGiftingCues = 0;
  let newsEditorialCues = 0;
  let financePublicCues = 0;

  const topicSec = new Map();
  const topicSessions = new Map();
  const topicHosts = new Map();
  const domainMap = new Map();
  const weekdayTopicCounts = new Map();
  const weekdayDomainCounts = new Map();
  const lateNightTopicCounts = new Map();
  const mediaHostCounts = new Map();
  const refHostCounts = new Map();
  const aggHostCounts = new Map();
  const entertainmentTopicCounts = new Map();
  const monthlyMap = new Map();
  const dayFirstHour = new Map();
  const dayLastHour = new Map();
  const daytimeHourCounts = new Array(8).fill(0); // hours 9..16
  const timeOfDay = { morning: 0, afternoon: 0, evening: 0, lateNight: 0 };
  const channelCounts = new Map();
  const highlightCounts = new Map();

  const sortedByTime = [...list]
    .filter((s) => s && typeof s === "object")
    .sort((a, b) => Number(a.startedAt || 0) - Number(b.startedAt || 0));

  for (const s of sortedByTime) {
    const startSec = Number(s?.startedAt || 0);
    const localDate = startSec > 0 ? new Date(startSec * 1000 - tzOffsetMinutes * 60_000) : null;
    const hr = localDate ? localDate.getUTCHours() : 12;
    const dayKey = localDate ? localDate.toISOString().slice(0, 10) : "";
    const monthKey = dayKey ? dayKey.slice(0, 7) : "";
    const dow = localDate ? localDate.getUTCDay() : 3; // 0=Sun, 6=Sat
    const isWeekend = dow === 0 || dow === 6;
    const isLateNightWindow = hr >= 22 || hr < 5;
    const isWeekdayDaytime = !isWeekend && hr >= 9 && hr < 17;

    if (startSec > 0) {
      if (startSec < minTs) minTs = startSec;
      if (startSec > maxTs) maxTs = startSec;
      if (hr >= 5 && hr < 12) timeOfDay.morning += 1;
      else if (hr >= 12 && hr < 17) timeOfDay.afternoon += 1;
      else if (hr >= 17 && hr < 22) timeOfDay.evening += 1;
      else timeOfDay.lateNight += 1;

      if (hr >= 23 || hr < 5) lateNightSessions += 1;
      if (hr >= 2 && hr < 5) twoToFourAmCount += 1;
      if (isWeekend) weekendSessions += 1;
      if (isWeekdayDaytime) {
        weekdayDaytimeSessions += 1;
        daytimeHourCounts[hr - 9] += 1;
      }
      if (dayKey) {
        const floatHr = hr + (localDate ? localDate.getUTCMinutes() / 60 : 0);
        // Treat hours 00-04 as continuation only when checking late-night separately; for wake/sleep window clamp daytime 5..23
        const normHr = floatHr < 4 ? floatHr + 24 : floatHr;
        const prevFirst = dayFirstHour.get(dayKey);
        const prevLast = dayLastHour.get(dayKey);
        if (prevFirst === undefined || normHr < prevFirst) dayFirstHour.set(dayKey, normHr);
        if (prevLast === undefined || normHr > prevLast) dayLastHour.set(dayKey, normHr);
      }
    }

    const entries = Array.isArray(s?.entries) ? s.entries : [];
    const sessDwell = Number(s?.totalDwellSeconds || 0) || entries.reduce((acc, e) => acc + Math.max(1, Number(e?.dwellSeconds || 20)), 0);
    if (sessDwell >= 900) deepDiveSessions += 1;
    else if (entries.length > 0 && sessDwell / entries.length < 60) skimSessions += 1;
    if (typeof s?.maxScrollPct === "number" && s.maxScrollPct > 0) {
      scrollSum += s.maxScrollPct;
      scrollCount += 1;
    }

    const seenSessionTopics = new Set();
    let sessHasShopping = false;
    let sessTravel = false;
    let sessCareer = false;
    let sessHousehold = false;
    let sessSocial = false;
    let sessNews = false;
    let sessFinance = false;

    if (Array.isArray(s?.highlights)) {
      for (const h of s.highlights) {
        if (typeof h === "string" && h.trim()) {
          highlightCounts.set(h, (highlightCounts.get(h) || 0) + 1);
          if (h.startsWith("🎬")) videoSignals += 1;
          if (/cart/i.test(h)) cartSignals += 1;
          if (/compare|evaluat|size/i.test(h)) comparisonSignals += 1;
          if (h.startsWith("📖")) researchSignals += 1;
        }
      }
    }

    for (const e of entries) {
      const sec = Math.max(1, Number(e?.dwellSeconds || 20));
      totalSec += sec;
      pageCount += 1;
      const topic = String(e?.topic || s?.topics?.[0] || "general-web").trim().toLowerCase();
      const host = String(e?.host || "").trim().toLowerCase().replace(/^www\./, "");
      const titleAndPath = `${e?.titleClean || ""} ${e?.pathClean || ""} ${host} ${topic}`;

      if (topic) {
        topicSec.set(topic, (topicSec.get(topic) || 0) + sec);
        seenSessionTopics.add(topic);
        if (isWeekdayDaytime) weekdayTopicCounts.set(topic, (weekdayTopicCounts.get(topic) || 0) + 1);
        if (isLateNightWindow) lateNightTopicCounts.set(topic, (lateNightTopicCounts.get(topic) || 0) + 1);
        if (/ecommerce|shopping|apparel|running-shoes|automotive|consumer-tech/.test(topic)) sessHasShopping = true;
        if (/media-entertainment|gaming|sports-news/.test(topic)) {
          entertainmentTopicCounts.set(topic, (entertainmentTopicCounts.get(topic) || 0) + 1);
        }
        if (host) {
          let hSet = topicHosts.get(topic);
          if (!hSet) {
            hSet = new Set();
            topicHosts.set(topic, hSet);
          }
          hSet.add(host);
        }
      }
      if (host) {
        const prev = domainMap.get(host) || { visits: 0, sec: 0 };
        prev.visits += 1;
        prev.sec += sec;
        domainMap.set(host, prev);
        if (isWeekdayDaytime) weekdayDomainCounts.set(host, (weekdayDomainCounts.get(host) || 0) + 1);
        if (MEDIA_HOST_RE.test(host)) mediaHostCounts.set(host, (mediaHostCounts.get(host) || 0) + 1);
        if (REFERENCE_HOST_RE.test(host)) refHostCounts.set(host, (refHostCounts.get(host) || 0) + 1);
        if (AGGREGATOR_HOST_RE.test(host)) aggHostCounts.set(host, (aggHostCounts.get(host) || 0) + 1);
        if (NEWS_HOST_RE.test(host)) sessNews = true;
      }
      const ch = String(e?.intentChannel || "web").trim().toLowerCase();
      if (ch) {
        channelCounts.set(ch, (channelCounts.get(ch) || 0) + 1);
        if (ch === "shopping" || ch === "ecommerce") sessHasShopping = true;
        if (ch === "video") videoSignals += 1;
      }
      const stage = String(e?.intentStage || "").trim().toLowerCase();
      if (stage === "high-intent-cart" || stage === "cart") cartSignals += 1;
      else if (stage === "product-evaluation" || stage === "comparison") comparisonSignals += 1;
      else if (stage === "research") researchSignals += 1;

      if (TRAVEL_CUE_RE.test(titleAndPath)) sessTravel = true;
      if (CAREER_CUE_RE.test(titleAndPath)) sessCareer = true;
      if (HOUSEHOLD_CUE_RE.test(titleAndPath)) sessHousehold = true;
      if (SOCIAL_GIFT_CUE_RE.test(titleAndPath)) sessSocial = true;
      if (FINANCE_PUBLIC_CUE_RE.test(titleAndPath)) sessFinance = true;
    }

    if (sessHasShopping) shoppingSessions += 1;
    if (sessTravel) travelCues += 1;
    if (sessCareer) careerCues += 1;
    if (sessHousehold) householdCues += 1;
    if (sessSocial) socialGiftingCues += 1;
    if (sessNews) newsEditorialCues += 1;
    if (sessFinance) financePublicCues += 1;

    for (const t of seenSessionTopics) {
      topicSessions.set(t, (topicSessions.get(t) || 0) + 1);
    }

    if (monthKey) {
      let m = monthlyMap.get(monthKey);
      if (!m) {
        m = { sessions: 0, topics: new Map() };
        monthlyMap.set(monthKey, m);
      }
      m.sessions += 1;
      for (const t of seenSessionTopics) {
        m.topics.set(t, (m.topics.get(t) || 0) + 1);
      }
    }
  }

  // Chronotype summary
  const firstHours = Array.from(dayFirstHour.values());
  const lastHours = Array.from(dayLastHour.values());
  const avgFirstHour = firstHours.length > 0 ? Math.round((firstHours.reduce((a, b) => a + b, 0) / firstHours.length) * 10) / 10 : undefined;
  const avgLastHourRaw = lastHours.length > 0 ? lastHours.reduce((a, b) => a + b, 0) / lastHours.length : undefined;
  const avgLastHour = avgLastHourRaw !== undefined ? Math.round(((avgLastHourRaw % 24) * 10)) / 10 : undefined;
  const lateNightPct = Math.round((lateNightSessions / Math.max(1, list.length)) * 100);
  const chronotypeLabel =
    dayFirstHour.size < 3
      ? "early-data"
      : lateNightPct >= 30 || (avgLastHourRaw !== undefined && avgLastHourRaw >= 24)
        ? "night-owl"
        : avgFirstHour !== undefined && avgFirstHour <= 7.5 && lateNightPct < 10
          ? "early-bird"
          : lateNightPct >= 15
            ? "evening-lean"
            : "daytime";

  // Topic evolution (earlier half vs recent half)
  const midIdx = Math.floor(sortedByTime.length / 2);
  const earlyTopics = new Map();
  const recentTopics = new Map();
  if (sortedByTime.length >= 6) {
    for (let i = 0; i < sortedByTime.length; i++) {
      const target = i < midIdx ? earlyTopics : recentTopics;
      const tSet = new Set();
      for (const t of sortedByTime[i].topics || []) {
        const clean = String(t || "").trim().toLowerCase();
        if (clean && clean !== "general-web") tSet.add(clean);
      }
      for (const t of tSet) target.set(t, (target.get(t) || 0) + 1);
    }
  }
  const earlyKeys = new Set(earlyTopics.keys());
  const recentKeys = new Set(recentTopics.keys());
  const risingTopics = [];
  const steadyTopics = [];
  const fadedTopics = [];
  if (sortedByTime.length >= 6) {
    for (const [t, rCnt] of Array.from(recentTopics.entries()).sort((a, b) => b[1] - a[1])) {
      const eCnt = earlyTopics.get(t) || 0;
      if (eCnt === 0 && rCnt >= 2) risingTopics.push(t);
      else if (eCnt > 0 && rCnt >= eCnt * 1.5 && rCnt >= 2) risingTopics.push(t);
      else if (eCnt > 0 && rCnt >= 1) steadyTopics.push(t);
    }
    for (const [t, eCnt] of Array.from(earlyTopics.entries()).sort((a, b) => b[1] - a[1])) {
      const rCnt = recentTopics.get(t) || 0;
      if (eCnt >= 2 && rCnt === 0) fadedTopics.push(t);
    }
  }

  const fmtDate = (sec) => {
    try {
      return new Date(sec * 1000 - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
    } catch {
      return undefined;
    }
  };

  const spanDays = minTs < Infinity && maxTs > 0 ? Math.max(1, Math.round((maxTs - minTs) / 86_400) + 1) : 1;
  const activeDays = Math.max(1, dayFirstHour.size);
  const confidence =
    spanDays >= 360 ? "long-term" : spanDays >= 90 ? "established" : spanDays >= 14 ? "growing" : "early";

  // Loyalty & shopping style
  const totalDomainVisits = Array.from(domainMap.values()).reduce((sum, x) => sum + x.visits, 0) || 1;
  const top3Visits = Array.from(domainMap.values())
    .sort((a, b) => b.visits - a.visits)
    .slice(0, 3)
    .reduce((sum, x) => sum + x.visits, 0);
  const loyaltyTopDomainSharePct = Math.round((top3Visits / totalDomainVisits) * 100);
  const shoppingStyleLabel =
    shoppingSessions === 0
      ? "minimal"
      : comparisonSignals + researchSignals >= cartSignals * 2 && comparisonSignals >= 1
        ? "methodical-researcher"
        : cartSignals > 0 && comparisonSignals === 0
          ? "quick-decider"
          : "browser";

  const avgPageMinutes = pageCount > 0 ? Math.round((totalSec / pageCount / 60) * 10) / 10 : undefined;
  const cognitiveLabel =
    avgPageMinutes !== undefined && (avgPageMinutes >= 3 || deepDiveSessions >= list.length * 0.4)
      ? "deep-diver"
      : avgPageMinutes !== undefined && avgPageMinutes < 1.0
        ? "skimmer"
        : "balanced";

  const quietestDaytimeHour =
    weekdayDaytimeSessions >= 8
      ? 9 + daytimeHourCounts.indexOf(Math.min(...daytimeHourCounts))
      : undefined;

  return {
    totalSessions: list.length,
    ...(minTs < Infinity ? { earliestDate: fmtDate(minTs) } : {}),
    ...(maxTs > 0 ? { latestDate: fmtDate(maxTs) } : {}),
    spanDays,
    activeDays,
    avgSessionsPerWeek: Math.round((list.length / Math.max(1, spanDays / 7)) * 10) / 10,
    confidence,
    totalMinutes: Math.max(1, Math.round(totalSec / 60)),
    avgPageMinutes,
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
    chronotype: {
      ...(avgFirstHour !== undefined ? { avgFirstHour } : {}),
      ...(avgLastHour !== undefined ? { avgLastHour } : {}),
      lateNightPct,
      twoToFourAmCount,
      label: chronotypeLabel,
    },
    workRhythm: {
      weekdayDaytimePct: Math.round((weekdayDaytimeSessions / Math.max(1, list.length)) * 100),
      weekendPct: Math.round((weekendSessions / Math.max(1, list.length)) * 100),
      ...(quietestDaytimeHour !== undefined ? { quietestDaytimeHour } : {}),
      topWeekdayTopics: Array.from(weekdayTopicCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t),
      topWeekdayDomains: Array.from(weekdayDomainCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h]) => h),
    },
    lateNightTopics: Array.from(lateNightTopicCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([topic, sessions]) => ({ topic, sessions })),
    topicArcs: {
      rising: risingTopics.slice(0, 5),
      steady: steadyTopics.slice(0, 5),
      faded: fadedTopics.slice(0, 5),
      halfOverlapPct: computeJaccardPct(earlyKeys, recentKeys),
    },
    shoppingStyle: {
      shoppingSessions,
      comparisonSignals,
      cartSignals,
      researchSignals,
      loyaltyTopDomainSharePct,
      styleLabel: shoppingStyleLabel,
    },
    cognitiveStyle: {
      deepDiveSessions,
      skimSessions,
      avgPagesPerSession: Math.round((pageCount / Math.max(1, list.length)) * 10) / 10,
      ...(scrollCount > 0 ? { avgMaxScrollPct: Math.round(scrollSum / scrollCount) } : {}),
      referenceHosts: Array.from(refHostCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h]) => h),
      aggregatorHosts: Array.from(aggHostCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h]) => h),
      styleLabel: cognitiveLabel,
    },
    mediaTastes: {
      topHosts: Array.from(mediaHostCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h]) => h),
      videoSignals,
      entertainmentTopics: Array.from(entertainmentTopicCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t),
    },
    lifeSignals: {
      travel: travelCues,
      career: careerCues,
      household: householdCues,
      socialGifting: socialGiftingCues,
      newsEditorial: newsEditorialCues,
      financePublic: financePublicCues,
    },
    monthlyActivity: Array.from(monthlyMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-24)
      .map(([month, m]) => ({
        month,
        sessions: m.sessions,
        topTopic: Array.from(m.topics.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "general-web",
      })),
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

  // Reflective / "about me" / 20-insight queries: sample diverse deep-dives + chronological spread + distinct topics
  const isReflectiveQuery = REFLECTIVE_INSIGHT_RE.test(qLower);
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
  } else if (/\b2\s*years?\b|\btwo\s+years?\b/.test(qLower)) {
    preset = "2y";
  } else if (/\blast\s+year\b|\b1\s*year\b|\bone\s+year\b/.test(qLower)) {
    preset = "1y";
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
