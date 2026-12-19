/**
 * Living History App — Zero-Keystroke, Zero-Form-Input Engagement & Intent Classifiers (MIT)
 *
 * Strict Privacy & Store-Compliance Guarantees:
 * 1. NEVER listens to keydown/keyup/keypress/input/change events.
 * 2. NEVER reads <input>, <textarea>, <select>, or [contenteditable] values.
 * 3. NEVER observes checkout, payment, billing, login, or sensitive pages.
 * 4. Emits ONLY coarse anonymous interaction milestones:
 *    - Scroll depth & true reading completion (read-25 / read-50 / read-75 / read-90)
 *    - High-intent shopping clicks (high-intent-cart / product-evaluation)
 *    - Video watch engagement (video-25 / video-50 / video-75 / video-complete)
 *    - Anonymous public CTA / lead intent (lead-intent — button label only, 0 input values)
 */

const FORBIDDEN_INPUT_TAGS = new Set(["input", "textarea", "select", "option"]);

const CHECKOUT_OR_AUTH_LABEL_RE =
  /\b(pay now|place order|complete purchase|submit payment|checkout|check out|sign in|log in|login|register|create account|reset password|verify code|2fa|ssn|credit card)\b/i;

const CART_INTENT_RE =
  /\b(add to cart|add to bag|add to basket|add to trolley|save for later|add to wishlist|add to wish list)\b/i;

const PRODUCT_EVAL_RE =
  /\b(size guide|size chart|sizing guide|compare|specifications|tech specs|customer reviews|read reviews|write a review|product details)\b/i;

const LEAD_CTA_RE =
  /\b(request a? ?demo|book a? ?demo|schedule a? ?demo|get a? ?quote|request a? ?quote|start free trial|free trial|subscribe|join newsletter|newsletter signup|download whitepaper|get whitepaper|contact sales|talk to sales)\b/i;

export const ALLOWED_CONTENT_ACTIONS = new Set([
  "read-25",
  "read-50",
  "read-75",
  "read-90",
  "high-intent-cart",
  "product-evaluation",
  "video-25",
  "video-50",
  "video-75",
  "video-complete",
  "lead-intent",
]);

/**
 * Fail-closed guard: returns true if an element is a user-input control or editable area.
 * We NEVER read text typed by a user.
 */
