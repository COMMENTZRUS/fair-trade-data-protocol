/**
 * Zero-dependency Shopify Compliance Webhook & App Proxy Server for FTDP (`v2.0.0`).
 * - Verifies `X-Shopify-Hmac-Sha256` on all Shopify webhooks (timing-safe).
 * - Verifies Shopify App Proxy HMAC signatures on `/proxy/*`.
 * - Keeps `FTDP_WRITE_TOKEN` strictly server-side (never exposed in Liquid HTML).
 * - Maps Shopify email/SMS marketing consent to timestamped FTDP opt-in proofs &
 *   maps unsubscribes / `customers/redact` GDPR erasure webhooks to zero-PII revocations.
 */
import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

export function normalizeE164Phone(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";
  if (!hasPlus && digits.length === 10) digits = `1${digits}`;
  const e164 = `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : "";
}

export function hashEmail(deploymentId, email) {
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:contact:${String(email).trim().toLowerCase()}`).digest("hex");
}

export function hashPhone(deploymentId, phone) {
  const e164 = normalizeE164Phone(phone);
  if (!e164) return "";
  return "0x" + crypto.createHash("sha256").update(`${deploymentId}:phone:${e164}`).digest("hex");
}

export function verifyShopifyWebhookHmac(rawBody, hmacHeader, secret) {
  if (!hmacHeader || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(hmacHeader).trim(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyShopifyAppProxySignature(queryParams, secret) {
  if (!secret) return false;
  const params = new URLSearchParams(queryParams);
  const signature = params.get("signature");
  if (!signature) return false;
  params.delete("signature");
  const sorted = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("");
  const expected = crypto.createHmac("sha256", secret).update(sorted).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.toLowerCase(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function ftdpPost(config, path, payload) {
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const headers = { "Content-Type": "application/json" };
  if (config.writeToken) headers["x-ftdp-write-token"] = config.writeToken;
  if (config.agentKey) headers["x-ftdp-agent-key"] = config.agentKey;
  const res = await fetchImpl(`${config.endpoint.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function handleCustomerConsentSync(customer, config) {
  const actions = [];
  const email = typeof customer?.email === "string" ? customer.email.trim().toLowerCase() : "";
  const phone = normalizeE164Phone(customer?.phone || customer?.sms_marketing_consent?.phone || "");
  const name = [customer?.first_name, customer?.last_name].filter(Boolean).join(" ").trim();
  const listSlug = config.defaultListSlug || "shopify-buyers";
  const policyVersion = config.policyVersion || "2026-04";

  const emailState = customer?.email_marketing_consent?.state;
  if (email && emailState === "subscribed") {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
      deploymentId: config.deploymentId,
      subjectHash,
      purposes: ["marketing_email"],
      jurisdiction: "GDPR",
      channel: "email",
      policyVersion,
      listSlug,
      optInMethod: "checkbox_form",
      snippetVersion: "1.6.0",
      contactPayload: { email, ...(name ? { name } : {}) },
    });
    actions.push({ channel: "email", action: "opt_in", ok: out.ok, subjectHash, consentProofHash: out.data?.consent?.consentProofHash });
  } else if (email && (emailState === "unsubscribed" || emailState === "redacted")) {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: "GDPR",
      reason: `shopify_email_${emailState}`,
    });
    actions.push({ channel: "email", action: "revoke", ok: out.ok, subjectHash, revocationProofHash: out.data?.revocationProofHash });
  }

  const smsState = customer?.sms_marketing_consent?.state;
  if (phone && smsState === "subscribed") {
    const subjectHash = hashPhone(config.deploymentId, phone);
    const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
      deploymentId: config.deploymentId,
      subjectHash,
      purposes: ["marketing_sms"],
      jurisdiction: "TCPA",
      channel: "sms",
      policyVersion,
      listSlug: `${listSlug}-sms`,
      optInMethod: "checkbox_form",
      snippetVersion: "1.6.0",
      phone,
    });
    actions.push({ channel: "sms", action: "opt_in", ok: out.ok, subjectHash, consentProofHash: out.data?.consent?.consentProofHash });
  } else if (phone && (smsState === "unsubscribed" || smsState === "redacted")) {
    const subjectHash = hashPhone(config.deploymentId, phone);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: "TCPA",
      reason: `shopify_sms_${smsState}`,
    });
    actions.push({ channel: "sms", action: "revoke", ok: out.ok, subjectHash, revocationProofHash: out.data?.revocationProofHash });
  }

  return actions;
}

export async function handleCustomerRedact(payload, config) {
  const actions = [];
  const email = payload?.customer?.email;
  const phone = payload?.customer?.phone;
  if (email) {
    const subjectHash = hashEmail(config.deploymentId, email);
    const out = await ftdpPost(config, "/v1/compliance/revocations", {
      deploymentId: config.deploymentId,
      subjectHash,
      jurisdiction: "GDPR",
      reason: "shopify_customers_redact",
    });
    actions.push({ channel: "email", action: "redact", ok: out.ok, subjectHash });
  }
  if (phone) {
    const subjectHash = hashPhone(config.deploymentId, phone);
    if (subjectHash) {
      const out = await ftdpPost(config, "/v1/compliance/revocations", {
        deploymentId: config.deploymentId,
        subjectHash,
        jurisdiction: "TCPA",
        reason: "shopify_customers_redact",
      });
      actions.push({ channel: "sms", action: "redact", ok: out.ok, subjectHash });
    }
  }
  return actions;
}

function readRawBody(req, maxBytes = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(body);
}

export function createShopifyComplianceServer(config) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://shopify.local");
      if (url.pathname === "/health" && req.method === "GET") {
        return sendJson(res, 200, { ok: true, service: "ftdp-shopify-compliance", version: "2.0.0" });
      }

      if ((url.pathname === "/.well-known/ftdp-consent.json" || url.pathname === "/proxy/manifest") && req.method === "GET") {
        const cleanEp = config.endpoint.replace(/\/+$/, "");
        const policyVersion = config.policyVersion || "2026-04";
        const policyHash = "0x" + crypto.createHash("sha256").update(`ftdp:policy:${config.deploymentId}:${policyVersion}`).digest("hex");
        return sendJson(res, 200, {
          schema: "ftdp-consent-manifest.v1",
          domain: config.shopDomain || String(url.searchParams.get("shop") || "store.myshopify.com"),
          deploymentId: config.deploymentId,
          tier: "free-community",
          policyVersion,
          policyHash,
          allowedPurposes: ["marketing_email", "marketing_sms", "analytics"],
          jurisdictions: ["GDPR", "CCPA", "TCPA"],
          subProcessors: [{ id: "shopify", name: "Shopify", role: "commerce", supportsSignedAck: true }],
          revocationSlaSeconds: 60,
          headers: ["X-FTDP-Consent-Proof", "X-FTDP-Receipt", "X-FTDP-Manifest"],
          zeroPiiPublicProofs: true,
          endpoints: {
            ftdpNode: cleanEp,
            verifyProof: `${cleanEp}/v1/compliance/proofs/{consentProofHash}/verify`,
            verifyRevocationCert: `${cleanEp}/v1/compliance/revocations/{revocationProofHash}/certificate`,
            forceRevokePrepare: `${cleanEp}/v1/consent/force-revoke/prepare`,
          },
          updatedAtIso: new Date().toISOString(),
        });
      }

      if (req.method === "POST" && (url.pathname === "/webhooks/shopify" || url.pathname === "/webhooks/shopify/compliance")) {
        const raw = await readRawBody(req);
        const hmac = req.headers["x-shopify-hmac-sha256"];
        if (!verifyShopifyWebhookHmac(raw, hmac, config.shopifyApiSecret)) {
          return sendJson(res, 401, { error: "Invalid Shopify webhook HMAC" });
        }
        const topic = String(req.headers["x-shopify-topic"] || "");
        const payload = JSON.parse(raw.toString("utf8") || "{}");

        if (topic === "customers/create" || topic === "customers/update") {
          const actions = await handleCustomerConsentSync(payload, config);
          return sendJson(res, 200, { ok: true, topic, actions });
        }
        if (topic === "customers/redact") {
          const actions = await handleCustomerRedact(payload, config);
          return sendJson(res, 200, { ok: true, topic, actions });
        }
        return sendJson(res, 200, { ok: true, topic, handled: true });
      }

      if (req.method === "POST" && url.pathname.startsWith("/proxy/")) {
        if (!verifyShopifyAppProxySignature(url.search, config.shopifyApiSecret)) {
          return sendJson(res, 401, { error: "Invalid Shopify App Proxy signature" });
        }
        const raw = await readRawBody(req);
        const body = JSON.parse(raw.toString("utf8") || "{}");

        if (url.pathname === "/proxy/opt-in") {
          const results = {};
          if (body.email) {
            const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
              deploymentId: config.deploymentId,
              subjectHash: hashEmail(config.deploymentId, body.email),
              purposes: ["marketing_email"],
              jurisdiction: "GDPR",
              channel: "email",
              policyVersion: body.policyVersion || config.policyVersion || "2026-04",
              listSlug: body.listSlug || config.defaultListSlug || "shopify-buyers",
              optInMethod: "checkbox_form",
              snippetVersion: "1.6.0",
              contactPayload: { email: String(body.email).trim().toLowerCase() },
            });
            if (!out.ok) return sendJson(res, out.status || 502, out.data);
            results.email = out.data;
          }
          if (body.smsConsent && body.phone) {
            const pHash = hashPhone(config.deploymentId, body.phone);
            if (pHash) {
              const out = await ftdpPost(config, "/v1/compliance/opt-ins", {
                deploymentId: config.deploymentId,
                subjectHash: pHash,
                purposes: ["marketing_sms"],
                jurisdiction: "TCPA",
                channel: "sms",
                quietHoursTimezone: body.quietHoursTimezone || undefined,
                policyVersion: body.policyVersion || config.policyVersion || "2026-04",
                listSlug: `${body.listSlug || config.defaultListSlug || "shopify-buyers"}-sms`,
                optInMethod: "checkbox_form",
                snippetVersion: "1.6.0",
                phone: normalizeE164Phone(body.phone),
              });
              if (!out.ok) return sendJson(res, out.status || 502, out.data);
              results.sms = out.data;
            }
          }
          const primaryProof = results.email?.consent?.consentProofHash || results.sms?.consent?.consentProofHash;
          if (!primaryProof) return sendJson(res, 400, { error: "Provide an email or opted-in phone number" });
          return sendJson(res, 201, { ok: true, consentProofHash: primaryProof });
        }

        if (url.pathname === "/proxy/revoke") {
          const subjectHash = body.email
            ? hashEmail(config.deploymentId, body.email)
            : body.phone
            ? hashPhone(config.deploymentId, body.phone)
            : "";
          if (!subjectHash) return sendJson(res, 400, { error: "Provide email or phone to revoke" });
          const out = await ftdpPost(config, "/v1/compliance/revocations", {
            deploymentId: config.deploymentId,
            subjectHash,
            jurisdiction: body.phone && !body.email ? "TCPA" : "GDPR",
            reason: "shopify_app_proxy_opt_out",
          });
          if (!out.ok) return sendJson(res, out.status || 502, out.data);
          return sendJson(res, 200, { ok: true, revoked: true, revocationProofHash: out.data?.revocationProofHash });
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const port = Number(process.env.PORT || "8787");
  const srv = createShopifyComplianceServer({
    shopifyApiSecret: process.env.SHOPIFY_API_SECRET || "",
    endpoint: process.env.FTDP_ENDPOINT || "https://ftdp-node-production.up.railway.app",
    deploymentId: process.env.FTDP_DEPLOYMENT_ID || "",
    writeToken: process.env.FTDP_WRITE_TOKEN || "",
    agentKey: process.env.FTDP_AGENT_KEY || "",
    policyVersion: process.env.FTDP_POLICY_VERSION || "2026-04",
    defaultListSlug: process.env.FTDP_DEFAULT_LIST_SLUG || "shopify-buyers",
  });
  srv.listen(port, () => console.log(`FTDP Shopify Compliance server listening on :${port}`));
}
