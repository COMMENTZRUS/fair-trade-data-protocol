/**
 * Zero-dependency HubSpot Smart Contact List Sync (`v2.0.0`).
 * Pulls auto-compliant contacts from FTDP (auto-excluding off-chain & Solana Force-Revokes)
 * and batch-upserts them into HubSpot CRM v3 Contacts with proof metadata.
 */
import { assertValidFtdpEndpoint, safeFetch } from "../ftdp-http.mjs";

const endpoint = assertValidFtdpEndpoint(process.env.FTDP_ENDPOINT || "https://ftdp-node-production.up.railway.app");
const deploymentId = process.env.FTDP_DEPLOYMENT_ID || "";
const agentKey = process.env.FTDP_AGENT_KEY || "";
const hubspotToken = process.env.HUBSPOT_PRIVATE_APP_TOKEN || "";
const listSlug = process.env.FTDP_LIST_SLUG || "";
const dryRun = process.env.DRY_RUN === "1";

if (!deploymentId || !agentKey || (!hubspotToken && !dryRun)) {
  console.error("Set FTDP_DEPLOYMENT_ID, FTDP_AGENT_KEY, and HUBSPOT_PRIVATE_APP_TOKEN (or DRY_RUN=1).");
  process.exit(1);
}

const qs = new URLSearchParams({ format: "hubspot" });
if (listSlug) qs.set("listSlug", listSlug);

const ftdpRes = await safeFetch(`${endpoint}/v1/compliance/deployments/${encodeURIComponent(deploymentId)}/smart-contacts?${qs}`, {
  headers: { "x-ftdp-agent-key": agentKey },
});
if (!ftdpRes.ok) {
  console.error(`FTDP fetch failed (HTTP ${ftdpRes.status})`);
  process.exit(1);
}
const payload = await ftdpRes.json();
const inputs = (Array.isArray(payload.inputs) ? payload.inputs : [])
  .filter((row) => row && row.properties && typeof row.properties.email === "string" && row.properties.email.trim())
  .map((row) => ({
    idProperty: "email",
    id: row.properties.email,
    properties: row.properties,
  }));

console.log(`Ready to upsert ${inputs.length} verified HubSpot contacts (excluded ${payload.excludedRevokedCount || 0} revoked).`);
if (dryRun || inputs.length === 0) process.exit(0);

for (let i = 0; i < inputs.length; i += 100) {
  const chunk = inputs.slice(i, i + 100);
  const hsRes = await safeFetch("https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${hubspotToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ inputs: chunk }),
  });
  if (!hsRes.ok) {
    console.error(`HubSpot batch failed (HTTP ${hsRes.status})`);
    process.exit(1);
  }
}
console.log("HubSpot Smart Contact List sync complete.");