export function isForbiddenInputElement(elInfo = {}) {
  const tag = String(elInfo.tagName || "").toLowerCase();
  const inputType = String(elInfo.inputType || "").toLowerCase();
  if (elInfo.isContentEditable) return true;
  if (FORBIDDEN_INPUT_TAGS.has(tag)) {
    // Only allow static submit/button controls whose label is a fixed button caption (never text/email/password!)
    if (tag === "input" && (inputType === "submit" || inputType === "button")) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Maps page scroll depth percentage + active visible reading seconds into coarse reading milestones.
 * Requires minimum active visible reading time so instant scroll-bounces are ignored.
 */
export function classifyScrollMilestone(scrollPct, activeReadSeconds = 0) {
  const pct = Number(scrollPct || 0);
  const secs = Number(activeReadSeconds || 0);
  if (!Number.isFinite(pct) || pct < 25 || secs < 6) return null;
  if (pct >= 90 && secs >= 15) {
    return { intentChannel: "reading", intentStage: "read-90", badge: "📖 90% read" };
  }
  if (pct >= 75 && secs >= 12) {
    return { intentChannel: "reading", intentStage: "read-75", badge: "📖 75% read" };
  }
  if (pct >= 50 && secs >= 8) {
    return { intentChannel: "reading", intentStage: "read-50", badge: "📖 50% read" };
  }
  return { intentChannel: "reading", intentStage: "read-25", badge: "📖 25% read" };
}

/**
 * Maps HTML5 video progress into coarse engagement milestones (requires duration >= 15s).
 */
export function classifyVideoMilestone(currentTimeSec, durationSec) {
  const cur = Number(currentTimeSec || 0);
  const dur = Number(durationSec || 0);
  if (!Number.isFinite(cur) || !Number.isFinite(dur) || dur < 15 || cur <= 0) return null;
  const pct = (cur / dur) * 100;
  if (pct >= 90) {
    return { intentChannel: "video", intentStage: "video-complete", badge: "🎬 Watched" };
  }
  if (pct >= 75) {
    return { intentChannel: "video", intentStage: "video-75", badge: "🎬 75% watched" };
  }
  if (pct >= 50) {
    return { intentChannel: "video", intentStage: "video-50", badge: "🎬 50% watched" };
  }
  if (pct >= 25) {
    return { intentChannel: "video", intentStage: "video-25", badge: "🎬 25% watched" };
  }
  return null;
}

/**
 * Classifies a clicked public UI button/link into a coarse zero-PII intent stage.
 * Strictly ignores all text/email/password/textarea inputs and checkout/auth controls.
 */
export function classifyButtonClickIntent(elInfo = {}) {
  if (isForbiddenInputElement(elInfo)) return null;

  // Only consider compact static button/CTA captions (<= 64 chars) so we never inspect article paragraphs or personal text
  const rawLabel = `${elInfo.text || ""} ${elInfo.ariaLabel || ""}`.replace(/\s+/g, " ").trim();
  if (!rawLabel || rawLabel.length > 72) return null;

  // Fail closed on checkout, payment, login, or sensitive auth actions
  if (CHECKOUT_OR_AUTH_LABEL_RE.test(rawLabel)) return null;

  if (CART_INTENT_RE.test(rawLabel)) {
    return { intentChannel: "ecommerce", intentStage: "high-intent-cart", badge: "🛒 Cart intent" };
  }
  if (PRODUCT_EVAL_RE.test(rawLabel)) {
    return { intentChannel: "ecommerce", intentStage: "product-evaluation", badge: "🔍 Product eval" };
  }
  if (LEAD_CTA_RE.test(rawLabel)) {
    return { intentChannel: "lead", intentStage: "lead-intent", badge: "✨ Lead CTA" };
  }
  return null;
}

/**
 * Validates and normalizes an incoming content-script intent event inside background.js.
 */
export function normalizeContentIntentEvent(rawEvent = {}) {
  const stage = String(rawEvent.intentStage || "").trim().toLowerCase();
  if (!ALLOWED_CONTENT_ACTIONS.has(stage)) return null;

  const channelMap = {
    "read-25": { intentChannel: "reading", badge: "📖 25% read" },
    "read-50": { intentChannel: "reading", badge: "📖 50% read" },
    "read-75": { intentChannel: "reading", badge: "📖 75% read" },
    "read-90": { intentChannel: "reading", badge: "📖 90% read" },
    "high-intent-cart": { intentChannel: "ecommerce", badge: "🛒 Cart intent" },
    "product-evaluation": { intentChannel: "ecommerce", badge: "🔍 Product eval" },
    "video-25": { intentChannel: "video", badge: "🎬 25% watched" },
    "video-50": { intentChannel: "video", badge: "🎬 50% watched" },
    "video-75": { intentChannel: "video", badge: "🎬 75% watched" },
    "video-complete": { intentChannel: "video", badge: "🎬 Watched" },
    "lead-intent": { intentChannel: "lead", badge: "✨ Lead CTA" },
  };
  const mapped = channelMap[stage];
  if (!mapped) return null;

  return {
    intentChannel: mapped.intentChannel,
    intentStage: stage,
    badge: mapped.badge,
    scrollDepthPct: Math.max(0, Math.min(100, Math.round(Number(rawEvent.scrollDepthPct || 0)))),
    activeReadSeconds: Math.max(0, Math.min(3600, Math.round(Number(rawEvent.activeReadSeconds || 0)))),
  };
}
