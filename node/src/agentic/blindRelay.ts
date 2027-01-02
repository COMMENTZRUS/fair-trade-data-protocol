import crypto from "crypto";
import { PiiEnvelopeCrypto } from "../piiCrypto";
import { FtdpStore } from "../store";
import { ensureAgenticState, pruneAgenticMap } from "./agenticStore";
import {
  checkAndReserveBlindEmailQuota,
  detectConfiguredRelayProvider,
  refundBlindEmailQuota,
} from "./complianceBilling";
import {
  CompliancePurpose,
  getActiveConsentsForBlindRelayAsync,
  VALID_COMPLIANCE_PURPOSES,
} from "./complianceProofs";
import { isConsentRevoked } from "./forceRevoke";
import { scrubSensitiveText } from "./livingHistory";
import { scanForRawPii } from "./piiGuard";
import { CANONICAL_TOPIC_SLUG_RE } from "./privacyMath";
import { assertSafeExternalUrl, safeOutboundFetch, SafeFetchOptions } from "./ssrfGuard";

export const MAX_BLIND_CAMPAIGNS = 500;
const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const PURPOSE_SET = new Set<string>(VALID_COMPLIANCE_PURPOSES);
const BLIND_EMAIL_PURPOSE_SET = new Set<string>(["marketing_email", "surveys", "product_updates"]);

export interface StoredBlindCampaign {
  campaignId: string;
  deploymentId: string;
  listSlug?: string;
  purpose: CompliancePurpose;
  sponsorName: string;
  subject: string;
  bodyText: string;
  ctaUrl?: string;
  offerUsdc?: number;
  kind: "blind_email" | "offerbox" | "survey";
  /** Strictly SHA-256 subject hashes — zero emails/phones ever stored on the campaign */
  recipientSubjectHashes: string[];
  recipientCount: number;
  deliveredViaRelay: number;
  relayProvider?: "resend" | "sendgrid" | "webhook" | "offerbox-only";
  emailsExposedToSender: 0;
  createdAt: number;
  createdAtIso: string;
}

export async function createBlindCampaign(params: {
  store: FtdpStore;
  piiCrypto: PiiEnvelopeCrypto;
  deploymentId: string;
  rawBody: unknown;
  nowSec: number;
  outboundFetchOpts?: Pick<SafeFetchOptions, "lookupAll" | "fetchImpl" | "timeoutMs">;
}): Promise<
  | {
      ok: true;
      status: 201;
      campaign: Omit<StoredBlindCampaign, "recipientSubjectHashes">;
    }
  | { ok: false; status: number; error: string }
