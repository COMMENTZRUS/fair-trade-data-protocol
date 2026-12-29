(function () {
  function getTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (_) {
      return "";
    }
  }

  function bindConsentForms() {
    document.querySelectorAll(".ftdp-wp-consent-form").forEach(function (form) {
      if (form.dataset.ftdpBound) return;
      form.dataset.ftdpBound = "1";
      form.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var status = form.querySelector(".ftdp-wp-status");
        var btn = form.querySelector("button[type='submit']");
        var fd = new FormData(form);
        if (btn) btn.disabled = true;
        if (status) status.textContent = "Recording verified consent receipt...";
        try {
          var res = await fetch(window.FTDP_WP.restBase + "/opt-in", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-WP-Nonce": window.FTDP_WP.nonce
            },
            body: JSON.stringify({
              email: String(fd.get("email") || "").trim(),
              emailConsent: fd.get("emailConsent") === "on",
              phone: String(fd.get("phone") || "").trim(),
              smsConsent: fd.get("smsConsent") === "on",
              ftdp_hp: String(fd.get("ftdp_hp") || ""),
              turnstileToken: String(fd.get("cf-turnstile-response") || ""),
              listSlug: form.dataset.list || "",
              quietHoursTimezone: getTimezone()
            })
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok && data.consentProofHash) {
            status.className = "ftdp-wp-status ftdp-ok";
            status.textContent = "Verified receipt saved: " + String(data.consentProofHash).slice(0, 16) + "...";
            form.reset();
          } else {
            status.className = "ftdp-wp-status ftdp-err";
            status.textContent = data.error || "Could not save consent receipt.";
          }
        } catch (_) {
          status.className = "ftdp-wp-status ftdp-err";
          status.textContent = "Network error while saving consent receipt.";
        } finally {
          if (btn) btn.disabled = false;
          if (window.turnstile && typeof window.turnstile.reset === "function") {
            try { window.turnstile.reset(); } catch (_) {}
          }
        }
      });
    });
  }

  function bindRevokeForms() {
    document.querySelectorAll(".ftdp-wp-revoke-form").forEach(function (form) {
      if (form.dataset.ftdpBound) return;
      form.dataset.ftdpBound = "1";
      form.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        var status = form.querySelector(".ftdp-wp-status");
        var btn = form.querySelector("button[type='submit']");
        var fd = new FormData(form);
        var val = String(fd.get("identifier") || "").trim();
        var payload = val.indexOf("@") !== -1 ? { email: val } : /^0x[0-9a-fA-F]{64}$/.test(val) ? { subjectHash: val } : { phone: val };
        payload.ftdp_hp = String(fd.get("ftdp_hp") || "");
        payload.turnstileToken = String(fd.get("cf-turnstile-response") || "");
        if (btn) btn.disabled = true;
        if (status) status.textContent = "Submitting revocation request...";
        try {
          var res = await fetch(window.FTDP_WP.restBase + "/revoke", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-WP-Nonce": window.FTDP_WP.nonce
            },
            body: JSON.stringify(payload)
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok && data.pendingConfirmation) {
            if (status) {
              status.className = "ftdp-wp-status ftdp-ok";
              status.textContent = data.message || "If a matching record exists, check your email for a confirmation link.";
            }
            form.reset();
          } else if (res.ok && data.revoked) {
            if (status) {
              status.className = "ftdp-wp-status ftdp-ok";
              status.textContent = "Revoked & erased. Zero-PII proof: " + String(data.revocationProofHash || "").slice(0, 16) + "...";
            }
            form.reset();
          } else {
            if (status) {
              status.className = "ftdp-wp-status ftdp-err";
              status.textContent = data.error || "Revocation failed.";
            }
          }
        } catch (_) {
          if (status) {
            status.className = "ftdp-wp-status ftdp-err";
            status.textContent = "Network error while revoking consent.";
          }
        } finally {
          if (btn) btn.disabled = false;
          if (window.turnstile && typeof window.turnstile.reset === "function") {
            try { window.turnstile.reset(); } catch (_) {}
          }
        }
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { bindConsentForms(); bindRevokeForms(); });
  } else {
    bindConsentForms();
    bindRevokeForms();
  }
})();
