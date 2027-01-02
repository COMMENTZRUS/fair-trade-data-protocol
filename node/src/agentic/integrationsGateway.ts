/**
 * Hosted Multi-Tenant One-Click Integrations Gateway for FTDP Compliance.
 *
 * Eliminates self-hosting for Shopify, WordPress, HubSpot, Klaviyo, Mailchimp,
 * SendGrid, Twilio, and Zapier merchants while keeping all secrets encrypted
 * at rest via AES-256-GCM (`PiiEnvelopeCrypto`) and failing closed whenever
 * provider credentials or HMAC secrets are unconfigured.
 */
import crypto from "crypto";
import { FtdpStore } from "../store";
import { EncryptedPiiEnvelope, PiiEnvelopeCrypto } from "../piiCrypto";
import { DefraClient } from "../defraClient";
import { ensureAgenticState } from "./agenticStore";
import {
  checkSendGateAsync,
  exportSmartContactListAsync,
  recordComplianceOptIn,
  recordComplianceRevocationAsync,
} from "./complianceProofs";
import { assertSafeExternalUrl, SafeFetchOptions } from "./ssrfGuard";

export type ManagedProviderId = "hubspot" | "klaviyo" | "mailchimp" | "sendgrid" | "twilio";

export interface StoredIntegrationConnection {
  provider: ManagedProviderId;
  deploymentId: string;
  connected: boolean;
  label?: string;
  /** Optional non-secret provider metadata (e.g. mailchimp listId/dc, twilio fromNumber, sendgrid fromEmail) */
  meta?: Record<string, string>;
  /** AES-256-GCM encrypted credentials envelope bound to `integration:<provider>` */
  secretEnvelope: EncryptedPiiEnvelope;
  updatedAtSec: number;
  lastSyncAtSec?: number;
  lastSyncStatus?: "ok" | "error";
  lastSyncMessage?: string;
  lastSyncedCount?: number;
}

export interface StoredWpPairCode {
  codeHash: string;
  deploymentId: string;
  siteUrl: string;
  createdAtSec: number;
  expiresAtSec: number;
  used: boolean;
}

const INTEGRATION_AAD_PREFIX = "ftdp-integration:";
const MANAGED_PROVIDERS = new Set<ManagedProviderId>(["hubspot", "klaviyo", "mailchimp", "sendgrid", "twilio"]);
const MYSHOPIFY_DOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/i;
const MAILCHIMP_DC_RE = /^[a-z]{2}\d{1,3}$/i;
const SIMPLE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SIMPLE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;
const MAX_PAIR_CODES = 500;

function normalizeE164(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!digits) return "";
  if (!hasPlus && digits.length === 10) digits = `1${digits}`;
  const e164 = `+${digits}`;
  return E164_RE.test(e164) ? e164 : "";
}

function hashEmailForDeployment(deploymentId: string, email: string): string {
  return (
    "0x" +
    crypto
      .createHash("sha256")
      .update(`${deploymentId}:contact:${String(email).trim().toLowerCase()}`)
      .digest("hex")
  );
}

function hashPhoneForDeployment(deploymentId: string, phone: unknown): string {
  const e164 = normalizeE164(phone);
  if (!e164) return "";
  return (
    "0x" +
    crypto
      .createHash("sha256")
      .update(`${deploymentId}:phone:${e164}`)
      .digest("hex")
  );
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
  const raw = headers[name.toLowerCase()] ?? headers[name];
  if (typeof raw === "string") return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0].trim();
  return "";
}

