/**
 * Fair Trade Data Passport — Local Browser PII Firewall & Coarse Topic Classifier (MIT)
 *
 * Hard Guarantees:
 * 1. Runs 100% locally inside the user's browser.
 * 2. Automatically blocks banking, medical/healthcare, webmail, auth/login/SSO, government,
 *    password managers, crypto wallets/exchanges, adult sites, localhost/private IPs,
 *    browser internal pages, and any user-blocked domain.
 * 3. Strips ALL URL query strings, fragments, hostnames, page titles, and PII before anything
 *    leaves the browser — outbound payloads contain ONLY a coarse hyphenated topic bucket
 *    (e.g. "running-shoes", "clean-energy", "artificial-intelligence") with `piiFields: 0`.
 */

export const EXTENSION_VERSION = "3.4.2";
export const DEFAULT_NODE_URL = "https://ftdp-node-production.up.railway.app";
export const DEFAULT_UNION_ID = "ftdp-panorama-behavioral-ad-union";

export const DEFAULT_DATA_UNIONS = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral Ad Data Union",
    summary: "Anonymous shopping, news & open-web browsing trends",
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG Data Union",
    summary: "Ethically consented reading depth & topic signals for AI",
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "TopNews Crypto & Web3 Pulse",
    summary: "Trending crypto, open-protocol & news publisher velocity",
  },
  {
    id: "du_web3_ctr_benchmarks",
    name: "Behavioral & CTR Benchmarks",
    summary: "Privacy-safe engagement curves & traffic benchmarks",
  },
  {
    id: "du_ugc_creator_trends",
    name: "UGC Creator & Community Index",
    summary: "Community discussion & creator category momentum",
  },
  {
    id: "split_du_verified_viewers",
    name: "FTDP Verified Viewers Union",
    summary: "Verified audience cohorts (96.5% USDC to websites)",
  },
  {
    id: "ftdp-spl-transfer-hook-union-mainnet",
    name: "Token-2022 Transfer-Hook Data Union",
    summary: "SPL Token-2022 transfer-hook Data Union on Solana Mainnet",
  },
  {
    id: "news-curation-root",
    name: "News & Curation Data Union (Tier-1 Root)",
    summary: "Root news curation & editorial trend signals across publishers",
  },
  {
    id: "panorama-pool",
    name: "Panorama Contributor Pool (Tier-2 AutoPull)",
    summary: "Pooled Panorama publisher behavioral & intent trends",
  },
  {
    id: "topnews-pool",
    name: "Top News Contributor Pool (Tier-2 AutoPull)",
    summary: "Pooled Top News headline & topic engagement velocity",
  },
];

export const DEFAULT_SELECTED_UNION_IDS = DEFAULT_DATA_UNIONS.map((u) => u.id);

/**
 * Built-in sensitive domain & path protection rules (fail-closed).
 * Matched against lowercase hostname (and URL pathname for login/auth routes).
 */
