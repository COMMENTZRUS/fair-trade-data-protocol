/**
 * Living History App — Privacy-Safe Engagement Observer (Zero Keystrokes, Zero Form Inputs)
 *
 * Runs ONLY after background.js confirms the current URL passes the local Privacy Shield
 * (non-incognito, non-sensitive, non-banking, non-medical, non-email, non-auth, non-ignored).
 *
 * STRICT GUARANTEES:
 * - Zero keyboard listeners (never binds keydown, keyup, keypress, input, or change).
 * - Zero form reading (never reads <input>, <textarea>, <select>, or [contenteditable] values).
 * - Cross-browser MV3 Promise-based sendMessage (works cleanly in Chrome, Brave & Firefox).
 * - SPA route changes immediately pause observation until background Privacy Shield re-approves.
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
  let pageAllowed = false;
  let listenersAttached = false;
  let lastUrl = location.href;
  let activeVisibleSec = 0;
  let maxScrollPct = 0;
  let scrollTimer = null;

  function sendRuntimeMessage(payload) {
    try {
      return Promise.resolve(api.runtime.sendMessage(payload)).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function resetPageState() {
    emittedStages.clear();
    activeVisibleSec = 0;
    maxScrollPct = 0;
  }

  function syncRouteIfChanged() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      recheckCurrentRoute();
      return true;
    }
    return false;
  }

  function emitIntent(intentStage, extra = {}) {
    if (syncRouteIfChanged()) return;
    if (!pageAllowed || emittedStages.has(intentStage)) return;
    emittedStages.add(intentStage);
    void sendRuntimeMessage({
      type: "PAGE_INTENT_EVENT",
      intentStage,
      scrollDepthPct: extra.scrollDepthPct ?? maxScrollPct,
      activeReadSeconds: extra.activeReadSeconds ?? activeVisibleSec,
    });
  }

  function computeScrollPct() {
    const doc = document.documentElement;
    const body = document.body;
    const scrollHeight = Math.max(doc?.scrollHeight || 0, body?.scrollHeight || 0);
    const viewport = window.innerHeight || doc?.clientHeight || 0;
    if (scrollHeight <= viewport + 120) return 0;
    const scrolled = (window.scrollY || window.pageYOffset || 0) + viewport;
    return Math.max(0, Math.min(100, Math.round((scrolled / scrollHeight) * 100)));
  }

  function checkScrollMilestones() {
    if (!pageAllowed || document.visibilityState !== "visible") return;
    const pct = computeScrollPct();
    if (pct > maxScrollPct) maxScrollPct = pct;
    if (maxScrollPct >= 90 && activeVisibleSec >= 15) emitIntent("read-90");
    else if (maxScrollPct >= 75 && activeVisibleSec >= 12) emitIntent("read-75");
    else if (maxScrollPct >= 50 && activeVisibleSec >= 8) emitIntent("read-50");
    else if (maxScrollPct >= 25 && activeVisibleSec >= 6) emitIntent("read-25");
  }

  function checkVideoMilestones() {
    if (!pageAllowed || document.visibilityState !== "visible") return;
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

  function recheckCurrentRoute() {
    pageAllowed = false;
    resetPageState();
    void sendRuntimeMessage({ type: "CHECK_PAGE_ALLOWED" }).then((resp) => {
      pageAllowed = Boolean(resp?.allowed);
      if (pageAllowed && !listenersAttached) {
        attachObservers();
      }
    });
  }

  function attachObservers() {
    if (listenersAttached) return;
    listenersAttached = true;

    ["pushState", "replaceState"].forEach((fnName) => {
      const orig = history?.[fnName];
      if (typeof orig !== "function") return;
      try {
        history[fnName] = function () {
          const ret = orig.apply(this, arguments);
          syncRouteIfChanged();
          return ret;
        };
      } catch {
        // ignore if host forbids patching
      }
    });

    if (typeof window.navigation?.addEventListener === "function") {
      window.navigation.addEventListener("navigate", () => {
        setTimeout(() => syncRouteIfChanged(), 0);
      });
    }

    window.addEventListener(
      "scroll",
      () => {
        if (syncRouteIfChanged()) return;
        if (!pageAllowed || scrollTimer) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          if (syncRouteIfChanged()) return;
          checkScrollMilestones();
        }, 500);
      },
      { passive: true }
    );

    document.addEventListener(
      "click",
      (ev) => {
        if (syncRouteIfChanged()) return;
        if (!pageAllowed) return;
        const el = findStaticClickable(ev.target);
        if (!el) return;
        // Fail closed if wrapper contains any input/editable child so user-typed content is never read
        if (el.querySelector?.("input, textarea, select, [contenteditable]")) return;

        const tag = String(el.tagName || "").toLowerCase();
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

    window.addEventListener("popstate", () => {
      lastUrl = location.href;
      recheckCurrentRoute();
    });

    window.addEventListener("hashchange", () => {
      lastUrl = location.href;
      recheckCurrentRoute();
    });

    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        recheckCurrentRoute();
        return;
      }
      if (pageAllowed && document.visibilityState === "visible") {
        activeVisibleSec += 3;
        checkScrollMilestones();
        checkVideoMilestones();
      }
    }, 3000);
  }

  recheckCurrentRoute();
})();