function timingSafeStringEqual(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, "utf8");
  const b = Buffer.from(bStr, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyShopifyWebhookHmacHeader(rawBody: string, hmacHeader: string, secret: string): boolean {
  if (!secret || !hmacHeader) return false;
  const expectedB64 = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  return timingSafeStringEqual(hmacHeader.trim(), expectedB64);
}

export function verifyShopifyProxyQueryHmac(
  search: string,
  secret: string,
  opts?: { nowSec?: number; maxSkewSec?: number }
): boolean {
  if (!secret || !search) return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const sig = (params.get("signature") || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sig)) return false;

  const tsRaw = params.get("timestamp");
  if (tsRaw !== null) {
    const ts = Number.parseInt(tsRaw, 10);
    const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000);
    const maxSkew = opts?.maxSkewSec ?? 300;
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > maxSkew) return false;
  }

  const grouped = new Map<string, string[]>();
  for (const [k, v] of params.entries()) {
    if (k === "signature") continue;
    const arr = grouped.get(k) || [];
    arr.push(v);
    grouped.set(k, arr);
  }
  const canonical = Array.from(grouped.keys())
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${(grouped.get(k) || []).join(",")}`)
    .join("");
  const expectedHex = crypto.createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  return timingSafeStringEqual(sig, expectedHex);
}

export function isShopifyGatewayConfigured(env: NodeJS.ProcessEnv = process.env): {
  webhookConfigured: boolean;
  oauthConfigured: boolean;
} {
  const apiSecret = String(env.SHOPIFY_API_SECRET || "").trim();
  const clientId = String(env.SHOPIFY_CLIENT_ID || "").trim();
  return {
    webhookConfigured: Boolean(apiSecret),
    oauthConfigured: Boolean(apiSecret && clientId),
  };
}

export function buildIntegrationsCatalog(apiBaseUrl: string, env: NodeJS.ProcessEnv = process.env) {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  const shopify = isShopifyGatewayConfigured(env);
  return {
    schema: "ftdp-integrations-catalog.v1",
    updatedAt: new Date().toISOString(),
    integrations: [
      {
        id: "wordpress",
        name: "WordPress + WooCommerce",
        installMode: "zip_1click_upload_plus_pair",
        version: "2.1.0",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-wordpress-plugin.zip",
        pairEndpoint: `${cleanApi}/v1/integrations/wordpress/pair-code`,
        exchangeEndpoint: `${cleanApi}/v1/integrations/wordpress/exchange`,
        storeListingStatus: "zip_live_wp_org_pending",
        features: [
          "WooCommerce Email + TCPA SMS checkout proof hashes",
          "Dedicated WP Admin TCPA Send-Gate tab",
          "Formula-safe local Audit Evidence CSV export",
          "CF7, WPForms, Gutenberg block, WP Eraser & cron suppression",
        ],
      },
      {
        id: "shopify",
        name: "Shopify",
        installMode: "hosted_oauth_gateway",
        version: "2.1.0",
        configured: shopify.oauthConfigured,
        webhookReady: shopify.webhookConfigured,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-shopify-app.zip",
        installEndpoint: `${cleanApi}/v1/integrations/shopify/install`,
        webhookEndpointTemplate: `${cleanApi}/v1/integrations/shopify/webhooks/{deploymentId}`,
        proxyEndpointTemplate: `${cleanApi}/v1/integrations/shopify/proxy/{deploymentId}`,
        requiredEnvVars: ["SHOPIFY_CLIENT_ID", "SHOPIFY_API_SECRET"],
        storeListingStatus: shopify.oauthConfigured ? "gateway_live_app_store_pending" : "env_pending_app_store_pending",
        features: [
          "Zero self-hosting required via multi-tenant FTDP webhook & App Proxy gateway",
          "HMAC-verified customers/create, customers/update, orders/paid, customers/redact",
          "Theme App Extension + privacy-gated Web Pixel + TCPA pre-send CLI",
        ],
      },
      {
        id: "hubspot",
        name: "HubSpot",
        installMode: "hosted_managed_sync",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-hubspot-connector.zip",
        connectEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/connections`,
        syncEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/sync/hubspot`,
        storeListingStatus: "gateway_live_marketplace_pending",
      },
      {
        id: "klaviyo",
        name: "Klaviyo",
        installMode: "hosted_managed_sync",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-klaviyo-connector.zip",
        connectEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/connections`,
        syncEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/sync/klaviyo`,
        storeListingStatus: "gateway_live_marketplace_pending",
      },
      {
        id: "mailchimp",
        name: "Mailchimp",
        installMode: "hosted_managed_sync",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-mailchimp-connector.zip",
        connectEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/connections`,
        syncEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/sync/mailchimp`,
        storeListingStatus: "gateway_live_marketplace_pending",
      },
      {
        id: "sendgrid",
        name: "SendGrid",
        installMode: "hosted_send_gate",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-sendgrid-connector.zip",
        connectEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/connections`,
        sendGateEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/send-gate/sendgrid`,
        storeListingStatus: "gateway_live_marketplace_pending",
      },
      {
        id: "twilio",
        name: "Twilio",
        installMode: "hosted_tcpa_send_gate",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-twilio-connector.zip",
        connectEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/connections`,
        sendGateEndpointTemplate: `${cleanApi}/v1/integrations/deployments/{deploymentId}/send-gate/twilio`,
        storeListingStatus: "gateway_live_marketplace_pending",
      },
      {
        id: "zapier",
        name: "Zapier",
        installMode: "importable_manifest",
        configured: true,
        downloadUrl: "https://fairtradedata.org/downloads/ftdp-zapier-blueprint.zip",
        manifestUrl: `${cleanApi}/v1/integrations/zapier/manifest.json`,
        storeListingStatus: "manifest_live_directory_pending",
      },
    ],
  };
}

export function buildZapierManifest(apiBaseUrl: string) {
  const cleanApi = apiBaseUrl.replace(/\/+$/, "");
  return {
    schema: "ftdp-zapier-app-manifest.v1",
    version: "2.1.0",
    platformVersion: "15.10.0",
    name: "Fair Trade Data Protocol (FTDP)",
    authentication: {
      type: "custom",
      fields: [
        { key: "deploymentId", label: "FTDP Deployment ID", required: true, type: "string" },
        { key: "apiKey", label: "Write Token or Scoped Agent Key", required: true, type: "password" },
      ],
      test: {
        url: `${cleanApi}/v1/compliance/deployments/{{bundle.authData.deploymentId}}/overview`,
        headers: { Authorization: "Bearer {{bundle.authData.apiKey}}" },
      },
    },
    triggers: {
      smart_contacts: {
        key: "smart_contacts",
        display: { label: "New Verified Opt-In Contact", description: "Polls active proof-backed contacts (auto-excludes revocations)." },
        operation: {
          perform: {
            url: `${cleanApi}/v1/compliance/deployments/{{bundle.authData.deploymentId}}/smart-contacts`,
            params: { format: "zapier" },
            headers: { Authorization: "Bearer {{bundle.authData.apiKey}}" },
          },
        },
      },
    },
    creates: {
      tcpa_send_gate: {
        key: "tcpa_send_gate",
        display: { label: "Check TCPA & Consent Send-Gate", description: "Fail-closed check for opt-in proof, revocations & 8 AM–9 PM quiet hours before SMS/email." },
        operation: {
          inputFields: [
            { key: "subjectHash", label: "SHA-256 Subject Hash (0x...)", required: true, type: "string" },
            { key: "purpose", label: "Purpose", choices: ["marketing_sms", "voice_call", "marketing_email"], default: "marketing_sms" },
            { key: "mode", label: "Mode", choices: ["whitelist", "blacklist"], default: "whitelist" },
            { key: "quietHoursTimezone", label: "Recipient IANA Timezone", type: "string" },
          ],
          perform: {
            url: `${cleanApi}/v1/compliance/check`,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-ftdp-write-token": "{{bundle.authData.apiKey}}",
            },
            body: {
              deploymentId: "{{bundle.authData.deploymentId}}",
              mode: "{{bundle.inputData.mode}}",
              purpose: "{{bundle.inputData.purpose}}",
              subjectHashes: ["{{bundle.inputData.subjectHash}}"],
              quietHoursTimezone: "{{bundle.inputData.quietHoursTimezone}}",
            },
          },
        },
      },
    },
  };
}