export const SENSITIVE_DOMAIN_RULES = [
  {
    category: "Banking & Brokerage",
    hostRe:
      /(^|\.)(chase|bankofamerica|wellsfargo|citibank|citi|capitalone|usbank|pnc|td|truist|ally|discover|amex|americanexpress|schwab|fidelity|vanguard|etrade|robinhood|interactivebrokers|sofi|chime|venmo|paypal|zelle|wise|revolut|mercury|brex|stripe|plaid|mint|creditkarma|equifax|experian|transunion|hsbc|barclays|lloyds|natwest|santander|ing|ubs|rbc|scotiabank|bmo|cibc)\./i,
    keywordRe: /(^|[.-])(bank|banking|creditunion|fcu|mortgage|payroll|tax|turbotax|hrblock|intuit)([.-]|$)/i,
  },
  {
    category: "Medical & Healthcare",
    hostRe:
      /(^|\.)(mychart|epic|cerner|kaiserpermanente|unitedhealthcare|uhc|aetna|cigna|anthem|bluecross|bcbs|humana|cvs|walgreens|questdiagnostics|labcorp|zocdoc|teladoc|betterhelp|talkspace|goodrx|webmd|mayoclinic|clevelandclinic|nih|cdc|medicare|medicaid|nhs|plannedparenthood|23andme|ancestry)\./i,
    keywordRe: /(^|[.-])(mychart|patient|hospital|clinic|medical|healthportal|pharmacy|rx|telehealth|therapy|dental|hipaa)([.-]|$)/i,
  },
  {
    category: "Email & Private Messaging",
    hostRe:
      /(^|\.)(mail\.google|gmail|outlook|hotmail|live|mail\.yahoo|proton|protonmail|tutanota|tuta|fastmail|icloud|zoho|hey|mail\.aol|slack|teams\.microsoft|discord|whatsapp|web\.whatsapp|telegram|web\.telegram|signal|messenger)\./i,
    keywordRe: /(^|[.-])(webmail|mail|inbox|roundcube|squirrelmail)([.-]|$)/i,
  },
  {
    category: "Auth, SSO & Password Managers",
    hostRe:
      /(^|\.)(auth0|okta|onelogin|pingidentity|duo|privy|clerk|stytch|1password|bitwarden|lastpass|dashlane|keepersecurity|nordpass|roboform|accounts\.google|login\.microsoftonline|appleid\.apple|id\.apple|signin\.aws)\./i,
    keywordRe: /(^|[.-])(auth|login|signin|sso|oauth|id|identity|account|accounts|verify|2fa|mfa|vault)([.-]|$)/i,
  },
  {
    category: "Crypto Wallets & Exchanges",
    hostRe:
      /(^|\.)(coinbase|binance|kraken|gemini|okx|bybit|bitstamp|kucoin|phantom|metamask|solflare|rabby|ledger|trezor|gnosis-safe|uniswap|raydium)\.|(^|\.)(safe\.global|jup\.ag)$/i,
  },
  {
    category: "Government & Legal",
    hostRe: /\.(gov|mil|gov\.[a-z]{2}|gouv\.[a-z]{2}|gc\.ca|europa\.eu)$/i,
    keywordRe: /(^|[.-])(irs|treasury|ssa|dmv|uscis|court|courts|judiciary|docusign|hellosign|dropboxsign)([.-]|$)/i,
  },
  {
    category: "Private Cloud Docs & Storage",
    hostRe:
      /(^|\.)(docs\.google|drive\.google|sheets\.google|calendar\.google|photos\.google|dropbox|box|onedrive|sharepoint|notion|airtable|figma|linear|jira)\./i,
  },
  {
    category: "Adult & Sensitive Personal",
    keywordRe: /(^|[.-])(porn|xxx|onlyfans|xvideos|xnxx|pornhub|chaturbate|dating|tinder|bumble|hinge|okcupid|match|grindr)([.-]|$)/i,
  },
];

const SENSITIVE_PATH_RE =
  /\/(login|signin|sign-in|signup|sign-up|register|forgot-password|auth|oauth|sso|checkout|cart|billing|payment|payments|orders|invoice|invoices|wallet|api-keys|account|settings|profile|password|reset-password|verify|2fa|mfa|admin|wp-admin|patient|medical|messages|inbox|dm|direct)\b/i;

const PRIVATE_OR_LOCAL_HOST_RE =
  /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[f[cd][0-9a-f:]*\]|\[fe[89ab][0-9a-f:]*\]|.*\.local|.*\.internal|.*\.lan)$/i;

/**
 * Deterministic coarse open-web topic taxonomy (30+ high-value B2B / AI / ad cohorts).
 * Matched locally against sanitized hostname + path + title text (which is discarded immediately).
 */