> {
  const { store, piiCrypto, deploymentId, rawBody, nowSec, outboundFetchOpts } = params;
  if (!deploymentId || !Object.hasOwn(store.state.deployments, deploymentId)) {
    return { ok: false, status: 404, error: "Deployment not found" };
  }
  const obj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  const kindRaw = typeof obj.kind === "string" ? obj.kind.trim().toLowerCase() : "blind_email";
  const kind: StoredBlindCampaign["kind"] =
    kindRaw === "offerbox" || kindRaw === "survey" ? kindRaw : "blind_email";

  const rawPurpose = typeof obj.purpose === "string" ? obj.purpose.trim().toLowerCase() : "marketing_email";
  if (!PURPOSE_SET.has(rawPurpose)) {
    return {
      ok: false,
      status: 400,
      error: `Invalid purpose. Expected one of: ${VALID_COMPLIANCE_PURPOSES.join(", ")}`,
    };
  }
  if (kind === "blind_email" && !BLIND_EMAIL_PURPOSE_SET.has(rawPurpose)) {
    return {
      ok: false,
      status: 400,
      error: "blind_email campaigns only support purposes: marketing_email, surveys, product_updates",
    };
  }
  const purpose = rawPurpose as CompliancePurpose;

  const listSlugRaw = typeof obj.listSlug === "string" ? obj.listSlug.trim().toLowerCase() : "";
  if (listSlugRaw && !CANONICAL_TOPIC_SLUG_RE.test(listSlugRaw)) {
    return { ok: false, status: 400, error: "listSlug must be a lowercase alphanumeric slug" };
  }

  const sponsorRaw = typeof obj.sponsorName === "string" ? obj.sponsorName.trim() : "";
  const subjectRaw = typeof obj.subject === "string" ? obj.subject.trim() : "";
  const bodyRaw = typeof obj.bodyText === "string" ? obj.bodyText.trim() : "";
  if (!sponsorRaw || !subjectRaw || !bodyRaw) {
    return { ok: false, status: 400, error: "sponsorName, subject, and bodyText are required" };
  }

  const piiHit = scanForRawPii(
    { label: `${sponsorRaw} ${subjectRaw} ${bodyRaw}` },
    "blindCampaign.content"
  );
  if (piiHit) {
    return {
      ok: false,
      status: 400,
      error: `pii_forbidden: ${piiHit.reason} in campaign copy (blind campaigns cannot include personal contact data)`,
    };
  }

  const sponsorName = scrubSensitiveText(sponsorRaw, 80);
  const subject = scrubSensitiveText(subjectRaw, 120);
  const bodyText = scrubSensitiveText(bodyRaw, 1000);
  if (!sponsorName || !subject || !bodyText) {
    return { ok: false, status: 400, error: "Campaign content must remain non-empty after safety scrubbing" };
  }

  let ctaUrl: string | undefined;
  if (typeof obj.ctaUrl === "string" && obj.ctaUrl.trim()) {
    const rawCta = obj.ctaUrl.trim();
    try {
      const checked = await assertSafeExternalUrl(rawCta, outboundFetchOpts?.lookupAll);
      const pathAndQuery = `${checked.pathname}${checked.search}${checked.hash}`;
      const ctaPiiHit = scanForRawPii(
        { cta: pathAndQuery },
        "blindCampaign.ctaUrl",
        0,
        new Set(["cta"]),
        { allowPlainUrls: true }
      );
      if (ctaPiiHit) {
        return {
          ok: false,
          status: 400,
          error: `pii_forbidden: ${ctaPiiHit.reason} in ctaUrl (blind campaigns cannot include personal contact data)`,
        };
      }
      ctaUrl = checked.toString();
    } catch {
      return {
        ok: false,
        status: 400,
        error: "Invalid ctaUrl: must be a valid public HTTPS URL",
      };
    }
  }

  let offerUsdc: number | undefined;
  if (obj.offerUsdc !== undefined) {
    const n = Number(obj.offerUsdc);
    if (!Number.isFinite(n) || n < 0 || n > 10_000) {
      return { ok: false, status: 400, error: "offerUsdc must be between 0 and 10,000" };
    }
    offerUsdc = Number(n.toFixed(6));
  }

  const maxRecipients =
    typeof obj.maxRecipients === "number" && Number.isFinite(obj.maxRecipients) && obj.maxRecipients >= 1
      ? Math.min(1000, Math.floor(obj.maxRecipients))
      : 1000;

  const matched = await getActiveConsentsForBlindRelayAsync({
    store,
    piiCrypto,
    deploymentId,
    listSlug: listSlugRaw || undefined,
    purpose,
    maxRecipients,
  });

  if (matched.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "No active non-revoked opted-in recipients match this list/purpose",
    };
  }

  // Dispatch zero-exposure emails via Resend, SendGrid, or optional operator webhook (decrypted email lives strictly in memory; never returned to sender)
  let deliveredViaRelay = 0;
  const relayProvider = detectConfiguredRelayProvider();
  const relayFrom = (process.env.FTDP_BLIND_RELAY_FROM || "").trim();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const sendgridKey = (process.env.SENDGRID_API_KEY || "").trim();
  const relayUrlRaw = (process.env.FTDP_BLIND_EMAIL_WEBHOOK_URL || "").trim();
  const relayEmails = matched.filter((m) => Boolean(m.email));

  if (relayEmails.length > 0 && kind === "blind_email") {
    const shouldDispatchRelay =
      relayProvider === "resend" || relayProvider === "sendgrid" || Boolean(relayUrlRaw);
    if (shouldDispatchRelay) {
      const quota = checkAndReserveBlindEmailQuota(store, deploymentId, relayEmails.length, nowSec);
      if (!quota.ok) {
        return { ok: false, status: quota.status, error: quota.message };
      }
      try {
        if (relayProvider === "resend") {
          for (let i = 0; i < relayEmails.length; i += 100) {
            const batch = relayEmails.slice(i, i + 100);
            const res = await safeOutboundFetch("https://api.resend.com/emails/batch", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${resendKey}`,
              },
              body: JSON.stringify(
                batch.map((m) => ({
                  from: relayFrom,
                  to: [m.email],
                  subject,
                  text: `${bodyText}${ctaUrl ? `\n\n${ctaUrl}` : ""}`,
                  headers: {
                    "X-FTDP-Consent-Proof": m.consentProofHash,
                    "X-FTDP-Relay": "v1",
                  },
                }))
              ),
              lookupAll: outboundFetchOpts?.lookupAll,
              fetchImpl: outboundFetchOpts?.fetchImpl,
              timeoutMs: outboundFetchOpts?.timeoutMs ?? 8_000,
            });
            if (res.ok) deliveredViaRelay += batch.length;
          }
        } else if (relayProvider === "sendgrid") {
          // SendGrid v3: separate personalization per recipient so addresses are never exposed to peers
          const res = await safeOutboundFetch("https://api.sendgrid.com/v3/mail/send", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${sendgridKey}`,
            },
            body: JSON.stringify({
              from: { email: relayFrom, name: sponsorName },
              subject,
              content: [{ type: "text/plain", value: `${bodyText}${ctaUrl ? `\n\n${ctaUrl}` : ""}` }],
              personalizations: relayEmails.map((m) => ({
                to: [{ email: m.email }],
                headers: {
                  "X-FTDP-Consent-Proof": m.consentProofHash,
                  "X-FTDP-Relay": "v1",
                },
              })),
            }),
            lookupAll: outboundFetchOpts?.lookupAll,
            fetchImpl: outboundFetchOpts?.fetchImpl,
            timeoutMs: outboundFetchOpts?.timeoutMs ?? 8_000,
          });
          if (res.ok) deliveredViaRelay = relayEmails.length;
        } else if (relayUrlRaw) {
          await assertSafeExternalUrl(relayUrlRaw, outboundFetchOpts?.lookupAll);
          const webhookBody = JSON.stringify({
            deploymentId,
            sponsorName,
            subject,
            bodyText,
            ctaUrl,
            messages: relayEmails.map((m) => ({
              to: m.email,
              subjectHash: m.subjectHash,
              consentProofHash: m.consentProofHash,
            })),
          });
          const webhookSecret = (process.env.FTDP_BLIND_EMAIL_WEBHOOK_SECRET || "").trim();
          if (!webhookSecret) {
            throw new Error(
              "FTDP_BLIND_EMAIL_WEBHOOK_SECRET is required when FTDP_BLIND_EMAIL_WEBHOOK_URL is configured (refusing unsigned dispatch of decrypted email addresses)"
            );
          }
          const tsHeader = String(nowSec);
          const sig = crypto
            .createHmac("sha256", webhookSecret)
            .update(`${tsHeader}.${webhookBody}`, "utf8")
            .digest("hex");
          const relayHeaders: Record<string, string> = {
            "Content-Type": "application/json",
            "X-FTDP-Blind-Relay": "v1",
            "X-FTDP-Timestamp": tsHeader,
            "X-FTDP-Signature": `sha256=${sig}`,
          };
          const res = await safeOutboundFetch(relayUrlRaw, {
            method: "POST",
            headers: relayHeaders,
            body: webhookBody,
            lookupAll: outboundFetchOpts?.lookupAll,
            fetchImpl: outboundFetchOpts?.fetchImpl,
            timeoutMs: outboundFetchOpts?.timeoutMs ?? 6_000,
          });
          if (res.ok) deliveredViaRelay = relayEmails.length;
        }
      } catch {
        // refund unsent quota cleanly below; offers still queue in the quiet OfferBox with zero email exposure
      }
      if (deliveredViaRelay < quota.reserved) {
        refundBlindEmailQuota(store, deploymentId, quota.month, quota.reserved - deliveredViaRelay);
      }
    }
  }

  const campaignId = `bcmp_${crypto.randomBytes(8).toString("hex")}`;
  const stored: StoredBlindCampaign = {
    campaignId,
    deploymentId,
    ...(listSlugRaw ? { listSlug: listSlugRaw } : {}),
    purpose,
    sponsorName,
    subject,
    bodyText,
    ...(ctaUrl ? { ctaUrl } : {}),
    ...(offerUsdc !== undefined ? { offerUsdc } : {}),
    kind,
    recipientSubjectHashes: matched.map((m) => m.subjectHash),
    recipientCount: matched.length,
    deliveredViaRelay,
    relayProvider,
    emailsExposedToSender: 0,
    createdAt: nowSec,
    createdAtIso: new Date(nowSec * 1000).toISOString(),
  };

  const ag = ensureAgenticState(store);
  if (!ag.blindCampaigns) ag.blindCampaigns = {};
  ag.blindCampaigns[campaignId] = stored;
  pruneAgenticMap(ag.blindCampaigns, MAX_BLIND_CAMPAIGNS, (c) => c.createdAt);
  store.persist();

  const { recipientSubjectHashes: _hiddenHashes, ...publicSummary } = stored;
  return { ok: true, status: 201, campaign: publicSummary };
}