export function buildShopifyInstallRedirect(params: {
  store: FtdpStore;
  shop: string;
  deploymentId: string;
  apiBaseUrl: string;
  signingSecret: string;
  env?: NodeJS.ProcessEnv;
}):
  | { ok: true; status: 200; shop: string; deploymentId: string; installUrl: string; webhookUrl: string; proxyUrl: string }
  | { ok: false; status: number; error: string; requiredEnvVars?: string[] } {
  const env = params.env || process.env;
  const clientId = String(env.SHOPIFY_CLIENT_ID || "").trim();
  const apiSecret = String(env.SHOPIFY_API_SECRET || "").trim();
  if (!clientId || !apiSecret) {
    return {
      ok: false,
      status: 503,
      error: "Hosted Shopify OAuth is not configured yet (set SHOPIFY_CLIENT_ID and SHOPIFY_API_SECRET on ftdp-node).",
      requiredEnvVars: ["SHOPIFY_CLIENT_ID", "SHOPIFY_API_SECRET"],
    };
  }
  const shop = params.shop.trim().toLowerCase().replace(/\.+$/, "");
  if (!MYSHOPIFY_DOMAIN_RE.test(shop)) {
    return { ok: false, status: 400, error: "Invalid shop parameter (expected <store>.myshopify.com)." };
  }
  const depId = params.deploymentId.trim();
  if (!depId || !Object.hasOwn(params.store.state.deployments, depId)) {
    return { ok: false, status: 404, error: "Deployment not found." };
  }
  const cleanApi = params.apiBaseUrl.replace(/\/+$/, "");
  const redirectUri = `${cleanApi}/v1/integrations/shopify/webhooks/${encodeURIComponent(depId)}`;
  const stateNonce = crypto.randomBytes(12).toString("hex");
  const stateSig = crypto
    .createHmac("sha256", params.signingSecret || apiSecret)
    .update(`shopify-oauth:${shop}:${depId}:${stateNonce}`)
    .digest("hex")
    .slice(0, 24);
  const state = `${stateNonce}.${stateSig}`;
  const scopes = "read_customers,read_orders,read_products,read_inventory,write_pixels";
  const installUrl = `https://${shop}/admin/oauth/authorize?client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent(scopes)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
  return {
    ok: true,
    status: 200,
    shop,
    deploymentId: depId,
    installUrl,
    webhookUrl: `${cleanApi}/v1/integrations/shopify/webhooks/${encodeURIComponent(depId)}`,
    proxyUrl: `${cleanApi}/v1/integrations/shopify/proxy/${encodeURIComponent(depId)}`,
  };
}

export async function handleHostedShopifyWebhook(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  defraClient?: DefraClient;
  deploymentId: string;
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  nowSec: number;
  apiBaseUrl: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const env = params.env || process.env;
  const secret = String(env.SHOPIFY_API_SECRET || "").trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      body: { error: "Hosted Shopify webhook gateway is not configured (set SHOPIFY_API_SECRET on ftdp-node)." },
    };
  }
  if (!Object.hasOwn(params.store.state.deployments, params.deploymentId)) {
    return { ok: false, status: 404, body: { error: "Deployment not found." } };
  }
  const hmac = headerValue(params.headers, "x-shopify-hmac-sha256");
  if (!verifyShopifyWebhookHmacHeader(params.rawBody, hmac, secret)) {
    return { ok: false, status: 401, body: { error: "Invalid Shopify webhook HMAC." } };
  }
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(params.rawBody || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, body: { error: "Invalid JSON payload." } };
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, body: { error: "Invalid JSON payload." } };
  }

  const topic = headerValue(params.headers, "x-shopify-topic");
  const actions: Array<Record<string, unknown>> = [];

  const syncCustomer = async (customer: Record<string, unknown>) => {
    const email = typeof customer.email === "string" ? customer.email.trim().toLowerCase() : "";
    const phone = normalizeE164(customer.phone);
    const emailConsent = (customer.email_marketing_consent as { state?: string } | undefined)?.state;
    const smsConsent = (customer.sms_marketing_consent as { state?: string } | undefined)?.state;

    if (email && emailConsent === "subscribed") {
      const subjectHash = hashEmailForDeployment(params.deploymentId, email);
      const res = await recordComplianceOptIn({
        store: params.store,
        piiCrypto: params.piiCrypto,
        defraClient: params.defraClient,
        headers: params.headers,
        nowSec: params.nowSec,
        apiBaseUrl: params.apiBaseUrl,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash,
          purposes: ["marketing_email"],
          channel: "email",
          jurisdiction: "AUTO",
          policyVersion: "2026-04",
          listSlug: "shopify-buyers",
          optInMethod: "shopify_hosted_webhook",
          snippetVersion: "2.1.0",
          contactPayload: { email },
        },
      });
      actions.push({ channel: "email", action: "opt_in", ok: res.ok, subjectHash });
    } else if (email && (emailConsent === "unsubscribed" || emailConsent === "redacted")) {
      const subjectHash = hashEmailForDeployment(params.deploymentId, email);
      const res = await recordComplianceRevocationAsync({
        store: params.store,
        headers: params.headers,
        nowSec: params.nowSec,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash,
          reason: `shopify_${emailConsent}`,
        },
      });
      actions.push({ channel: "email", action: "revoke", ok: res.ok, subjectHash });
    }

    if (phone && smsConsent === "subscribed") {
      const subjectHash = hashPhoneForDeployment(params.deploymentId, phone);
      const res = await recordComplianceOptIn({
        store: params.store,
        piiCrypto: params.piiCrypto,
        defraClient: params.defraClient,
        headers: params.headers,
        nowSec: params.nowSec,
        apiBaseUrl: params.apiBaseUrl,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash,
          purposes: ["marketing_sms"],
          channel: "sms",
          jurisdiction: "TCPA",
          policyVersion: "2026-04",
          listSlug: "shopify-buyers-sms",
          optInMethod: "shopify_hosted_webhook",
          snippetVersion: "2.1.0",
          contactPayload: { phone },
        },
      });
      actions.push({ channel: "sms", action: "opt_in", ok: res.ok, subjectHash });
    } else if (phone && (smsConsent === "unsubscribed" || smsConsent === "redacted")) {
      const subjectHash = hashPhoneForDeployment(params.deploymentId, phone);
      const res = await recordComplianceRevocationAsync({
        store: params.store,
        headers: params.headers,
        nowSec: params.nowSec,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash,
          reason: `shopify_sms_${smsConsent}`,
        },
      });
      actions.push({ channel: "sms", action: "revoke", ok: res.ok, subjectHash });
    }
  };

  if (topic === "customers/create" || topic === "customers/update") {
    await syncCustomer(payload);
  } else if (topic === "orders/paid" && payload.customer && typeof payload.customer === "object") {
    await syncCustomer(payload.customer as Record<string, unknown>);
  } else if (topic === "customers/redact") {
    const cust = (payload.customer && typeof payload.customer === "object"
      ? payload.customer
      : payload) as Record<string, unknown>;
    if (typeof cust.email === "string" && cust.email.trim()) {
      const subjectHash = hashEmailForDeployment(params.deploymentId, cust.email);
      const res = await recordComplianceRevocationAsync({
        store: params.store,
        headers: params.headers,
        nowSec: params.nowSec,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash,
          reason: "shopify_customers_redact",
        },
      });
      actions.push({ channel: "email", action: "redact", ok: res.ok, subjectHash });
    }
    const phoneHash = hashPhoneForDeployment(params.deploymentId, cust.phone);
    if (phoneHash) {
      const res = await recordComplianceRevocationAsync({
        store: params.store,
        headers: params.headers,
        nowSec: params.nowSec,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash: phoneHash,
          reason: "shopify_customers_redact",
        },
      });
      actions.push({ channel: "sms", action: "redact", ok: res.ok, subjectHash: phoneHash });
    }
  } else if (topic === "customers/data_request") {
    const cust = (payload.customer && typeof payload.customer === "object"
      ? payload.customer
      : payload) as Record<string, unknown>;
    const subjectHashes: string[] = [];
    if (typeof cust.email === "string" && cust.email.trim()) {
      subjectHashes.push(hashEmailForDeployment(params.deploymentId, cust.email));
    }
    const phoneHash = hashPhoneForDeployment(params.deploymentId, cust.phone);
    if (phoneHash) subjectHashes.push(phoneHash);
    return {
      ok: true,
      status: 200,
      body: { ok: true, topic, storageModel: "zero_pii_gateway", subjectHashes },
    };
  }

  return {
    ok: true,
    status: 200,
    body: { ok: true, topic, deploymentId: params.deploymentId, actions },
  };
}

export async function handleHostedShopifyProxyOptIn(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  defraClient?: DefraClient;
  deploymentId: string;
  search: string;
  rawBody: unknown;
  headers: Record<string, string | string[] | undefined>;
  nowSec: number;
  apiBaseUrl: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const env = params.env || process.env;
  const secret = String(env.SHOPIFY_API_SECRET || "").trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      body: { error: "Hosted Shopify App Proxy is not configured (set SHOPIFY_API_SECRET on ftdp-node)." },
    };
  }
  if (!Object.hasOwn(params.store.state.deployments, params.deploymentId)) {
    return { ok: false, status: 404, body: { error: "Deployment not found." } };
  }
  if (!verifyShopifyProxyQueryHmac(params.search, secret, { nowSec: params.nowSec })) {
    return { ok: false, status: 401, body: { error: "Invalid Shopify App Proxy signature." } };
  }
  const obj =
    params.rawBody && typeof params.rawBody === "object" && !Array.isArray(params.rawBody)
      ? (params.rawBody as Record<string, unknown>)
      : {};
  let primaryProof = "";
  let primaryJur = "";
  if (obj.emailConsent === true && typeof obj.email === "string" && SIMPLE_EMAIL_RE.test(obj.email.trim())) {
    const email = obj.email.trim().toLowerCase();
    const res = await recordComplianceOptIn({
      store: params.store,
      piiCrypto: params.piiCrypto,
      defraClient: params.defraClient,
      headers: params.headers,
      nowSec: params.nowSec,
      apiBaseUrl: params.apiBaseUrl,
      rawBody: {
        deploymentId: params.deploymentId,
        subjectHash: hashEmailForDeployment(params.deploymentId, email),
        purposes: ["marketing_email"],
        channel: "email",
        jurisdiction: typeof obj.jurisdiction === "string" ? obj.jurisdiction : "AUTO",
        listSlug: typeof obj.listSlug === "string" ? obj.listSlug : "shopify-buyers",
        policyVersion: typeof obj.policyVersion === "string" ? obj.policyVersion : "2026-04",
        optInMethod: "checkbox_form",
        snippetVersion: "2.1.0",
        contactPayload: { email },
      },
    });
    if (!res.ok) return { ok: false, status: res.status, body: { error: res.error } };
    primaryProof = res.consent.consentProofHash;
    primaryJur = res.consent.jurisdiction;
  }
  if (obj.smsConsent === true && typeof obj.phone === "string") {
    const e164 = normalizeE164(obj.phone);
    if (e164) {
      const res = await recordComplianceOptIn({
        store: params.store,
        piiCrypto: params.piiCrypto,
        defraClient: params.defraClient,
        headers: params.headers,
        nowSec: params.nowSec,
        apiBaseUrl: params.apiBaseUrl,
        rawBody: {
          deploymentId: params.deploymentId,
          subjectHash: hashPhoneForDeployment(params.deploymentId, e164),
          purposes: ["marketing_sms"],
          channel: "sms",
          jurisdiction: "TCPA",
          quietHoursTimezone: typeof obj.quietHoursTimezone === "string" ? obj.quietHoursTimezone : undefined,
          listSlug: typeof obj.listSlug === "string" ? `${obj.listSlug}-sms` : "shopify-buyers-sms",
          policyVersion: typeof obj.policyVersion === "string" ? obj.policyVersion : "2026-04",
          optInMethod: "checkbox_form",
          snippetVersion: "2.1.0",
          contactPayload: { phone: e164 },
        },
      });
      if (!res.ok) return { ok: false, status: res.status, body: { error: res.error } };
      if (!primaryProof) {
        primaryProof = res.consent.consentProofHash;
        primaryJur = res.consent.jurisdiction;
      }
    }
  }
  if (!primaryProof) {
    return { ok: false, status: 400, body: { error: "Provide an explicitly consented email or E.164 phone number." } };
  }
  return { ok: true, status: 201, body: { ok: true, consentProofHash: primaryProof, jurisdiction: primaryJur } };
}

function getConnMap(store: FtdpStore): Record<string, StoredIntegrationConnection> {
  const ag = ensureAgenticState(store);
  if (!ag.integrationConnections) ag.integrationConnections = {};
  return ag.integrationConnections;
}

function connKey(deploymentId: string, provider: ManagedProviderId): string {
  return `${deploymentId}::${provider}`;
}

export function sanitizeConnectionForResponse(conn: StoredIntegrationConnection) {
  return {
    provider: conn.provider,
    deploymentId: conn.deploymentId,
    connected: conn.connected,
    ...(conn.label ? { label: conn.label } : {}),
    ...(conn.meta ? { meta: conn.meta } : {}),
    updatedAtSec: conn.updatedAtSec,
    ...(conn.lastSyncAtSec ? { lastSyncAtSec: conn.lastSyncAtSec } : {}),
    ...(conn.lastSyncStatus ? { lastSyncStatus: conn.lastSyncStatus } : {}),
    ...(conn.lastSyncMessage ? { lastSyncMessage: conn.lastSyncMessage } : {}),
    ...(typeof conn.lastSyncedCount === "number" ? { lastSyncedCount: conn.lastSyncedCount } : {}),
  };
}

export function listDeploymentConnections(store: FtdpStore, deploymentId: string) {
  const map = getConnMap(store);
  return Object.values(map)
    .filter((c) => c.deploymentId === deploymentId)
    .map(sanitizeConnectionForResponse);
}

export function upsertDeploymentConnection(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  rawBody: Record<string, unknown>;
  nowSec: number;
}):
  | { ok: true; status: 200; connection: ReturnType<typeof sanitizeConnectionForResponse> }
  | { ok: false; status: number; error: string } {
  const provider = String(params.rawBody.provider || "").trim().toLowerCase() as ManagedProviderId;
  if (!MANAGED_PROVIDERS.has(provider)) {
    return { ok: false, status: 400, error: "Unsupported provider. Expected hubspot, klaviyo, mailchimp, sendgrid, or twilio." };
  }
  const creds =
    params.rawBody.credentials && typeof params.rawBody.credentials === "object" && !Array.isArray(params.rawBody.credentials)
      ? (params.rawBody.credentials as Record<string, unknown>)
      : {};
  const secretFields: Record<string, string> = {};
  const meta: Record<string, string> = {};

  if (provider === "hubspot" || provider === "klaviyo" || provider === "sendgrid") {
    const apiKey = String(creds.apiKey || "").trim();
    if (apiKey.length < 10 || apiKey.length > 512) {
      return { ok: false, status: 400, error: `${provider} credentials.apiKey must be 10–512 characters.` };
    }
    secretFields.apiKey = apiKey;
    if (provider === "sendgrid") {
      const fromEmail = String(params.rawBody.fromEmail || creds.fromEmail || "").trim().toLowerCase();
      if (fromEmail && !SIMPLE_EMAIL_RE.test(fromEmail)) {
        return { ok: false, status: 400, error: "Invalid SendGrid fromEmail." };
      }
      if (fromEmail) meta.fromEmail = fromEmail;
    }
  } else if (provider === "mailchimp") {
    const apiKey = String(creds.apiKey || "").trim();
    const listId = String(params.rawBody.listId || creds.listId || "").trim();
    const parts = apiKey.split("-");
    const dc = parts.length === 2 ? parts[1] : "";
    if (!apiKey || !MAILCHIMP_DC_RE.test(dc)) {
      return { ok: false, status: 400, error: "Mailchimp apiKey must end with a valid datacenter suffix (e.g. -us21)." };
    }
    if (!SIMPLE_ID_RE.test(listId)) {
      return { ok: false, status: 400, error: "Mailchimp listId is required (alphanumeric slug)." };
    }
    secretFields.apiKey = apiKey;
    meta.listId = listId;
    meta.dc = dc.toLowerCase();
  } else if (provider === "twilio") {
    const accountSid = String(creds.accountSid || "").trim();
    const authToken = String(creds.authToken || "").trim();
    const fromNumber = normalizeE164(params.rawBody.fromNumber || creds.fromNumber);
    if (!/^AC[a-f0-9]{32}$/i.test(accountSid) || authToken.length < 16) {
      return { ok: false, status: 400, error: "Twilio requires valid accountSid (AC...) and authToken." };
    }
    if (!fromNumber) {
      return { ok: false, status: 400, error: "Twilio fromNumber must be a valid E.164 phone number." };
    }
    secretFields.accountSid = accountSid;
    secretFields.authToken = authToken;
    meta.fromNumber = fromNumber;
  }

  const secretEnvelope = params.piiCrypto.encrypt(
    params.deploymentId,
    secretFields,
    `${INTEGRATION_AAD_PREFIX}${provider}`
  );
  const label = typeof params.rawBody.label === "string" ? params.rawBody.label.trim().slice(0, 64) : undefined;
  const conn: StoredIntegrationConnection = {
    provider,
    deploymentId: params.deploymentId,
    connected: true,
    ...(label ? { label } : {}),
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
    secretEnvelope,
    updatedAtSec: params.nowSec,
  };
  const map = getConnMap(params.store);
  map[connKey(params.deploymentId, provider)] = conn;
  params.store.persist();
  return { ok: true, status: 200, connection: sanitizeConnectionForResponse(conn) };
}

export function deleteDeploymentConnection(store: FtdpStore, deploymentId: string, provider: string): boolean {
  if (!MANAGED_PROVIDERS.has(provider as ManagedProviderId)) return false;
  const map = getConnMap(store);
  const key = connKey(deploymentId, provider as ManagedProviderId);
  if (!Object.hasOwn(map, key)) return false;
  delete map[key];
  store.persist();
  return true;
}

export async function runManagedProviderSync(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  provider: string;
  apiBaseUrl: string;
  nowSec: number;
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const provider = params.provider.trim().toLowerCase() as ManagedProviderId;
  if (provider !== "hubspot" && provider !== "klaviyo" && provider !== "mailchimp") {
    return { ok: false, status: 400, body: { error: "Sync supports hubspot, klaviyo, or mailchimp." } };
  }
  const map = getConnMap(params.store);
  const conn = map[connKey(params.deploymentId, provider)];
  if (!conn || !conn.connected) {
    return { ok: false, status: 404, body: { error: `${provider} is not connected for this deployment.` } };
  }
  const creds = params.piiCrypto.decrypt(
    params.deploymentId,
    conn.secretEnvelope.piiCiphertext,
    conn.secretEnvelope.kmsKeyVersion,
    `${INTEGRATION_AAD_PREFIX}${provider}`
  );
  const apiKey = String(creds.apiKey || "");
  const exported = await exportSmartContactListAsync({
    store: params.store,
    piiCrypto: params.piiCrypto,
    deploymentId: params.deploymentId,
    format: provider,
    apiBaseUrl: params.apiBaseUrl,
  });
  const fetchFn = params.fetchOpts?.fetchImpl || globalThis.fetch;
  let targetUrl = "";
  let headers: Record<string, string> = { "Content-Type": "application/json" };
  let payload: unknown = {};
  let count = 0;

  if (provider === "hubspot") {
    const rawInputs = (exported as { inputs?: Array<{ properties?: Record<string, string> }> }).inputs || [];
    const inputs = rawInputs
      .filter((it) => Boolean(it.properties?.email))
      .slice(0, 100)
      .map((it) => ({
        id: it.properties!.email,
        idProperty: "email",
        properties: it.properties,
      }));
    count = inputs.length;
    targetUrl = "https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert";
    headers.Authorization = `Bearer ${apiKey}`;
    payload = { inputs };
  } else if (provider === "klaviyo") {
    const profiles = ((exported as { data?: unknown[] }).data || []).slice(0, 500);
    count = profiles.length;
    targetUrl = "https://a.klaviyo.com/api/profile-bulk-import-jobs/";
    headers.Authorization = `Klaviyo-API-Key ${apiKey}`;
    headers.revision = "2024-10-15";
    payload = {
      data: {
        type: "profile-bulk-import-job",
        attributes: {
          profiles: { data: profiles },
        },
      },
    };
  } else {
    const dc = conn.meta?.dc || "";
    const listId = conn.meta?.listId || "";
    if (!MAILCHIMP_DC_RE.test(dc) || !SIMPLE_ID_RE.test(listId)) {
      return { ok: false, status: 400, body: { error: "Invalid stored Mailchimp datacenter or listId." } };
    }
    const members = (exported as { members?: unknown[] }).members || [];
    count = members.length;
    targetUrl = `https://${dc.toLowerCase()}.api.mailchimp.com/3.0/lists/${encodeURIComponent(listId)}`;
    headers.Authorization = `Basic ${Buffer.from(`ftdp:${apiKey}`).toString("base64")}`;
    payload = { members: members.slice(0, 500), update_existing: true };
  }

  if (count === 0) {
    conn.lastSyncAtSec = params.nowSec;
    conn.lastSyncStatus = "ok";
    conn.lastSyncMessage = "0 active opted-in contacts to sync.";
    conn.lastSyncedCount = 0;
    params.store.persist();
    return { ok: true, status: 200, body: { ok: true, provider, syncedCount: 0, message: conn.lastSyncMessage } };
  }

  const safeUrl = await assertSafeExternalUrl(targetUrl, params.fetchOpts?.lookupAll);
  const res = await fetchFn(safeUrl.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    redirect: "error",
  });
  conn.lastSyncAtSec = params.nowSec;
  conn.lastSyncStatus = res.ok ? "ok" : "error";
  conn.lastSyncedCount = res.ok ? count : 0;
  conn.lastSyncMessage = res.ok ? `Synced ${count} proof-backed contacts.` : `Provider returned HTTP ${res.status}.`;
  params.store.persist();
  return {
    ok: res.ok,
    status: res.ok ? 200 : 502,
    body: { ok: res.ok, provider, syncedCount: res.ok ? count : 0, providerStatus: res.status },
  };
}