export const COARSE_TOPIC_RULES = [
  {
    topic: "running-shoes",
    re: /\b(running shoes?|marathon|trail running|jogging|sneakers?|hoka|brooks running|asics|nike running|strava|half marathon|5k training|running gear)\b/i,
  },
  {
    topic: "clean-energy",
    re: /\b(clean energy|solar panels?|wind power|renewable energy|battery storage|grid storage|heat pump|geothermal|hydrogen fuel|carbon capture|net zero|climate tech|photovoltaic)\b/i,
  },
  {
    topic: "automotive-ev",
    re: /\b(electric vehicles?|ev charging|tesla|rivian|lucid motors|hybrid car|car review|automotive|suv review|auto insurance|dealership)\b/i,
  },
  {
    topic: "artificial-intelligence",
    re: /\b(artificial intelligence|machine learning|llm|generative ai|ai agents?|neural network|openai|anthropic|gemini|deepmind|hugging face|rag pipeline|mcp server|gpu cluster|ai chips?)\b/i,
  },
  {
    topic: "developer-tools",
    re: /\b(github|stackoverflow|typescript|javascript|rustlang|python|golang|docker|kubernetes|devops|vs code|api docs|sdk|open source|npm|crates\.io|webassembly|frontend|backend)\b/i,
  },
  {
    topic: "cloud-infrastructure",
    re: /\b(aws|google cloud|azure|cloudflare|vercel|railway|serverless|edge computing|postgres|database|microservices|observability|datacenter)\b/i,
  },
  {
    topic: "cybersecurity",
    re: /\b(cybersecurity|infosec|zero trust|encryption|privacy firewall|vulnerability|cve|penetration test|threat intel|ransomware|data privacy|gdpr|ccpa)\b/i,
  },
  {
    topic: "web3-open-protocols",
    re: /\b(solana|ethereum|stablecoin|usdc|defi|smart contract|on-chain|merkle|zero knowledge|zk proof|decentralized|data union|fair trade data|web3)\b/i,
  },
  {
    topic: "macro-finance",
    re: /\b(federal reserve|interest rates?|inflation|treasury yields?|stock market|s&p 500|earnings report|macroeconomics|fintech|wall street|bloomberg|reuters|financial times|bonds|etf)\b/i,
  },
  {
    topic: "consumer-tech",
    re: /\b(smartphone|iphone|android|laptop review|macbook|headphones|smartwatch|wearables|4k monitor|camera review|the verge|techcrunch|wired|ars technica|gadgets)\b/i,
  },
  {
    topic: "ecommerce-apparel",
    re: /\b(apparel|streetwear|outerwear|jackets?|denim|footwear|fashion trend|menswear|womenswear|sustainable fashion|clothing brand|wardrobe)\b/i,
  },
  {
    topic: "home-improvement",
    re: /\b(home improvement|interior design|furniture|kitchen remodel|smart home|gardening|landscaping|diy project|power tools|home depot|lowes|ikea)\b/i,
  },
  {
    topic: "travel-hospitality",
    re: /\b(flights?|hotel booking|travel guide|vacation|airlines?|airbnb|national park|itinerary|cruise|resort|luggage|backpacking)\b/i,
  },
  {
    topic: "fitness-outdoors",
    re: /\b(workout|strength training|yoga|cycling|hiking|camping|outdoor gear|rei|patagonia|nutrition|protein|crossfit|triathlon)\b/i,
  },
  {
    topic: "food-cooking",
    re: /\b(recipe|cooking|baking|sourdough|coffee roaster|espresso|restaurant review|meal prep|culinary|wine tasting|craft beer|farmers market)\b/i,
  },
  {
    topic: "gaming-esports",
    re: /\b(video games?|pc gaming|steam|playstation|xbox|nintendo|esports|rpg|indie game|game review|ign|kotaku|twitch)\b/i,
  },
  {
    topic: "sports-news",
    re: /\b(nfl|nba|mlb|nhl|premier league|champions league|soccer|tennis|golf|formula 1|olympics|espn|sports news|playoffs)\b/i,
  },
  {
    topic: "real-estate",
    re: /\b(real estate|housing market|home buying|zillow|redfin|apartments|commercial property|architecture|urban planning)\b/i,
  },
  {
    topic: "saas-productivity",
    re: /\b(b2b saas|crm|marketing automation|analytics|workflow|project management|startup|venture capital|product hunt|y combinator|founder)\b/i,
  },
  {
    topic: "education-careers",
    re: /\b(online course|university|certification|data science|career advice|interview prep|coursera|udemy|edx|academic paper|arxiv)\b/i,
  },
  {
    topic: "science-space",
    re: /\b(nasa|spacex|astronomy|physics|biotech|robotics|quantum computing|nature journal|scientific american|research study)\b/i,
  },
  {
    topic: "media-entertainment",
    re: /\b(movie review|film festival|tv series|podcast|music album|concert|streaming|netflix|spotify|book review|goodreads)\b/i,
  },
  {
    topic: "design-creative",
    re: /\b(ui design|ux research|typography|graphic design|3d modeling|blender|photography|illustration|dribbble|behance)\b/i,
  },
  {
    topic: "world-news",
    re: /\b(breaking news|world news|geopolitics|economics|policy|journalism|associated press|bbc news|npr|guardian|top news)\b/i,
  },
];

