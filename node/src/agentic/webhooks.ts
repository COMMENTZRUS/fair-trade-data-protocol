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
  error?: string;
}

export async function emitSignedWebhookEvent(
  store: FtdpStore,
  event: WebhookEventName,
  data: Record<string, unknown>,
  nowSec: number,
  fetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">,
  piiCrypto?: PiiEnvelopeCrypto
): Promise<WebhookDispatchResult[]> {
  const ag = ensureAgenticState(store);
  const subs = Object.values(ag.webhooks).filter((w) => w.active && w.events.includes(event));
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
    try {
      const res = await safeOutboundFetch(sub.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-FTDP-Event": event,
          "X-FTDP-Timestamp": String(nowSec),
          "X-FTDP-Signature": signature,
        },
        body: bodyJson,
        timeoutMs: fetchOpts?.timeoutMs ?? 5000,
        lookupAll: fetchOpts?.lookupAll,
        fetchImpl: fetchOpts?.fetchImpl,
      });
      sub.lastDeliveryAt = nowSec;
      sub.lastStatusCode = res.status;
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: res.ok,
        statusCode: res.status,
      });
    } catch (err) {
      sub.lastDeliveryAt = nowSec;
      sub.lastStatusCode = 0;
      results.push({
        webhookId: sub.id,
        url: sub.url,
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  store.persist();
  return results;
}
