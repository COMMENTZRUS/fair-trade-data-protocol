(function () {
  function detectTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (_) {
      return "";
    }
  }

  function init() {
    document.querySelectorAll(".ftdp-shop-form").forEach(function (form) {
      if (form.dataset.bound) return;
      form.dataset.bound = "1";
      var card = form.closest("[data-ftdp-proxy]");
      var proxy = (card && card.getAttribute("data-ftdp-proxy")) || "/apps/ftdp-compliance";
      var listSlug = (card && card.getAttribute("data-ftdp-list")) || "shopify-buyers";
      var policyVersion = (card && card.getAttribute("data-ftdp-policy")) || "2026-04";

      form.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var status = form.querySelector(".ftdp-shop-status");
        var btn = form.querySelector("button[type='submit']");
        var fd = new FormData(form);
        if (btn) btn.disabled = true;
        if (status) status.textContent = "Recording verified consent receipt...";
        try {
          var res = await fetch(proxy.replace(/\/+$/, "") + "/opt-in", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: String(fd.get("email") || "").trim(),
              emailConsent: fd.get("emailConsent") === "on",
              phone: String(fd.get("phone") || "").trim(),
              smsConsent: fd.get("smsConsent") === "on",
              listSlug: listSlug,
              policyVersion: policyVersion,
              quietHoursTimezone: detectTimezone()
            })
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok && data.consentProofHash) {
            if (status) {
              status.className = "ftdp-shop-status ftdp-shop-ok";
              status.textContent = "Verified receipt saved: " + String(data.consentProofHash).slice(0, 16) + "...";
            }
            form.reset();
          } else if (status) {
            status.className = "ftdp-shop-status ftdp-shop-err";
            status.textContent = data.error || "Could not record consent receipt.";
          }
        } catch (_) {
          if (status) {
            status.className = "ftdp-shop-status ftdp-shop-err";
            status.textContent = "Network error while saving consent.";
          }
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    });

    document.querySelectorAll(".ftdp-shop-revoke-form").forEach(function (form) {
      if (form.dataset.bound) return;
      form.dataset.bound = "1";
      var card = form.closest("[data-ftdp-proxy]");
      var proxy = (card && card.getAttribute("data-ftdp-proxy")) || "/apps/ftdp-compliance";

      form.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var status = form.querySelector(".ftdp-shop-status");
        var fd = new FormData(form);
        var val = String(fd.get("identifier") || "").trim();
        var body = val.indexOf("@") !== -1 ? { email: val } : { phone: val };
        if (status) status.textContent = "Submitting revocation request...";
        try {
          var res = await fetch(proxy.replace(/\/+$/, "") + "/revoke", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok && data.pendingConfirmation) {
            if (status) {
              status.className = "ftdp-shop-status ftdp-shop-ok";
              status.textContent = data.message || "Check your contact address for a confirmation link before erasure.";
            }
            form.reset();
          } else if (res.ok && data.revoked) {
            if (status) {
              status.className = "ftdp-shop-status ftdp-shop-ok";
              status.textContent = "Revoked & erased. Zero-PII proof: " + String(data.revocationProofHash || "").slice(0, 16) + "...";
            }
            form.reset();
          } else if (status) {
            status.className = "ftdp-shop-status ftdp-shop-err";
            status.textContent = data.error || "Could not revoke consent.";
          }
        } catch (_) {
          if (status) {
            status.className = "ftdp-shop-status ftdp-shop-err";
            status.textContent = "Network error during revocation.";
          }
        }
      });
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
