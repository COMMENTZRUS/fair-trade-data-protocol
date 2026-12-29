/**
 * Zero-dependency Twilio TCPA SMS / Voice Send-Gate Helper (`v2.0.0`).
 * Enforces Closed-Loop opt-in proof, Solana Force-Revoke, reassigned-number revocation,
 * and 8 AM - 9 PM local quiet hours before dispatching via Twilio REST API.
 */
import crypto from "node:crypto";
import { assertValidFtdpEndpoint, safeFetch } from "../ftdp-http.mjs";

function normalizeE164(raw) {
  const s = String(raw || "").trim();
  const hasPlus = s.startsWith("+");
  let digits = s.replace(/\D/g, "");
  if (!hasPlus && digits.length === 10) digits = `1${digits}`;
  const out = `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(out) ? out : "";
}

export async function sendSmsWithFtdpGate({
  endpoint = "https://ftdp-node-production.up.railway.app",
  deploymentId,
  writeToken,
  twilioAccountSid,
  twilioAuthToken,
  fromNumber,
  toNumber,
  body,
  quietHoursTimezone,
  purpose = "marketing_sms",
}) {
  const e164 = normalizeE164(toNumber);
  if (!e164) return { sent: false, blocked: true, reason: "invalid_e164_phone" };
  const safeEndpoint = assertValidFtdpEndpoint(endpoint);
  const subjectHash = "0x" + crypto.createHash("sha256").update(`${deploymentId}:phone:${e164}`).digest("hex");

  const gateRes = await safeFetch(`${safeEndpoint}/v1/compliance/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({
      deploymentId,
      mode: "whitelist",
      purpose,
      ...(quietHoursTimezone ? { quietHoursTimezone } : {}),
      subjectHashes: [subjectHash],
    }),
  });
  const gate = await gateRes.json().catch(() => ({}));
  const entry = gate?.results?.[0];
  if (!gateRes.ok || entry?.decision !== "allow") {
    return { sent: false, blocked: true, reason: entry?.reason || `gate_http_${gateRes.status}` };
  }

  const form = new URLSearchParams({ From: fromNumber, To: e164, Body: body });
  const auth = Buffer.from(`${twilioAccountSid}:${twilioAuthToken}`).toString("base64");
  const twRes = await safeFetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioAccountSid)}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  return { sent: twRes.ok, status: twRes.status, consentProofHash: entry.consentProofHash || null };
}