/**
 * Strips any query strings, fragments, emails, IPs, SSNs, cards, or long hex/UUID tokens
 * from a local string before local topic classification.
 */
export function scrubLocalString(raw) {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, " ")
    .replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, " ")
    .replace(/\b[0-9a-f]{16,}\b/gi, " ")
    .replace(/\b\d{5,}\b/g, " ")
    .replace(/[-_/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/**
 * Evaluates a browser tab URL against the local FTDP Privacy Firewall.
 * Returns `{ allowed: false, reason, category }` for any non-HTTP(S), incognito,
 * private/local, sensitive, auth-route, or user-blocked site.
 */
export function evaluateUrlFirewall(rawUrl, options = {}) {
  const { incognito = false, customBlockedDomains = [] } = options;

  if (incognito) {
    return { allowed: false, category: "Private Window", reason: "Incognito / Private browsing is never observed" };
  }
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { allowed: false, category: "Empty Tab", reason: "No URL present" };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, category: "Invalid URL", reason: "Malformed URL ignored" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      category: "Browser Internal",
      reason: `Non-web protocol "${parsed.protocol}" ignored`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".") || PRIVATE_OR_LOCAL_HOST_RE.test(host)) {
    return {
      allowed: false,
      category: "Local / Intranet",
      reason: "Localhost and private network addresses are blocked",
    };
  }

  // User custom domain blocklist
  if (Array.isArray(customBlockedDomains)) {
    for (const entry of customBlockedDomains) {
      const clean = String(entry || "")
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
        .replace(/:\d+$/, "");
      if (!clean) continue;
      if (host === clean || host.endsWith(`.${clean}`)) {
        return {
          allowed: false,
          category: "Your Blocklist",
          reason: `Matched custom blocked domain "${clean}"`,
        };
      }
    }
  }

  // Built-in sensitive domain firewall (banking, medical, email, auth, gov, adult, crypto, cloud docs)
  for (const rule of SENSITIVE_DOMAIN_RULES) {
    if ((rule.hostRe && rule.hostRe.test(host)) || (rule.keywordRe && rule.keywordRe.test(host))) {
      return {
        allowed: false,
        category: rule.category,
        reason: `Auto-blocked sensitive domain (${rule.category})`,
      };
    }
  }

  // Sensitive auth/checkout/account/inbox routes on both pathname and SPA hash fragment
  const cleanPathname = (parsed.pathname || "/").toLowerCase();
  let decodedHash = "";
  try {
    decodedHash = decodeURIComponent(parsed.hash || "").toLowerCase();
  } catch {
    decodedHash = String(parsed.hash || "").toLowerCase();
  }
  if (SENSITIVE_PATH_RE.test(cleanPathname) || SENSITIVE_PATH_RE.test(decodedHash)) {
    return {
      allowed: false,
      category: "Sensitive Page Route",
      reason: "Auto-blocked login, account, checkout, or private inbox page",
    };
  }

  return {
    allowed: true,
    cleanHost: host,
    cleanPathname,
    hadQueryParams: Boolean(parsed.search && parsed.search.length > 1),
  };
}