export async function runHostedSendGateDispatch(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  provider: string;
  rawBody: Record<string, unknown>;
  apiBaseUrl: string;
  nowSec: number;
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const provider = params.provider.trim().toLowerCase() as ManagedProviderId;
  if (provider !== "twilio" && provider !== "sendgrid") {
    return { ok: false, status: 400, body: { error: "Send-gate dispatch supports twilio or sendgrid." } };
  }
  const map = getConnMap(params.store);
  const conn = map[connKey(params.deploymentId, provider)];
  if (!conn || !conn.connected) {
    return { ok: false, status: 404, body: { error: `${provider} is not connected for this deployment.` } };
  }

  const to = String(params.rawBody.to || "").trim();
  const purpose = provider === "twilio" ? "marketing_sms" : "marketing_email";
  const subjectHash =
    provider === "twilio" ? hashPhoneForDeployment(params.deploymentId, to) : SIMPLE_EMAIL_RE.test(to) ? hashEmailForDeployment(params.deploymentId, to) : "";
  if (!subjectHash) {
    return {
      ok: false,
      status: 400,
      body: { error: provider === "twilio" ? "to must be a valid E.164 phone number." : "to must be a valid email address." },
    };
  }

  const gate = await checkSendGateAsync({
    store: params.store,
    nowSec: params.nowSec,
    apiBaseUrl: params.apiBaseUrl,
    rawBody: {
      deploymentId: params.deploymentId,
      mode: params.rawBody.mode === "blacklist" ? "blacklist" : "whitelist",
      purpose,
      subjectHashes: [subjectHash],
      ...(typeof params.rawBody.quietHoursTimezone === "string"
        ? { quietHoursTimezone: params.rawBody.quietHoursTimezone.trim() }
        : {}),
    },
  });
  if (!gate.ok) return { ok: false, status: gate.status, body: { error: gate.error } };
  const decision = gate.results[0];
  if (!decision || decision.decision !== "allow") {
    return {
      ok: false,
      status: 403,
      body: {
        ok: false,
        blocked: true,
        provider,
        reason: decision?.reason || "blocked",
        subjectHash,
      },
    };
  }

  const creds = params.piiCrypto.decrypt(
    params.deploymentId,
    conn.secretEnvelope.piiCiphertext,
    conn.secretEnvelope.kmsKeyVersion,
    `${INTEGRATION_AAD_PREFIX}${provider}`
  );
  const fetchFn = params.fetchOpts?.fetchImpl || globalThis.fetch;

  if (provider === "twilio") {
    const bodyText = String(params.rawBody.body || "").trim().slice(0, 1600);
    if (!bodyText) return { ok: false, status: 400, body: { error: "SMS body is required." } };
    const sid = String(creds.accountSid || "");
    const token = String(creds.authToken || "");
    const from = conn.meta?.fromNumber || "";
    const safeUrl = await assertSafeExternalUrl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, params.fetchOpts?.lookupAll);
    const form = new URLSearchParams({ To: normalizeE164(to), From: from, Body: bodyText });
    const res = await fetchFn(safeUrl.toString(), {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      redirect: "error",
    });
    return {
      ok: res.ok,
      status: res.ok ? 200 : 502,
      body: {
        ok: res.ok,
        provider: "twilio",
        dispatched: res.ok,
        providerStatus: res.status,
        consentProofHash: decision.consentProofHash,
      },
    };
  } else {
    const subject = String(params.rawBody.subject || "").trim().slice(0, 200);
    const bodyText = String(params.rawBody.body || "").trim().slice(0, 20_000);
    const fromEmail = conn.meta?.fromEmail || String(params.rawBody.fromEmail || "").trim().toLowerCase();
    if (!subject || !bodyText || !SIMPLE_EMAIL_RE.test(fromEmail)) {
      return { ok: false, status: 400, body: { error: "SendGrid requires subject, body, and valid fromEmail." } };
    }
    const safeUrl = await assertSafeExternalUrl("https://api.sendgrid.com/v3/mail/send", params.fetchOpts?.lookupAll);
    const res = await fetchFn(safeUrl.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${String(creds.apiKey || "")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to.toLowerCase() }] }],
        from: { email: fromEmail },
        subject,
        content: [{ type: "text/plain", value: bodyText }],
        headers: {
          "X-FTDP-Consent-Proof": decision.consentProofHash || "",
          "X-FTDP-Verify-Url": decision.verifyUrl || "",
        },
      }),
      redirect: "error",
    });
    return {
      ok: res.ok,
      status: res.ok ? 200 : 502,
      body: {
        ok: res.ok,
        provider: "sendgrid",
        dispatched: res.ok,
        providerStatus: res.status,
        consentProofHash: decision.consentProofHash,
      },
    };
  }
}

