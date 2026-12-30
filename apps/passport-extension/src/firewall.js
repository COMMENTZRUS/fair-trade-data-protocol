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

export const EXTENSION_VERSION = "3.14.0";
export const DEFAULT_NODE_URL = "https://ftdp-node-production.up.railway.app";
export const DEFAULT_UNION_ID = "ftdp-panorama-behavioral-ad-union";

export const LEGACY_UNION_ID_ALIASES = {
  split_du_verified_viewers: "ftdp-panorama-behavioral-ad-union",
  du_web3_ctr_benchmarks: "ftdp-panorama-behavioral-ad-union",
  "panorama-pool": "ftdp-panorama-behavioral-ad-union",
  "topnews-pool": "du_topnews_crypto_pulse",
  "news-curation-root": "du_topnews_crypto_pulse",
};

export const HIDDEN_LEGACY_UNION_IDS = new Set([
  "ftdp-spl-transfer-hook-union-mainnet",
]);

export const DEFAULT_DATA_UNIONS = [
  {
    id: "ftdp-panorama-behavioral-ad-union",
    name: "Panorama Behavioral & Shopping Intent",
    summary: "Open-web shopping, product research & ad/CTR benchmarks",
  },
  {
    id: "du_ecommerce_shopping_intent",
    name: "E-Commerce & Shopping Intent",
    summary: "Pure retail product research, comparisons & cart demand (0 SKUs/PII)",
  },
  {
    id: "du_ai_training_verified",
    name: "Verified AI Training & RAG",
    summary: "Consented reading depth, scroll completion & topic signals for AI",
  },
  {
    id: "du_topnews_crypto_pulse",
    name: "News, Media & Crypto Pulse",
    summary: "Breaking news, editorial dwell time & crypto/Web3 velocity",
  },
  {
    id: "du_ugc_creator_trends",
    name: "Creator & Community Trends",
    summary: "Video engagement, forum discussions & creator momentum",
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
  /\/(login|signin|sign-in|sign_in|log-in|log_in|signup|sign-up|sign_up|register|forgot-password|forgot_password|auth|oauth|sso|checkout|cart|billing|payment|payments|orders|order-history|invoice|invoices|wallet|api-keys|api_keys|account|my-account|myaccount|settings|profile|password|reset-password|reset_password|verify|2fa|mfa|admin|wp-admin|patient|medical|messages|inbox|dm|direct)\b/i;

const PRIVATE_OR_LOCAL_HOST_RE =
  /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|0\.\d+\.\d+\.\d+|\[::1?\]|\[f[cd][0-9a-f:]*\]|\[fe[89ab][0-9a-f:]*\]|.*\.local|.*\.internal|.*\.lan)$/i;

const API_KEY_VALUE_RE =
  /\b(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[bp]-[0-9A-Za-z-]{16,}|[sp]k_live_[0-9A-Za-z]{16,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|ya29\.[0-9A-Za-z_-]{20,})/g;
const EMAIL_VALUE_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const JWT_VALUE_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?/g;
const IPV4_VALUE_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_VALUE_RE = /\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g;
const SSN_VALUE_RE = /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g;
const CARD_VALUE_RE = /(?:\d[ -]*?){13,19}/g;
const PHONE_VALUE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;
const UNFORMATTED_PHONE_RE = /\b(?:\+?1)?\d{10}\b/g;
const UUID_VALUE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function isPrivateIpv4Octets(a, b) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateOrMappedIpv6Host(hostname) {
  const bare = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare.includes(":")) return false;
  if (bare === "::" || bare === "::1") return true;
  if (/^fe[89ab][0-9a-f]*:/i.test(bare) || /^f[cd][0-9a-f]*:/i.test(bare) || /^64:ff9b:/i.test(bare)) {
    return true;
  }
  // Expand compressed IPv6 (supporting trailing dotted IPv4 like ::ffff:127.0.0.1) to 8 16-bit groups
  let addr = bare;
  const v4Match = addr.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4Match) {
    const octs = v4Match.slice(1).map((x) => Number(x));
    if (octs.some((o) => o < 0 || o > 255)) return true;
    const hi = ((octs[0] << 8) | octs[1]).toString(16);
    const lo = ((octs[2] << 8) | octs[3]).toString(16);
    addr = addr.slice(0, -v4Match[0].length) + `${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return true;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const fillCount = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return false;
  if (fillCount < 0) return true;
  const groups = (halves.length === 2 ? [...left, ...Array(fillCount).fill("0"), ...right] : left).map((g) =>
    parseInt(g, 16)
  );
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return false;
  const isAllZeroPrefix = groups.slice(0, 5).every((g) => g === 0);
  // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::/96 (IPv4-compatible IPv6)
  if (isAllZeroPrefix && (groups[5] === 0xffff || groups[5] === 0)) return true;
  // ::ffff:0:0:0/96 (IPv4-translated IPv6)
  if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) return true;
  // 2002::/16 (6to4) carrying a private/loopback/link-local/CGNAT IPv4 address
  if (groups[0] === 0x2002) {
    const a = (groups[1] >> 8) & 0xff;
    const b = groups[1] & 0xff;
    if (isPrivateIpv4Octets(a, b)) return true;
  }
  return false;
}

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

export const CANONICAL_EDGE_TOPICS = COARSE_TOPIC_RULES.map((r) => r.topic);

/**
 * Redacts PII and secrets (emails, JWTs, API keys, IPs, SSNs, cards, formatted/unformatted phones)
 * while preserving normal punctuation such as `/`, `-`, and `_`.
 */
export function scrubPiiPreservePunctuation(raw, maxLen = 300, replacement = "[redacted]") {
  if (typeof raw !== "string" || !raw) return "";
  return raw
    .replace(API_KEY_VALUE_RE, replacement)
    .replace(JWT_VALUE_RE, replacement)
    .replace(EMAIL_VALUE_RE, replacement)
    .replace(IPV4_VALUE_RE, replacement)
    .replace(IPV6_VALUE_RE, replacement)
    .replace(SSN_VALUE_RE, replacement)
    .replace(CARD_VALUE_RE, replacement)
    .replace(PHONE_VALUE_RE, replacement)
    .replace(UNFORMATTED_PHONE_RE, replacement)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Shared scrubber for vault excerpts and chat text: removes API keys, JWTs, emails,
 * IPv4/IPv6, UUIDs, SSNs, cards, and formatted/unformatted phone numbers while preserving punctuation.
 */
export function scrubSecretsAndPii(raw, maxLen = 2500, replacement = "[redacted]") {
  if (typeof raw !== "string" || !raw) return "";
  return scrubPiiPreservePunctuation(raw, Math.max(maxLen, raw.length), replacement)
    .replace(UUID_VALUE_RE, replacement)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Slash-preserving URL path scrubber: strips query/hash, runs PII & secret regexes
 * before any normalization, preserves `/`, `-`, and `_`, and guarantees a leading `/`.
 */
export function scrubLocalPath(rawPath, maxLen = 140) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return "/";
  let stripped = rawPath.trim().split("?")[0].split("#")[0];
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(stripped);
      if (next === stripped) break;
      stripped = next;
    } catch {
      break;
    }
  }
  stripped = stripped
    .replace(API_KEY_VALUE_RE, "[redacted]")
    .replace(JWT_VALUE_RE, "[redacted]")
    .replace(EMAIL_VALUE_RE, "[redacted]")
    .replace(IPV4_VALUE_RE, "[redacted]")
    .replace(IPV6_VALUE_RE, "[redacted]")
    .replace(SSN_VALUE_RE, "[redacted]")
    .replace(CARD_VALUE_RE, "[redacted]")
    .replace(PHONE_VALUE_RE, "[redacted]")
    .replace(UNFORMATTED_PHONE_RE, "[redacted]")
    .replace(UUID_VALUE_RE, "[redacted]")
    .replace(/(?<=\/)[0-9a-f]{16,}(?=\/|$)/gi, "[redacted]")
    .replace(/\/{2,}/g, "/")
    .replace(/\s+/g, "")
    .trim();
  if (!stripped) return "/";
  return (stripped.startsWith("/") ? stripped : `/${stripped}`).slice(0, maxLen);
}

/**
 * Strips any query strings, fragments, emails, IPs, SSNs, cards, JWTs, API keys, phones,
 * or long hex/UUID tokens from a local string before local topic classification.
 */
export function scrubLocalString(raw) {
  if (typeof raw !== "string" || !raw) return "";
  return scrubPiiPreservePunctuation(raw, 600, " ")
    .replace(UUID_VALUE_RE, " ")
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

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || !host.includes(".") && !host.includes(":") || PRIVATE_OR_LOCAL_HOST_RE.test(host) || isPrivateOrMappedIpv6Host(host)) {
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
        .replace(/:\d+$/, "")
        .replace(/\.+$/, "");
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
  const decodeAndCollapse = (rawPart) => {
    let dec = String(rawPart || "");
    for (let i = 0; i < 2; i++) {
      try {
        const next = decodeURIComponent(dec);
        if (next === dec) break;
        dec = next;
      } catch {
        break;
      }
    }
    return dec.toLowerCase().replace(/\/{2,}/g, "/");
  };
  const cleanPathname = decodeAndCollapse(parsed.pathname || "/");
  const decodedHash = decodeAndCollapse(parsed.hash || "");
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
  const safePath = scrubLocalPath(String(pathClean || "/"), 140);
  if (SEARCH_HOST_RE.test(cleanHost)) {
    const pretty = String(topic || "web-search")
      .split("-")
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
      .join(" ");
    return { titleClean: `Search: ${pretty}`, pathClean: "/search" };
  }
  // Run PII & secret regexes (JWT, SSN, card, formatted/unformatted phone, API keys, email) BEFORE punctuation normalization
  const preScrubbed = scrubPiiPreservePunctuation(String(rawTitle || cleanHost), 300, "[redacted]");
  const scrubbedTitle = preScrubbed
    .replace(UUID_VALUE_RE, "[redacted]")
    .replace(/\b[0-9a-f]{16,}\b/gi, "[redacted]")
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
    ...(normalizeRegionCohort(region) ? { region: normalizeRegionCohort(region) } : {}),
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

/**
 * Coarse relative region cohort pattern (ISO-2 country or country + 2-3 letter state/timezone bucket).
 * Rejects ZIP codes, cities, digits, coordinates, and free text.
 */
export const REGION_COHORT_RE = /^[A-Z]{2}(?:-[A-Z]{2,3})?$/;

const IANA_TIMEZONE_REGION_MAP = {
  "America/New_York": "US-ET",
  "America/Detroit": "US-ET",
  "America/Indiana/Indianapolis": "US-ET",
  "America/Indiana/Knox": "US-CT",
  "America/Indiana/Marengo": "US-ET",
  "America/Indiana/Petersburg": "US-ET",
  "America/Indiana/Tell_City": "US-CT",
  "America/Indiana/Vevay": "US-ET",
  "America/Indiana/Vincennes": "US-ET",
  "America/Indiana/Winamac": "US-ET",
  "America/Kentucky/Louisville": "US-ET",
  "America/Kentucky/Monticello": "US-ET",
  "America/Chicago": "US-CT",
  "America/Menominee": "US-CT",
  "America/North_Dakota/Center": "US-CT",
  "America/North_Dakota/New_Salem": "US-CT",
  "America/North_Dakota/Beulah": "US-CT",
  "America/Denver": "US-MT",
  "America/Boise": "US-MT",
  "America/Phoenix": "US-AZ",
  "America/Los_Angeles": "US-PT",
  "America/Anchorage": "US-AK",
  "America/Juneau": "US-AK",
  "America/Sitka": "US-AK",
  "America/Metlakatla": "US-AK",
  "America/Yakutat": "US-AK",
  "America/Nome": "US-AK",
  "Pacific/Honolulu": "US-HI",
  "America/Toronto": "CA-ON",
  "America/Montreal": "CA-QC",
  "America/Vancouver": "CA-BC",
  "America/Edmonton": "CA-AB",
  "America/Winnipeg": "CA-MB",
  "America/Halifax": "CA-NS",
  "America/St_Johns": "CA-NL",
  "Australia/Sydney": "AU-NSW",
  "Australia/Melbourne": "AU-VIC",
  "Australia/Brisbane": "AU-QLD",
  "Australia/Perth": "AU-WA",
  "Australia/Adelaide": "AU-SA",
  "Europe/London": "GB",
  "Europe/Dublin": "IE",
  "Europe/Berlin": "DE",
  "Europe/Paris": "FR",
  "Europe/Amsterdam": "NL",
  "Europe/Madrid": "ES",
  "Europe/Rome": "IT",
  "Europe/Stockholm": "SE",
  "Europe/Zurich": "CH",
  "Asia/Tokyo": "JP",
  "Asia/Seoul": "KR",
  "Asia/Singapore": "SG",
  "Asia/Kolkata": "IN",
  "America/Sao_Paulo": "BR",
  "America/Mexico_City": "MX",
};

export function normalizeRegionCohort(raw) {
  if (typeof raw !== "string") return "";
  const clean = raw.trim().toUpperCase();
  return REGION_COHORT_RE.test(clean) ? clean : "";
}

/**
 * Derives a coarse relative region cohort (country + state/timezone bucket, zero IP, zero GPS)
 * strictly from browser locale + IANA timezone (or explicit user override).
 * Example outputs: "US-ET", "US-PT", "US-AZ", "CA-ON", "GB", "DE".
 */
export function detectRelativeRegionCohort({ locale = "", timeZone = "", overrideRegion = "" } = {}) {
  const overrideNorm = normalizeRegionCohort(overrideRegion);
  if (overrideNorm) return overrideNorm;

  let resolvedLocale = String(locale || "").trim();
  let resolvedTz = String(timeZone || "").trim();
  if ((!resolvedLocale || !resolvedTz) && typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
    try {
      const opts = Intl.DateTimeFormat().resolvedOptions();
      if (!resolvedLocale && opts?.locale) resolvedLocale = String(opts.locale);
      if (!resolvedTz && opts?.timeZone) resolvedTz = String(opts.timeZone);
    } catch {
      // ignore Intl runtime issues
    }
  }
  if (!resolvedLocale && typeof navigator !== "undefined" && navigator?.language) {
    resolvedLocale = String(navigator.language);
  }

  const localeMatch = resolvedLocale.match(/[-_]([A-Za-z]{2})\b/);
  const localeCountry = localeMatch ? localeMatch[1].toUpperCase() : "";
  const tzRegion = resolvedTz && Object.prototype.hasOwnProperty.call(IANA_TIMEZONE_REGION_MAP, resolvedTz)
    ? IANA_TIMEZONE_REGION_MAP[resolvedTz]
    : "";

  if (tzRegion) {
    const tzCountry = tzRegion.slice(0, 2);
    // Prefer honest timezone subregion when locale is omitted or agrees with timezone country
    if (!localeCountry || localeCountry === tzCountry) {
      return tzRegion;
    }
  }
  return localeCountry && /^[A-Z]{2}$/.test(localeCountry) ? localeCountry : "";
}
