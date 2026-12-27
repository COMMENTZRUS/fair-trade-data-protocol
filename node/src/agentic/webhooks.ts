import crypto from "crypto";
import { FtdpStore } from "../store";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { ensureAgenticState, WebhookEventName } from "./agenticStore";
import { safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";

export function signWebhookPayload(secret: string, timestampSec: number, bodyJson: string): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestampSec}.${bodyJson}`, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestampSec: number,
  bodyJson: string,
  signatureHeader: string
): boolean {
  const expected = signWebhookPayload(secret, timestampSec, bodyJson);
  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface WebhookDispatchResult {
  webhookId: string;
  url: string;
  delivered: boolean;
  statusCode?: number;
  responseAckHash?: string;
  error?: string;
}

function sanitizeWebhookError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/timeout|abort/i.test(raw)) return "Delivery timed out";
  if (/private|loopback|metadata|blocked|ssrf|https/i.test(raw)) {
    return "Blocked by outbound HTTPS safety policy";
  }
  if (/enotfound|eai_again|getaddrinfo/i.test(raw)) return "Destination host could not be resolved";
  if (/econnrefused/i.test(raw)) return "Connection refused by destination";
  if (/econnreset|socket hang up/i.test(raw)) return "Connection reset by destination";
  if (/redirect/i.test(raw)) return "Redirects are not allowed for webhook deliveries";
  const redacted = raw.replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\s+/g, " ").trim();
  return redacted.slice(0, 120) || "Webhook delivery failed";
}

export async function emitSignedWebhookEvent(
  store: FtdpStore,
  event: WebhookEventName,
  data: Record<string, unknown>,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">,
  piiCrypto?: PiiEnvelopeCrypto,
  options?: { onlyWebhookId?: string }
): Promise<WebhookDispatchResult[]> {
  const ag = ensureAgenticState(store);
  const eventDepId = typeof data.deploymentId === "string" ? data.deploymentId.trim() : "";
  const subs = Object.values(ag.webhooks).filter((w) => {
    if (options?.onlyWebhookId && w.id !== options.onlyWebhookId) return false;
    if (!w.active) return false;
    if (!options?.onlyWebhookId && !w.events.includes(event)) return false;
    if (w.deploymentId && (!eventDepId || w.deploymentId !== eventDepId)) return false;
    return true;
  });
  if (subs.length === 0) return [];

  const envelope = {
    event,
    protocol: "FTDP",
    timestamp: nowSec,
    data,
  };
  const bodyJson = JSON.stringify(envelope);
  const results: WebhookDispatchResult[] = [];

  for (const sub of subs) {
    let secret = "";
    if (sub.encryptedSecret && piiCrypto) {
      try {
        const dec = piiCrypto.decrypt(`webhook:${sub.id}`, sub.encryptedSecret, sub.kmsKeyVersion);
        if (typeof dec.secret === "string") secret = dec.secret;
      } catch {
        results.push({
          webhookId: sub.id,
          url: sub.url,
          delivered: false,
          error: "Failed to decrypt webhook signing secret",
        });
        continue;
      }
    } else if (sub.secret) {
      // Legacy plaintext webhook secrets are rejected; rotate subscription to encrypt at rest via AES-256-GCM
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: false,
        error: "Legacy unencrypted webhook secret rejected; rotate webhook to store AES-256-GCM encrypted secret",
      });
      continue;
    }
    if (!secret) {
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: false,
        error: "Webhook signing secret unavailable",
      });
      continue;
    }
    const signature = signWebhookPayload(secret, nowSec, bodyJson);
    const outHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "X-FTDP-Event": event,
      "X-FTDP-Timestamp": String(nowSec),
      "X-FTDP-Signature": signature,
    };
    const proofHeaderVal =
      typeof data.consentProofHash === "string"
        ? data.consentProofHash
        : typeof data.revocationProofHash === "string"
        ? data.revocationProofHash
        : "";
    if (/^0x[0-9a-f]{64}$/i.test(proofHeaderVal)) {
      outHeaders["X-FTDP-Consent-Proof"] = proofHeaderVal.toLowerCase();
    }
    const receiptHeaderVal =
      typeof data.receiptId === "string"
        ? data.receiptId
        : typeof data.consentId === "string"
        ? data.consentId
        : "";
    if (/^[a-zA-Z0-9_.:-]{4,120}$/.test(receiptHeaderVal)) {
      outHeaders["X-FTDP-Receipt"] = receiptHeaderVal;
    }
    if (typeof data.manifestHash === "string" && /^0x[0-9a-f]{64}$/i.test(data.manifestHash)) {
      outHeaders["X-FTDP-Manifest"] = data.manifestHash.toLowerCase();
    }
    try {
      const res = await safeOutboundFetch(sub.url, {
        method: "POST",
        headers: outHeaders,
        body: bodyJson,
        timeoutMs: fetchOpts?.timeoutMs ?? 5000,
        lookupAll: fetchOpts?.lookupAll,
        fetchImpl: fetchOpts?.fetchImpl,
      });
      sub.lastDeliveryAt = nowSec;
      sub.lastStatusCode = res.status;
      let responseAckHash: string | undefined;
      if (res.ok) {
        try {
          const text = await res.text();
          if (text && text.length < 16_384) {
            const parsed = JSON.parse(text) as { ackHash?: unknown };
            if (typeof parsed.ackHash === "string" && /^0x[0-9a-f]{64}$/i.test(parsed.ackHash.trim())) {
              responseAckHash = parsed.ackHash.trim().toLowerCase();
            }
          }
        } catch {
          // Non-JSON 2xx webhook response still counts as delivered
        }
      }
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: res.ok,
        statusCode: res.status,
        ...(responseAckHash ? { responseAckHash } : {}),
      });
    } catch (err) {
      sub.lastDeliveryAt = nowSec;
      sub.lastStatusCode = 0;
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: false,
        error: sanitizeWebhookError(err),
      });
    }
  }
  store.persist();
  return results;
}