export function listBlindCampaignsForDeployment(store: FtdpStore, deploymentId: string) {
  const ag = ensureAgenticState(store);
  return Object.values(ag.blindCampaigns || {})
    .filter((c) => c.deploymentId === deploymentId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50)
    .map(({ recipientSubjectHashes: _h, ...pub }) => pub);
}

export async function listOfferBoxForSubjectHashesAsync(store: FtdpStore, subjectHashes: string[]) {
  const cleanHashes = Array.from(
    new Set(
      subjectHashes
        .map((h) => String(h || "").trim().toLowerCase())
        .filter((h) => HEX32_RE.test(h))
    )
  );
  if (cleanHashes.length === 0) return [];
  const preloaded = await store.listComplianceConsentsBySubjectHashesAsync(cleanHashes);
  return listOfferBoxForSubjectHashes(store, cleanHashes, preloaded);
}

export function listOfferBoxForSubjectHashes(
  store: FtdpStore,
  subjectHashes: string[],
  preloadedConsents?: Array<{ deploymentId: string; subjectHash: string; status: string }>
) {
  const cleanHashes = new Set(
    subjectHashes
      .map((h) => String(h || "").trim().toLowerCase())
      .filter((h) => HEX32_RE.test(h))
  );
  if (cleanHashes.size === 0) return [];
  const ag = ensureAgenticState(store);
  const dismissed = new Set<string>();
  for (const h of cleanHashes) {
    const list =
      ag.offerBoxDismissals && Object.hasOwn(ag.offerBoxDismissals, h)
        ? ag.offerBoxDismissals[h]
        : [];
    for (const cid of list) dismissed.add(`${h}:${cid}`);
  }

  const revokedByDepAndHash = new Set<string>();
  const consentRows =
    preloadedConsents ?? store.listComplianceConsentsBySubjectHashes(Array.from(cleanHashes));
  for (const rec of consentRows) {
    if (rec.status === "revoked" && cleanHashes.has(rec.subjectHash.toLowerCase())) {
      revokedByDepAndHash.add(`${rec.deploymentId}:${rec.subjectHash.toLowerCase()}`);
    }
  }

  const offers: Array<Record<string, unknown>> = [];
  for (const c of Object.values(ag.blindCampaigns || {}).sort((a, b) => b.createdAt - a.createdAt)) {
    const matchedHash = c.recipientSubjectHashes.find(
      (h) =>
        cleanHashes.has(h) &&
        !dismissed.has(`${h}:${c.campaignId}`) &&
        !revokedByDepAndHash.has(`${c.deploymentId}:${h}`) &&
        !isConsentRevoked(store, { uidHash: h })
    );
    if (!matchedHash) continue;
    offers.push({
      campaignId: c.campaignId,
      deploymentId: c.deploymentId,
      subjectHash: matchedHash,
      kind: c.kind,
      purpose: c.purpose,
      sponsorName: c.sponsorName,
      subject: c.subject,
      bodyText: c.bodyText,
      ctaUrl: c.ctaUrl || null,
      offerUsdc: c.offerUsdc ?? 0,
      createdAtIso: c.createdAtIso,
      senderSawYourEmail: false,
    });
  }
  return offers.slice(0, 50);
}

export function dismissOfferBoxItem(params: {
  store: FtdpStore;
  campaignId: string;
  subjectHash: string;
}): { ok: true; dismissed: true } | { ok: false; status: number; error: string } {
  const hash = params.subjectHash.trim().toLowerCase();
  if (!HEX32_RE.test(hash)) {
    return { ok: false, status: 400, error: "Valid 0x-prefixed SHA-256 subjectHash is required" };
  }
  const ag = ensureAgenticState(params.store);
  const campaign =
    ag.blindCampaigns && Object.hasOwn(ag.blindCampaigns, params.campaignId)
      ? ag.blindCampaigns[params.campaignId]
      : undefined;
  if (!campaign || !campaign.recipientSubjectHashes.includes(hash)) {
    return { ok: false, status: 404, error: "OfferBox item not found for this subjectHash" };
  }
  if (!ag.offerBoxDismissals) ag.offerBoxDismissals = {};
  const list = Object.hasOwn(ag.offerBoxDismissals, hash) ? ag.offerBoxDismissals[hash] : [];
  if (!list.includes(params.campaignId)) {
    list.push(params.campaignId);
    ag.offerBoxDismissals[hash] = list.slice(-200);
    params.store.persist();
  }
  return { ok: true, dismissed: true };
}
