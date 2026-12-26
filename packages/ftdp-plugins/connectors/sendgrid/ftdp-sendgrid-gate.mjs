/**
 * Zero-dependency SendGrid Open-Loop Send-Gate Helper (`v2.0.0`).
 * Checks FTDP `/v1/compliance/check` before sending and attaches `X-FTDP-Consent-Proof` header.
 */
import crypto from "node:crypto";

export async function sendWithFtdpGate({
  endpoint = "https://ftdp-node-production.up.railway.app",
  deploymentId,
  writeToken,
  sendGridApiKey,
  from,
  to,
  subject,
  text,
  mode = "blacklist",
}) {
  const subjectHash = "0x" + crypto.createHash("sha256").update(`${deploymentId}:contact:${to.trim().toLowerCase()}`).digest("hex");
  const gateRes = await fetch(`${endpoint.replace(/\/+$/, "")}/v1/compliance/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ftdp-write-token": writeToken },
    body: JSON.stringify({ deploymentId, mode, purpose: "marketing_email", subjectHashes: [subjectHash] }),
  });
  const gate = await gateRes.json();
  const entry = gate?.results?.[0];
  if (!gateRes.ok || entry?.decision !== "allow") {
    return { sent: false, blocked: true, reason: entry?.reason || `gate_http_${gateRes.status}` };
  }

  const sgRes = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${sendGridApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from },
      subject,
      headers: entry.consentProofHash
        ? {
            "X-FTDP-Consent-Proof": entry.consentProofHash,
            "X-FTDP-Receipt": entry.verifyUrl || entry.consentProofHash,
          }
        : undefined,
      content: [{ type: "text/plain", value: text }],
    }),
  });
  return { sent: sgRes.ok, status: sgRes.status, consentProofHash: entry.consentProofHash || null };
}