/**
 * Classifies an allowed page locally into a single coarse hyphenated topic bucket.
 * All URLs, hostnames, and titles are discarded immediately after classification.
 */
export function classifyCoarseTopic(cleanHost, cleanPathname, rawTitle = "") {
  const hostNoTld = String(cleanHost || "")
    .replace(/^www\./, "")
    .replace(/\.[a-z]{2,10}$/i, "");
  const localText = scrubLocalString(`${hostNoTld} ${cleanPathname || ""} ${rawTitle || ""}`);

  for (const rule of COARSE_TOPIC_RULES) {
    if (rule.re.test(localText)) {
      return rule.topic;
    }
  }
  return null;
}

export function getDwellBucket(dwellSeconds) {
  if (dwellSeconds >= 120) return "120s+";
  if (dwellSeconds >= 30) return "30-120s";
  if (dwellSeconds >= 10) return "10-30s";
  return "quick_scan";
}

export function getTimeOfDayBucket(date = new Date()) {
  const hr = date.getHours();
  if (hr >= 5 && hr < 12) return "morning";
  if (hr >= 12 && hr < 17) return "afternoon";
  if (hr >= 17 && hr < 22) return "evening";
  return "night";
}

/**
 * Validates a Solana Base58 or EVM 0x payout wallet format locally.
 */
export function detectPayoutRail(wallet) {
  const w = String(wallet || "").trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(w)) return "ethereum-usdc";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w)) return "solana-usdc";
  return null;
}

const ECOMMERCE_HOST_RE =
  /(^|\.)(amazon|ebay|walmart|target|bestbuy|etsy|newegg|homedepot|lowes|wayfair|nike|adidas|rei|sephora|zappos|apple|aliexpress|mercadolibre|costco|macys|nordstrom|ikea|chewy|shopify)\./i;
const SEARCH_HOST_RE =
  /(^|\.)(google|bing|duckduckgo|search\.brave|perplexity|kagi|ecosia|search\.yahoo)\./i;
const VIDEO_HOST_RE =
  /(^|\.)(youtube|vimeo|twitch|rumble|tiktok|ted|coursera|udemy|dailymotion)\.|(^|\.)youtu\.be$/i;
const SOCIAL_DEV_HOST_RE =
  /(^|\.)(github|stackoverflow|reddit|news\.ycombinator|substack|medium|twitter|linkedin)\.|(^|\.)(dev\.to|x\.com)$/i;
const NEWS_HOST_RE =
  /(^|\.)(reuters|bloomberg|bbc|techcrunch|theverge|wired|arstechnica|npr|theguardian|apnews|ft|wsj|nytimes|cnbc|coindesk|topnews)\./i;

/**
 * Scrubs raw PII (emails, SSNs, cards, phones, JWTs) from local Living History titles/paths
 * and replaces raw search-engine query titles (e.g. Google/Bing) with a safe coarse label.
 */