export function createWordPressPairCode(params: {
  store: FtdpStore;
  deploymentId: string;
  siteUrl: string;
  nowSec: number;
}): { ok: true; status: 201; pairCode: string; expiresAtSec: number } | { ok: false; status: number; error: string } {
  const siteUrl = String(params.siteUrl || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(siteUrl)) {
    return { ok: false, status: 400, error: "siteUrl must be a valid public https:// WordPress URL." };
  }
  const ag = ensureAgenticState(params.store);
  if (!ag.wpPairCodes) ag.wpPairCodes = {};
  const keys = Object.keys(ag.wpPairCodes);
  if (keys.length >= MAX_PAIR_CODES) {
    for (const k of keys) {
      if ((ag.wpPairCodes[k]?.expiresAtSec || 0) < params.nowSec || ag.wpPairCodes[k]?.used) {
        delete ag.wpPairCodes[k];
      }
    }
  }
  const rawCode = `ftdp_wp_${crypto.randomBytes(18).toString("hex")}`;
  const codeHash = crypto.createHash("sha256").update(rawCode).digest("hex");
  const expiresAtSec = params.nowSec + 300;
  ag.wpPairCodes[codeHash] = {
    codeHash,
    deploymentId: params.deploymentId,
    siteUrl: siteUrl.toLowerCase(),
    createdAtSec: params.nowSec,
    expiresAtSec,
    used: false,
  };
  params.store.persist();
  return { ok: true, status: 201, pairCode: rawCode, expiresAtSec };
}

