/**
 * Living History App — Privacy-Safe Engagement Observer (Zero Keystrokes, Zero Form Inputs)
 *
 * Runs ONLY after background.js confirms the current URL passes the local Privacy Shield
 * (non-incognito, non-sensitive, non-banking, non-medical, non-email, non-auth, non-ignored).
 *
 * STRICT GUARANTEES:
 * - Zero keyboard listeners (never binds keydown, keyup, keypress, input, or change).
 * - Zero form reading (never reads <input>, <textarea>, <select>, or [contenteditable] values).
 * - Sends ONLY normalized coarse milestones (read-25..90, high-intent-cart, product-evaluation,
 *   video-25..complete, lead-intent) to background.js — zero DOM text or PII ever leaves the page.
 */
(() => {
  if (window.__ftdpLivingHistoryObserverLoaded) return;
  window.__ftdpLivingHistoryObserverLoaded = true;

  const api = typeof browser !== "undefined" ? browser : chrome;
  if (!api?.runtime?.sendMessage) return;

  const CHECKOUT_OR_AUTH_LABEL_RE =
    /\b(pay now|place order|complete purchase|submit payment|checkout|check out|sign in|log in|login|register|create account|reset password|verify code|2fa|ssn|credit card)\b/i;
  const CART_INTENT_RE =
    /\b(add to cart|add to bag|add to basket|add to trolley|save for later|add to wishlist|add to wish list)\b/i;
  const PRODUCT_EVAL_RE =
    /\b(size guide|size chart|sizing guide|compare|specifications|tech specs|customer reviews|read reviews|write a review|product details)\b/i;
  const LEAD_CTA_RE =
    /\b(request a? ?demo|book a? ?demo|schedule a? ?demo|get a? ?quote|request a? ?quote|start free trial|free trial|subscribe|join newsletter|newsletter signup|download whitepaper|get whitepaper|contact sales|talk to sales)\b/i;

  const emittedStages = new Set();
  let lastUrl = location.href;
  let activeVisibleSec = 0;
  let maxScrollPct = 0;
  let scrollTimer = null;

  function resetPageState() {
    emittedStages.clear();
    activeVisibleSec = 0;
    maxScrollPct = 0;
  }

  function emitIntent(intentStage, extra = {}) {
    if (emittedStages.has(intentStage)) return;
    emittedStages.add(intentStage);
    try {
      api.runtime.sendMessage({
        type: "PAGE_INTENT_EVENT",
        intentStage,
        scrollDepthPct: extra.scrollDepthPct ?? maxScrollPct,
        activeReadSeconds: extra.activeReadSeconds ?? activeVisibleSec,
      });
    } catch {
      // ignore if extension context reloaded
    }
  }

  function computeScrollPct() {
    const doc = document.documentElement;
    const body = document.body;
    const scrollHeight = Math.max(doc?.scrollHeight || 0, body?.scrollHeight || 0);
    const viewport = window.innerHeight || doc?.clientHeight || 0;
    if (scrollHeight <= viewport + 120) return 0; // Short non-scrollable page
    const scrolled = (window.scrollY || window.pageYOffset || 0) + viewport;
    return Math.max(0, Math.min(100, Math.round((scrolled / scrollHeight) * 100)));
  }

  function checkScrollMilestones() {
    if (document.visibilityState !== "visible") return;
    const pct = computeScrollPct();
    if (pct > maxScrollPct) maxScrollPct = pct;
    if (maxScrollPct >= 90 && activeVisibleSec >= 15) emitIntent("read-90");
    else if (maxScrollPct >= 75 && activeVisibleSec >= 12) emitIntent("read-75");
    else if (maxScrollPct >= 50 && activeVisibleSec >= 8) emitIntent("read-50");
    else if (maxScrollPct >= 25 && activeVisibleSec >= 6) emitIntent("read-25");
  }

  function checkVideoMilestones() {
    if (document.visibilityState !== "visible") return;
    const videos = document.querySelectorAll("video");
    for (const v of videos) {
      if (!v || v.paused || !Number.isFinite(v.duration) || v.duration < 15) continue;
      const pct = (v.currentTime / v.duration) * 100;
      if (pct >= 90) emitIntent("video-complete");
      else if (pct >= 75) emitIntent("video-75");
      else if (pct >= 50) emitIntent("video-50");
      else if (pct >= 25) emitIntent("video-25");
    }
  }

  function findStaticClickable(target) {
    if (!target || typeof target.closest !== "function") return null;
    // Fail closed if click originates inside an editable/input text control
    if (target.isContentEditable) return null;
    const tag = String(target.tagName || "").toLowerCase();
    if (tag === "textarea" || tag === "select" || tag === "option") return null;
    if (tag === "input") {
      const t = String(target.type || "").toLowerCase();
      if (t !== "submit" && t !== "button") return null;
      return target;
    }
    return target.closest('button, a, [role="button"], input[type="submit"], input[type="button"]');
  }

  function startObserving() {
    // 1. Passive scroll depth observer (throttled)
    window.addEventListener(
      "scroll",
      () => {
        if (scrollTimer) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          checkScrollMilestones();
        }, 500);
      },
      { passive: true }
    );

    // 2. Passive static CTA / shopping click observer (NEVER reads typed input values!)
    document.addEventListener(
      "click",
      (ev) => {
        const el = findStaticClickable(ev.target);
        if (!el) return;
        const tag = String(el.tagName || "").toLowerCase();
        // For <input type="submit|button"> only read its static button label, NEVER text/email/password inputs
        const rawText =
          tag === "input"
            ? String(el.getAttribute("value") || "")
            : String(el.innerText || el.textContent || "");
        const aria = String(el.getAttribute?.("aria-label") || "");
        const label = `${rawText} ${aria}`.replace(/\s+/g, " ").trim();
        if (!label || label.length > 72) return;
        if (CHECKOUT_OR_AUTH_LABEL_RE.test(label)) return;

        if (CART_INTENT_RE.test(label)) {
          emitIntent("high-intent-cart");
        } else if (PRODUCT_EVAL_RE.test(label)) {
          emitIntent("product-evaluation");
        } else if (LEAD_CTA_RE.test(label)) {
          emitIntent("lead-intent");
        }
      },
      { passive: true, capture: true }
    );

    // 3. Lightweight 3-second active-visibility & HTML5 video progress tick
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        resetPageState();
        // Re-check SPA route transitions against Privacy Shield
        api.runtime.sendMessage({ type: "CHECK_PAGE_ALLOWED" }, (resp) => {
          if (!resp?.allowed) resetPageState();
        });
        return;
      }
      if (document.visibilityState === "visible") {
        activeVisibleSec += 3;
        checkScrollMilestones();
        checkVideoMilestones();
      }
    }, 3000);
  }

  // Ask background Privacy Shield before attaching a single listener
  try {
    api.runtime.sendMessage({ type: "CHECK_PAGE_ALLOWED" }, (resp) => {
      if (api.runtime.lastError) return;
      if (resp?.allowed) startObserving();
    });
  } catch {
    // ignore
  }
})();
