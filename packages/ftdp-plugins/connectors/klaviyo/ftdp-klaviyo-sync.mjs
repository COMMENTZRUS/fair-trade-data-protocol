/**
 * Zero-dependency Klaviyo Smart Contact List Sync (`v2.0.0`).
 * Pulls proof-backed profiles from FTDP and submits a Klaviyo bulk profile import job.
 */
import { assertValidFtdpEndpoint, safeFetch } from "../ftdp-http.mjs";

const endpoint = assertValidFtdpEndpoint(process.env.FTDP_ENDPOINT || "https://ftdp-node-production.up.railway.app");
const deploymentId = process.env.FTDP_DEPLOYMENT_ID || "";
const agentKey = process.env.FTDP_AGENT_KEY || "";
const klaviyoKey = process.env.KLAVIYO_PRIVATE_API_KEY || "";
const listId = process.env.KLAVIYO_LIST_ID || "";
const listSlug = process.env.FTDP_LIST_SLUG || "";
const dryRun = process.env.DRY_RUN === "1";

if (!deploymentId || !agentKey || (!klaviyoKey && !dryRun)) {
  console.error("Set FTDP_DEPLOYMENT_ID, FTDP_AGENT_KEY, and KLAVIYO_PRIVATE_API_KEY (or DRY_RUN=1).");
  process.exit(1);
}

const qs = new URLSearchParams({ format: "klaviyo" });
if (listSlug) qs.set("listSlug", listSlug);

const ftdpRes = await safeFetch(`${endpoint}/v1/compliance/deployments/${encodeURIComponent(deploymentId)}/smart-contacts?${qs}`, {
  headers: { "x-ftdp-agent-key": agentKey },
});
if (!ftdpRes.ok) {
  console.error(`FTDP fetch failed (HTTP ${ftdpRes.status})`);
  process.exit(1);
}
const payload = await ftdpRes.json();
const profiles = Array.isArray(payload.data) ? payload.data : [];
console.log(`Ready to sync ${profiles.length} verified Klaviyo profiles (excluded ${payload.excludedRevokedCount || 0} revoked).`);
if (dryRun || profiles.length === 0) process.exit(0);

const body = {
  data: {
    type: "profile-bulk-import-job",
    attributes: {
      profiles: { data: profiles },
    },
    ...(listId ? { relationships: { lists: { data: [{ type: "list", id: listId }] } } } : {}),
  },
};

const klRes = await safeFetch("https://a.klaviyo.com/api/profile-bulk-import-jobs/", {
  method: "POST",
  headers: {
    Authorization: `Klaviyo-API-Key ${klaviyoKey}`,
    revision: "2024-10-15",
    "Content-Type": "application/json",
  },
  body: JSON.stringify(body),
});
if (!klRes.ok) {
  console.error(`Klaviyo import failed (HTTP ${klRes.status})`);
  process.exit(1);
}
console.log("Klaviyo Smart Contact List job created.");