export function exchangeWordPressPairCode(params: {
  store: FtdpStore;
  pairCode: string;
  siteUrl: string;
  apiBaseUrl: string;
  nowSec: number;
}):
  | {
      ok: true;
      status: 200;
      deploymentId: string;
      endpoint: string;
      policyVersion: string;
      webhookEndpoint: string;
      pairedAtSec: number;
    }
  | { ok: false; status: number; error: string } {
  const rawCode = String(params.pairCode || "").trim();
  const siteUrl = String(params.siteUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!rawCode.startsWith("ftdp_wp_") || rawCode.length < 24) {
    return { ok: false, status: 400, error: "Invalid pairing code format." };
  }
  const codeHash = crypto.createHash("sha256").update(rawCode).digest("hex");
  const ag = ensureAgenticState(params.store);
  const record = ag.wpPairCodes?.[codeHash];
  if (!record || record.used || record.expiresAtSec < params.nowSec) {
    return { ok: false, status: 401, error: "Pairing code is invalid, expired, or already used." };
  }
  if (record.siteUrl !== siteUrl) {
    return { ok: false, status: 403, error: "Pairing code siteUrl mismatch." };
  }
  record.used = true;
  params.store.persist();
  const cleanApi = params.apiBaseUrl.replace(/\/+$/, "");
  return {
    ok: true,
    status: 200,
    deploymentId: record.deploymentId,
    endpoint: cleanApi,
    policyVersion: "2026-04",
    webhookEndpoint: `${cleanApi}/v1/integrations/catalog`,
    pairedAtSec: params.nowSec,
  };
}
