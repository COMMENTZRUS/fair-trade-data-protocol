/**
 * End-to-end dry run for FTDP's 3-contributor Groth16 MPC ceremony pipeline.
 * Runs entirely in `os.tmpdir()` — NEVER touches checked-in production keys or `pinnedTrustAnchor.js`.
 *
 * Verifies:
 *   1. `groth16-mpc-ceremony.mjs` init -> 3x contribute -> verify -> finalize (--min-contributors 3)
 *   2. `@ftdp/node` loads the finalized ceremony keypair under `FTDP_ZK_STRICT_CEREMONY=true`
 *      and `FTDP_ZK_DISALLOW_DEV_DEFAULT=true` with `srsMode: "ceremony"` and `soundness: "ceremony-groth16"`
 *   3. `proveFtdpEpochGroth16` produces a real BLS12-381 Groth16 proof over a live union claim
 *   4. `buildLightNodeWitnessBundle` exposes `srsMode`, `soundness`, `transcriptHash`, and `contributorCount`
 *   5. Browser extension `verifyWitnessBundle(..., { requireCeremony: true })` passes pairing verification
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nodeRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(nodeRoot, "..");
const ceremonyScript = path.join(__dirname, "groth16-mpc-ceremony.mjs");
const lightNodePath = path.join(repoRoot, "apps", "passport-extension", "src", "lightNode.js");
const requireFromNode = createRequire(path.join(nodeRoot, "package.json"));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-ceremony-dry-run-"));
const r0 = path.join(tmpDir, "round-0.json");
const r1 = path.join(tmpDir, "round-1.json");
const r2 = path.join(tmpDir, "round-2.json");
const r3 = path.join(tmpDir, "round-3.json");
const keypairPath = path.join(tmpDir, "ceremony-keypair.json");

const runCli = (args) =>
  execFileSync(process.execPath, [ceremonyScript, ...args], {
    cwd: nodeRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const prevKeyPath = process.env.FTDP_ZK_CEREMONY_KEY_PATH;
const prevStrict = process.env.FTDP_ZK_STRICT_CEREMONY;
const prevDisallowDev = process.env.FTDP_ZK_DISALLOW_DEV_DEFAULT;
const prevImageId = process.env.FTDP_RISC0_IMAGE_ID;

try {
  console.log("1) Running 3-contributor MPC ceremony in temp dir...");
  runCli(["init", "--out", r0]);
  runCli(["contribute", "--in", r0, "--out", r1, "--label", "dryrun-steward-1"]);
  runCli(["contribute", "--in", r1, "--out", r2, "--label", "dryrun-steward-2"]);
  runCli(["contribute", "--in", r2, "--out", r3, "--label", "dryrun-steward-3"]);

  const verifyOut = runCli(["verify", "--in", r3]);
  assert.match(verifyOut, /verified 3 contributor round/);
  runCli(["finalize", "--in", r3, "--out", keypairPath, "--min-contributors", "3"]);

  const rawKp = JSON.parse(fs.readFileSync(keypairPath, "utf8"));
  assert.equal(rawKp.srsMode, "ceremony");
  assert.equal(rawKp.contributorCount, 3);
  assert.match(rawKp.transcriptHash, /^0x[0-9a-f]{64}$/i);

  console.log("2) Loading ceremony keypair in @ftdp/node under strict ceremony flags...");
  const { PINNED_RISC0_IMAGE_ID } = await import(
    pathToFileURL(path.join(repoRoot, "apps", "passport-extension", "src", "pinnedTrustAnchor.js")).href
  );
  process.env.FTDP_ZK_CEREMONY_KEY_PATH = keypairPath;
  process.env.FTDP_ZK_STRICT_CEREMONY = "true";
  process.env.FTDP_ZK_DISALLOW_DEV_DEFAULT = "true";
  if (!process.env.FTDP_RISC0_IMAGE_ID) {
    process.env.FTDP_RISC0_IMAGE_ID = PINNED_RISC0_IMAGE_ID;
  }

  const { FtdpStore } = requireFromNode("./dist/store.js");
  const { ensureAgenticState } = requireFromNode("./dist/agentic/agenticStore.js");
  const { getFtdpGroth16Keypair, proveAllUnionsEpochGroth16 } = requireFromNode("./dist/agentic/groth16Prover.js");
  const { buildLightNodeWitnessBundle } = requireFromNode("./dist/agentic/passport.js");
  const { computeVerifyingKeyDigest } = requireFromNode("./dist/agentic/solanaAnchor.js");
  const { resolvePinnedImageId } = requireFromNode("./dist/agentic/risc0Verifier.js");

  const kp = getFtdpGroth16Keypair();
  assert.equal(kp.srsMode, "ceremony");
  assert.equal(kp.soundness, "ceremony-groth16");
  assert.equal(kp.contributorCount, 3);
  assert.equal(kp.transcriptHash, rawKp.transcriptHash.toLowerCase());
  const vkDigest = computeVerifyingKeyDigest(kp.vk);
  assert.equal(vkDigest.toLowerCase(), rawKp.vkDigest.toLowerCase());

  const store = new FtdpStore();
  ensureAgenticState(store);
  const nowSec = Math.floor(Date.now() / 1000);
  const pinnedImageId = resolvePinnedImageId();

  console.log("3) Proving all Data Unions with proveAllUnionsEpochGroth16 (production worker path)...");
  const provedSummary = proveAllUnionsEpochGroth16({ store, nowSec, force: true });
  assert.ok(provedSummary.totalUnions > 0, "Expected at least one seeded Data Union");
  assert.equal(provedSummary.provedCount, provedSummary.totalUnions, "Expected every union to be proved");

  const finalBundle = buildLightNodeWitnessBundle(store, nowSec);
  assert.equal(finalBundle.srsMode, "ceremony");
  assert.equal(finalBundle.soundness, "ceremony-groth16");
  assert.equal(finalBundle.contributorCount, 3);
  assert.equal(finalBundle.transcriptHash, rawKp.transcriptHash.toLowerCase());

  console.log(`4) Verifying finalized ceremony witness bundle (${finalBundle.unions.length} unions) in browser lightNode.js (requireCeremony: true)...`);
  const { verifyWitnessBundle } = await import(pathToFileURL(lightNodePath).href);
  const extCheck = await verifyWitnessBundle(finalBundle, {
    pinnedImageId,
    pinnedVk: kp.vk,
    pinnedVkDigest: vkDigest,
    requireCeremony: true,
    nowMs: nowSec * 1000,
  });
  assert.equal(extCheck.valid, true, `Browser lightNode verification failed: ${extCheck.reason}`);
  assert.equal(extCheck.ceremonyVerified, true);
  assert.equal(extCheck.srsMode, "ceremony");
  assert.equal(extCheck.soundness, "ceremony-groth16");
  assert.equal(extCheck.contributorCount, 3);
  assert.equal(extCheck.transcriptHash, rawKp.transcriptHash.toLowerCase());
  assert.equal(extCheck.groth16PairingVerifiedCount, finalBundle.unions.length);

  console.log(
    `OK: Ceremony dry-run PASSED (${finalBundle.unions.length} unions, transcriptHash=${rawKp.transcriptHash}, vkDigest=${vkDigest})`
  );
} finally {
  if (prevKeyPath === undefined) delete process.env.FTDP_ZK_CEREMONY_KEY_PATH;
  else process.env.FTDP_ZK_CEREMONY_KEY_PATH = prevKeyPath;
  if (prevStrict === undefined) delete process.env.FTDP_ZK_STRICT_CEREMONY;
  else process.env.FTDP_ZK_STRICT_CEREMONY = prevStrict;
  if (prevDisallowDev === undefined) delete process.env.FTDP_ZK_DISALLOW_DEV_DEFAULT;
  else process.env.FTDP_ZK_DISALLOW_DEV_DEFAULT = prevDisallowDev;
  if (prevImageId === undefined) delete process.env.FTDP_RISC0_IMAGE_ID;
  else process.env.FTDP_RISC0_IMAGE_ID = prevImageId;
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
