/**
 * Zero-dependency Mailchimp Audience Sync (`v2.0.0`).
 * Pulls proof-backed members from FTDP and upserts them via Mailchimp Marketing API v3.
 */
import crypto from "node:crypto";
import { assertValidFtdpEndpoint, safeFetch } from "../ftdp-http.mjs";

const endpoint = assertValidFtdpEndpoint(process.env.FTDP_ENDPOINT || "https://ftdp-node-production.up.railway.app");
const deploymentId = process.env.FTDP_DEPLOYMENT_ID || "";
const agentKey = process.env.FTDP_AGENT_KEY || "";
const apiKey = process.env.MAILCHIMP_API_KEY || "";
const listId = process.env.MAILCHIMP_LIST_ID || "";
const listSlug = process.env.FTDP_LIST_SLUG || "";
const dryRun = process.env.DRY_RUN === "1";

if (!deploymentId || !agentKey || ((!apiKey || !listId) && !dryRun)) {
  console.error("Set FTDP_DEPLOYMENT_ID, FTDP_AGENT_KEY, MAILCHIMP_API_KEY, and MAILCHIMP_LIST_ID (or DRY_RUN=1).");
  process.exit(1);
}

const qs = new URLSearchParams({ format: "mailchimp" });
if (listSlug) qs.set("listSlug", listSlug);

const ftdpRes = await safeFetch(`${endpoint}/v1/compliance/deployments/${encodeURIComponent(deploymentId)}/smart-contacts?${qs}`, {
  headers: { "x-ftdp-agent-key": agentKey },
});
if (!ftdpRes.ok) {
  console.error(`FTDP fetch failed (HTTP ${ftdpRes.status})`);
  process.exit(1);
}
const payload = await ftdpRes.json();
const members = Array.isArray(payload.members) ? payload.members : [];
console.log(`Ready to upsert ${members.length} verified Mailchimp members (excluded ${payload.excludedRevokedCount || 0} revoked).`);
if (dryRun || members.length === 0) process.exit(0);

const dc = String(apiKey.split("-")[1] || "").trim().toLowerCase();
if (!/^[a-z]{2,4}\d{1,3}$/.test(dc)) {
  console.error("MAILCHIMP_API_KEY must include a valid datacenter suffix (e.g. key-us21).");
  process.exit(1);
}
const auth = Buffer.from(`ftdp:${apiKey}`).toString("base64");
let failedCount = 0;

for (const m of members) {
  if (!m || typeof m.email_address !== "string" || !m.email_address.trim()) continue;
  const subscriberHash = crypto.createHash("md5").update(m.email_address.trim().toLowerCase()).digest("hex");
  const mcRes = await safeFetch(`https://${dc}.api.mailchimp.com/3.0/lists/${encodeURIComponent(listId)}/members/${subscriberHash}`, {
    method: "PUT",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...m, status_if_new: "subscribed" }),
  });
  if (!mcRes.ok) {
    failedCount += 1;
    console.error(`Mailchimp member upsert failed (HTTP ${mcRes.status})`);
  }
}
if (failedCount > 0) {
  console.error(`Mailchimp Smart Contact List sync failed for ${failedCount} member(s).`);
  process.exit(1);
}
console.log("Mailchimp Smart Contact List sync complete.");