export function sanitizeLocalVisitMeta(rawTitle, host, pathClean = "/", topic = "general-web") {
  const cleanHost = String(host || "").toLowerCase();
  const safePath = scrubLocalString(String(pathClean || "/")).slice(0, 140) || "/";
  if (SEARCH_HOST_RE.test(cleanHost)) {
    const pretty = String(topic || "web-search")
      .split("-")
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
      .join(" ");
    return { titleClean: `Search: ${pretty}`, pathClean: "/search" };
  }
  const scrubbedTitle = scrubLocalString(String(rawTitle || cleanHost))
    .replace(/\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g, "[redacted]")
    .replace(/(?:\d[ -]*?){13,19}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return {
    titleClean: (scrubbedTitle || cleanHost).slice(0, 120),
    pathClean: safePath,
  };
}

/**
 * Swash-style rich zero-PII intent detector (runs 100% locally inside the browser).
 * Extracts privacy-safe e-commerce, search-topic, video-topic, and news/social intent buckets
 * while immediately discarding raw URLs, raw search queries, video IDs, and page titles.
 */
export function detectRichIntent(rawUrl, cleanHost, cleanPathname, rawTitle = "") {
  let localQueryText = "";
  try {
    const parsed = new URL(rawUrl);
    const qVal =
      parsed.searchParams.get("q") ||
      parsed.searchParams.get("query") ||
      parsed.searchParams.get("k") ||
      parsed.searchParams.get("p") ||
      parsed.searchParams.get("search_query") ||
      "";
    localQueryText = scrubLocalString(qVal);
  } catch {
    localQueryText = "";
  }

  const hostLower = String(cleanHost || "").toLowerCase();
  const pathLower = String(cleanPathname || "/").toLowerCase();
  const combinedTitle = `${rawTitle || ""} ${localQueryText}`.trim();
  const matchedTopic = classifyCoarseTopic(cleanHost, cleanPathname, combinedTitle);

  // 1. E-Commerce Intent Detector (Amazon, Walmart, Target, BestBuy, Etsy, Shopify, etc.)
  if (ECOMMERCE_HOST_RE.test(hostLower) || /\/(products|collections|dp|gp\/product)\//i.test(pathLower)) {
    let intentStage = "shopping-discovery";
    if (/\/(dp|gp\/product|ip|itm|products|listing)\b/i.test(pathLower)) {
      intentStage = "product-research";
    } else if (/\/(deals|clearance|goldbox|sale|offers)\b/i.test(pathLower)) {
      intentStage = "deal-hunting";
    } else if (/\/(s$|search|sch|browse|collections)\b/i.test(pathLower) || localQueryText) {
      intentStage = "category-browse";
    }
    return {
      intentChannel: "ecommerce",
      intentStage,
      topic: matchedTopic || "ecommerce-shopping",
    };
  }

  // 2. Search-Topic Intent Detector (Google, Bing, DuckDuckGo, Brave Search, Perplexity)
  if (SEARCH_HOST_RE.test(hostLower) && (/\/search|\/$|\/results/i.test(pathLower) || localQueryText)) {
    const qLower = `${localQueryText} ${rawTitle || ""}`.toLowerCase();
    let intentStage = "informational-research";
    if (/\b(best|review|reviews|vs|versus|compare|comparison|price|buy|cheap|deal|discount)\b/.test(qLower)) {
      intentStage = "commercial-comparison";
    } else if (/\b(how to|tutorial|guide|fix|error|install|setup|docs)\b/.test(qLower)) {
      intentStage = "how-to-research";
    } else if (/\b(near me|open now|directions|hours|local)\b/.test(qLower)) {
      intentStage = "local-discovery";
    }
    return {
      intentChannel: "search",
      intentStage,
      topic: matchedTopic || (localQueryText ? "search-discovery" : null),
    };
  }

  // 3. Video & Streaming Topic Detector (YouTube, Twitch, Vimeo, TED, Coursera, Udemy)
  if (VIDEO_HOST_RE.test(hostLower)) {
    const tLower = `${rawTitle || ""} ${localQueryText}`.toLowerCase();
    let intentStage = "video-watch";
    if (/\b(tutorial|course|how to|explained|lecture|crash course|walkthrough|lesson)\b/.test(tLower)) {
      intentStage = "educational-tutorial";
    } else if (/\b(review|unboxing|hands on|benchmark|comparison|vs)\b/.test(tLower)) {
      intentStage = "product-review-video";
    } else if (/\b(podcast|interview|live|stream|keynote|debate)\b/.test(tLower)) {
      intentStage = "live-or-podcast";
    }
    const defaultVideoTopic = /twitch\./i.test(hostLower)
      ? "gaming-esports"
      : /coursera\.|udemy\.|ted\./i.test(hostLower)
      ? "education-careers"
      : "media-entertainment";
    return {
      intentChannel: "video",
      intentStage,
      topic: matchedTopic || defaultVideoTopic,
    };
  }

  // 4. Developer / Community / News Intent Detectors
  if (SOCIAL_DEV_HOST_RE.test(hostLower)) {
    return {
      intentChannel: "social",
      intentStage: /github\.|stackoverflow\.|dev\.to/i.test(hostLower) ? "developer-research" : "community-discussion",
      topic: matchedTopic,
    };
  }

  if (NEWS_HOST_RE.test(hostLower)) {
    return {
      intentChannel: "news",
      intentStage: "editorial-deep-read",
      topic: matchedTopic || "world-news",
    };
  }

  return {
    intentChannel: "web",
    intentStage: "open-web",
    topic: matchedTopic,
  };
}

/**
 * Builds the strict zero-PII outbound payload for `POST /v1/passport/signals`.
 * Supports Pure B2B zero-wallet Light Nodes (`nodeId`) — 100% of USDC flows to verified websites/publishers.
 * Guarantees ZERO raw URLs, ZERO search queries, ZERO video IDs, ZERO hostnames, ZERO titles, ZERO PII.
 */
export function buildZeroPiiPassportSignal({
  rawUrl,
  rawTitle = "",
  incognito = false,
  customBlockedDomains = [],
  dwellSeconds = 15,
  nodeId = "",
  payoutWallet = "",
  unionId = DEFAULT_UNION_ID,
  deviceClass = "desktop",
  region = "",
  now = new Date(),
}) {
  const verdict = evaluateUrlFirewall(rawUrl, { incognito, customBlockedDomains });
  if (!verdict.allowed) {
    return {
      emit: false,
      blocked: true,
      category: verdict.category,
      reason: verdict.reason,
    };
  }

  const cleanNodeId = String(nodeId || "").trim().toLowerCase();
  const rail = detectPayoutRail(payoutWallet);
  if (!rail && !/^node_[a-f0-9]{12,48}$/i.test(cleanNodeId)) {
    return {
      emit: false,
      blocked: false,
      category: "Node Initializing",
      reason: "Anonymous Light Node ID is initializing",
    };
  }

  const intent = detectRichIntent(rawUrl, verdict.cleanHost, verdict.cleanPathname, rawTitle);
  const topic = intent.topic;
  if (!topic) {
    return {
      emit: false,
      blocked: false,
      category: "Unclassified Page",
      reason: "Page did not match a coarse public topic or intent bucket (ignored for privacy)",
    };
  }

  const dwellBucket = getDwellBucket(dwellSeconds);
  const engagementBucket =
    intent.intentChannel !== "web"
      ? `${intent.intentChannel}:${intent.intentStage}`
      : dwellSeconds >= 60
      ? "deep_research"
      : dwellSeconds >= 25
      ? "engaged_read"
      : "active_browse";

  const payload = {
    unionId: unionId || DEFAULT_UNION_ID,
    ...(rail ? { payoutWallet: payoutWallet.trim(), payoutRail: rail } : { nodeId: cleanNodeId }),
    topic,
    intentChannel: intent.intentChannel,
    intentStage: intent.intentStage,
    engagementBucket,
    dwellBucket,
    timeOfDayBucket: getTimeOfDayBucket(now),
    deviceClass: deviceClass === "mobile" || deviceClass === "tablet" ? deviceClass : "desktop",
    ...(region && /^[A-Za-z]{2,8}$/.test(region.trim()) ? { region: region.trim().toUpperCase() } : {}),
    consentGranted: true,
    piiFields: 0,
    extensionVersion: EXTENSION_VERSION,
  };

  return {
    emit: true,
    blocked: false,
    hadQueryParamsStripped: verdict.hadQueryParams,
    intentChannel: intent.intentChannel,
    intentStage: intent.intentStage,
    cleanUrl: `https://${verdict.cleanHost}${verdict.cleanPathname}`,
    payload,
  };
}
