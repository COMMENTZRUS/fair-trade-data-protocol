/**
 * Living History App — Privacy-Safe Engagement Observer & Opt-In Local Vault Capture
 *
 * Runs ONLY after background.js confirms the current URL passes the local Privacy Shield
 * (non-incognito, non-sensitive, non-banking, non-medical, non-email, non-auth, non-ignored).
 *
 * STRICT GUARANTEES:
 * - Zero keyboard listeners (never binds keydown, keyup, keypress, input, or change).
 * - Default mode reads zero form fields and zero article content.
 * - Optional opt-in `captureSiteContent` (default OFF): sends sanitized main-article prose
 *   (<= 2,500 chars, PII-scrubbed) strictly to the local encrypted vault — NEVER Data Unions.
 * - Optional opt-in `captureFormSubmit` (default OFF): passive `submit`-only listener extracting
 *   strictly allowlisted non-sensitive profile fields while hard-blocking passwords, hidden inputs,
 *   payment cards, OTPs, SSNs, auth/checkout forms, and health/tax/banking fields. Stays 100%
 *   local & encrypted in-browser — NEVER sent to Data Unions or FTDP servers.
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

  const ALLOWED_PROFILE_AUTOCOMPLETE = new Set([
    "email",
    "name",
    "given-name",
    "family-name",
    "tel",
    "street-address",
    "address-line1",
    "address-level2",
    "address-level1",
    "postal-code",
    "country",
    "organization",
  ]);
  const HARD_BLOCK_TYPES = new Set([
    "password",
    "hidden",
    "file",
    "color",
    "range",
    "checkbox",
    "radio",
    "submit",
    "button",
    "reset",
    "image",
  ]);
  const HARD_BLOCK_AC_RE =
    /(password|new-password|current-password|one-time-code|\botp\b|cc-|iban|webauthn|username)/i;
  const HARD_BLOCK_META_RE =
    /(pass(word|wd|code)|pin\b|otp|2fa|mfa|totp|token|secret|api.?key|seed|mnemonic|private.?key|cvv|cvc|cvn|ccnum|card.?num|credit.?card|cardholder|\bcard\b|security.?code|verification.?code|auth.?code|debit|expir|iban|routing|bank|account.?num|ssn|social.?sec|tax.?id|\btin\b|\bein\b|passport|driver|license|med(ical)?|health|diagnos|symptom|\brx\b|prescript|insurance|biometric|\bdob\b|birth)/i;
  const FORM_ABORT_META_RE =
    /(pass(word|wd|code)|otp|2fa|mfa|totp|cvv|cvc|cvn|ccnum|card.?num|credit.?card|cardholder|\bcard\b|security.?code|verification.?code|auth.?code|iban|routing|ssn|social.?sec)/i;
  const FORM_SENSITIVE_VALUE_RE = /\b\d{3}-\d{2}-\d{4}\b|\beyJ[A-Za-z0-9_-]{10,}\./;
  const FORM_CARD_DIGITS_RE = /^\d{13,19}$/;

  const emittedStages = new Set();
  let pageAllowed = false;
  let captureSiteContent = false;
  let captureFormSubmit = false;
  let siteContentCaptured = false;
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
    siteContentCaptured = false;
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

  function scrubExcerptLocal(raw) {
    return String(raw || "")
      .replace(/\b(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[bp]-[0-9A-Za-z-]{16,}|[sp]k_live_[0-9A-Za-z]{16,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|ya29\.[0-9A-Za-z_-]{20,})/g, "[redacted]")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, "[redacted]")
      .replace(/\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g, "[redacted]")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted]")
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[token]")
      .replace(/\b(password|passwd|token|secret|apikey|api_key|auth|session|cookie|ssn|cvv|cvc|iban)\s*[:=]\s*[^\s,;]{1,160}/gi, "$1=[redacted]")
      .replace(/\b(?:\d[ -]*?){13,19}\b/g, (m) => (m.replace(/\D/g, "").length >= 13 ? "[redacted]" : m))
      .replace(/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "[phone]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 2500);
  }

  function maybeCaptureSiteContent() {
    if (!pageAllowed || !captureSiteContent || siteContentCaptured) return;
    if (document.visibilityState !== "visible" || activeVisibleSec < 8) return;
    siteContentCaptured = true;
    const root = document.querySelector("article, main, [role='main']") || document.body;
    if (!root || typeof root.cloneNode !== "function") return;
    const clone = root.cloneNode(true);
    const removeSel =
      "script, style, noscript, iframe, svg, canvas, nav, header, footer, aside, form, input, textarea, select, button, [aria-hidden='true'], [hidden]";
    clone.querySelectorAll?.(removeSel).forEach((n) => n.remove());
    const excerpt = scrubExcerptLocal(clone.textContent || "");
    if (excerpt.length < 40) return;
    void sendRuntimeMessage({
      type: "LOCAL_SITE_CONTENT_CAPTURE",
      excerpt,
    });
  }

  function isHiddenOrSuppressedField(el) {
    if (!el) return true;
    if (el.hidden || el.hasAttribute?.("hidden")) return true;
    if (String(el.getAttribute?.("aria-hidden") || "").toLowerCase() === "true") return true;
    const styleAttr = String(el.getAttribute?.("style") || "").toLowerCase();
    if (/display\s*:\s*none|visibility\s*:\s*hidden/.test(styleAttr)) return true;
    if (typeof window.getComputedStyle === "function" && el.nodeType === 1) {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return true;
      } catch {
        // ignore detached elements
      }
    }
    return false;
  }

  function classifyAllowlistedField(el) {
    const tag = String(el?.tagName || "").toLowerCase();
    if (tag !== "input" && tag !== "select") return null;
    if (isHiddenOrSuppressedField(el)) return null;
    const type = String(el.getAttribute?.("type") || el.type || "text").toLowerCase().trim();
    if (HARD_BLOCK_TYPES.has(type)) return null;
    const ac = String(el.getAttribute?.("autocomplete") || "").toLowerCase().trim();
    if (ac && HARD_BLOCK_AC_RE.test(ac)) return null;
    const name = String(el.getAttribute?.("name") || "");
    const id = String(el.getAttribute?.("id") || "");
    const ariaLabel = String(el.getAttribute?.("aria-label") || "");
    const placeholder = String(el.getAttribute?.("placeholder") || "");
    if (HARD_BLOCK_META_RE.test(`${name} ${id} ${ariaLabel} ${placeholder}`)) return null;

    for (const tok of ac.split(/\s+/)) {
      if (ALLOWED_PROFILE_AUTOCOMPLETE.has(tok)) {
        return { fieldKey: tok, type, autocomplete: ac, name, id, ariaLabel, placeholder };
      }
    }
    if (type === "email") return { fieldKey: "email", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (type === "tel") return { fieldKey: "tel", type, autocomplete: ac, name, id, ariaLabel, placeholder };

    const hint = `${name} ${id} ${ariaLabel} ${placeholder}`.toLowerCase().replace(/[_-]+/g, " ");
    if (/\be-?mail\b/.test(hint)) return { fieldKey: "email", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(first\s*name|given\s*name)\b/.test(hint)) return { fieldKey: "given-name", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(last\s*name|family\s*name|surname)\b/.test(hint)) return { fieldKey: "family-name", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(full\s*name|your\s*name|\bname\b)\b/.test(hint) && !/\b(user\s*name|file\s*name|domain|host|company|card|cardholder)\b/.test(hint)) {
      return { fieldKey: "name", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    }
    if (/\b(phone|mobile|cell|telephone|\btel\b)\b/.test(hint)) return { fieldKey: "phone", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(zip|postal)\b/.test(hint)) return { fieldKey: "postal-code", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(street|address\s*1|address\s*line\s*1|\baddress\b)\b/.test(hint)) return { fieldKey: "street-address", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(city|town|locality)\b/.test(hint)) return { fieldKey: "address-level2", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(state|province|region)\b/.test(hint)) return { fieldKey: "address-level1", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\bcountry\b/.test(hint)) return { fieldKey: "country", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    if (/\b(company|organization|employer|org)\b/.test(hint)) return { fieldKey: "organization", type, autocomplete: ac, name, id, ariaLabel, placeholder };
    return null;
  }

  function extractAllowlistedSubmitFields(form) {
    if (!form || typeof form.querySelectorAll !== "function") return [];
    // Fail-closed: skip entire form if it contains password/card/OTP fields or auth/checkout copy
    if (form.querySelector("input[type='password'], input[autocomplete*='cc-'], input[autocomplete*='one-time-code'], input[autocomplete*='password']")) {
      return [];
    }
    const formHint = `${form.getAttribute?.("action") || ""} ${form.getAttribute?.("name") || ""} ${form.getAttribute?.("id") || ""} ${form.getAttribute?.("aria-label") || ""}`;
    if (CHECKOUT_OR_AUTH_LABEL_RE.test(formHint) || HARD_BLOCK_META_RE.test(formHint)) {
      return [];
    }
    const submitBtn = form.querySelector("button[type='submit'], input[type='submit']");
    const submitLabel = submitBtn
      ? `${submitBtn.textContent || ""} ${submitBtn.getAttribute?.("value") || ""} ${submitBtn.getAttribute?.("aria-label") || ""}`
      : "";
    if (CHECKOUT_OR_AUTH_LABEL_RE.test(submitLabel)) return [];

    // Fail-closed: abort entire form if ANY control carries auth/OTP/card/SSN/bank metadata even without autocomplete
    const allControls = form.querySelectorAll("input, select, textarea");
    for (const ctl of allControls) {
      const metaHint = `${ctl.getAttribute?.("name") || ""} ${ctl.getAttribute?.("id") || ""} ${ctl.getAttribute?.("aria-label") || ""} ${ctl.getAttribute?.("placeholder") || ""}`;
      if (FORM_ABORT_META_RE.test(metaHint)) return [];
    }

    const out = [];
    const controls = form.querySelectorAll("input, select");
    for (const el of controls) {
      if (out.length >= 12) break;
      const meta = classifyAllowlistedField(el);
      if (!meta) continue;
      // Read field text ONLY inside submit-gated, allowlisted, non-sensitive field capture
      const rawVal = String(el.value || "").replace(/\s+/g, " ").trim();
      if (!rawVal || rawVal.length > 180) continue;
      if (FORM_SENSITIVE_VALUE_RE.test(rawVal)) continue;
      const digitsOnly = rawVal.replace(/\D/g, "");
      if (FORM_CARD_DIGITS_RE.test(digitsOnly) && (meta.fieldKey !== "street-address" || /^[\d\s-]+$/.test(rawVal))) continue;
      out.push({ ...meta, value: rawVal });
    }
    return out;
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
    captureSiteContent = false;
    captureFormSubmit = false;
    resetPageState();
    void sendRuntimeMessage({ type: "CHECK_PAGE_ALLOWED" }).then((resp) => {
      pageAllowed = Boolean(resp?.allowed);
      captureSiteContent = Boolean(resp?.allowed && resp?.captureSiteContent);
      captureFormSubmit = Boolean(resp?.allowed && resp?.captureFormSubmit);
      if (pageAllowed && !listenersAttached) {
        attachObservers();
      }
    });
  }

  function attachObservers() {
    if (listenersAttached) return;
    listenersAttached = true;

    // NOTE: MV3 content scripts run in an isolated world, so history.pushState/replaceState patches only
    // observe isolated-world calls; main-world SPA transitions are caught by window.navigation (Chromium),
    // popstate/hashchange, the 3s poll interval, and synchronous syncRouteIfChanged() checks in event handlers.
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

    // Optional opt-in Save-on-Submit ONLY (never keystroke/input/change listeners)
    document.addEventListener(
      "submit",
      (ev) => {
        if (syncRouteIfChanged()) return;
        if (!pageAllowed || !captureFormSubmit) return;
        const fields = extractAllowlistedSubmitFields(ev.target);
        if (fields.length === 0) return;
        void sendRuntimeMessage({
          type: "LOCAL_FORM_SUBMIT_CAPTURE",
          fields,
        });
      },
      { passive: true, capture: true }
    );

    // Passive metadata-only listener for declarative FTDP compliance consent forms (zero input values read)
    document.addEventListener(
      "submit",
      (ev) => {
        if (syncRouteIfChanged()) return;
        if (!pageAllowed) return;
        const form = ev.target;
        if (!form || typeof form.getAttribute !== "function") return;
        const listSlug = String(form.getAttribute("data-ftdp-compliance-list") || "").trim();
        const purposesAttr = String(form.getAttribute("data-ftdp-purposes") || "").trim();
        if (!listSlug && !purposesAttr) return;
        const checkbox = form.querySelector?.("[data-ftdp-consent-checkbox]");
        if (!checkbox || checkbox.checked !== true) return;
        const purposes = purposesAttr
          ? purposesAttr
              .split(",")
              .map((p) => p.trim())
              .filter(Boolean)
              .slice(0, 6)
          : [];
        void sendRuntimeMessage({
          type: "RECORD_LOCAL_COMPLIANCE_OPTIN",
          listSlug: (listSlug || "default-contacts").slice(0, 64),
          purposes,
          jurisdiction: String(form.getAttribute("data-ftdp-jurisdiction") || "").trim().slice(0, 24),
          deploymentId: String(form.getAttribute("data-ftdp-deployment-id") || "").trim().slice(0, 80),
          title: String(document.title || "").slice(0, 120),
        });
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
        maybeCaptureSiteContent();
      }
    }, 3000);
  }

  function extractActivePageSnapshot() {
    syncRouteIfChanged();
    if (!pageAllowed) {
      return { ok: false, blocked: true, reason: "This page is excluded by Privacy Shield." };
    }
    const root = document.querySelector("article, main, [role='main']") || document.body;
    let excerpt = "";
    if (root && typeof root.cloneNode === "function") {
      const clone = root.cloneNode(true);
      const removeSel =
        "script, style, noscript, iframe, svg, canvas, nav, header, footer, aside, form, input, textarea, select, button, [aria-hidden='true'], [hidden]";
      clone.querySelectorAll?.(removeSel).forEach((n) => n.remove());
      excerpt = scrubExcerptLocal(clone.textContent || "");
    }
    let selection = "";
    try {
      const rawSel = typeof window.getSelection === "function" ? String(window.getSelection() || "") : "";
      selection = rawSel ? scrubExcerptLocal(rawSel).slice(0, 600) : "";
    } catch {
      selection = "";
    }
    return {
      ok: true,
      url: location.href,
      title: String(document.title || "").slice(0, 140),
      excerpt,
      selection,
    };
  }

  if (api?.runtime?.onMessage?.addListener) {
    api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "FTDP_EXTRACT_ACTIVE_PAGE") {
        sendResponse(extractActivePageSnapshot());
        return false;
      }
      return false;
    });
  }

  recheckCurrentRoute();
})();
