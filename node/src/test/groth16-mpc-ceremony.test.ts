import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { getFtdpGroth16Keypair, proveFtdpEpochGroth16 } from "../agentic/groth16Prover";
import { verifyGroth16PairingProof } from "../agentic/risc0Verifier";
import { PiiEnvelopeCrypto } from "../piiCrypto";

test("MPC Groth16 ceremony CLI (3 independent rounds) produces ceremony-groth16 keypair & rejects tampering", () => {
  const scriptPath = path.resolve(__dirname, "../../scripts/groth16-mpc-ceremony.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-mpc-test-"));
  const r0 = path.join(tmpDir, "round-0.json");
  const r1 = path.join(tmpDir, "round-1.json");
  const r2 = path.join(tmpDir, "round-2.json");
  const r3 = path.join(tmpDir, "round-3.json");
  const r3Bad = path.join(tmpDir, "round-3-bad.json");
  const outKp = path.join(tmpDir, "ceremony-keypair.json");

  const runCli = (args: string[]) =>
    execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: path.resolve(__dirname, "../.."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const prevPath = process.env.FTDP_ZK_CEREMONY_KEY_PATH;
  const prevStrict = process.env.FTDP_ZK_STRICT_CEREMONY;
  try {
    runCli(["init", "--out", r0]);
    runCli(["contribute", "--in", r0, "--out", r1, "--label", "steward-1"]);
    runCli(["contribute", "--in", r1, "--out", r2, "--label", "steward-2"]);
    runCli(["contribute", "--in", r2, "--out", r3, "--label", "steward-3"]);

    const verifyOut = runCli(["verify", "--in", r3]);
    assert.match(verifyOut, /verified 3 contributor round/);

    // Tampering with any contributor label/round breaks verification
    const tampered = JSON.parse(fs.readFileSync(r3, "utf8")) as { rounds: Array<{ label: string }> };
    tampered.rounds[1].label = "evil-mitm";
    fs.writeFileSync(r3Bad, JSON.stringify(tampered), "utf8");
    assert.throws(() => runCli(["verify", "--in", r3Bad]));

    // Finalize enforces --min-contributors
    assert.throws(() => runCli(["finalize", "--in", r1, "--out", outKp, "--min-contributors", "2"]));
    runCli(["finalize", "--in", r3, "--out", outKp, "--min-contributors", "3"]);

    const keypairJson = JSON.parse(fs.readFileSync(outKp, "utf8")) as Record<string, unknown>;
    assert.equal(keypairJson.srsMode, "ceremony");
    assert.equal(keypairJson.contributorCount, 3);

    process.env.FTDP_ZK_CEREMONY_KEY_PATH = outKp;
    process.env.FTDP_ZK_STRICT_CEREMONY = "true";
    const kp = getFtdpGroth16Keypair();
    assert.equal(kp.srsMode, "ceremony");
    assert.equal(kp.soundness, "ceremony-groth16");

    const proved = proveFtdpEpochGroth16({
      splitClaim: [`0x${"12".repeat(16)}`, `0x${"34".repeat(16)}`],
      piiFields: 0,
      keypair: kp,
    });
    assert.equal(proved.soundness, "ceremony-groth16");
    const verified = verifyGroth16PairingProof({
      proof: proved.proof,
      vk: kp.vk,
      publicInputs: proved.publicInputs.map((v) => BigInt(v)),
    });
    assert.equal(verified.valid, true, verified.reason);
    assert.throws(() =>
      proveFtdpEpochGroth16({
        splitClaim: [`0x${"12".repeat(16)}`, `0x${"34".repeat(16)}`],
        piiFields: 1,
        keypair: kp,
      })
    );
  } finally {
    if (prevPath === undefined) delete process.env.FTDP_ZK_CEREMONY_KEY_PATH;
    else process.env.FTDP_ZK_CEREMONY_KEY_PATH = prevPath;
    if (prevStrict === undefined) delete process.env.FTDP_ZK_STRICT_CEREMONY;
    else process.env.FTDP_ZK_STRICT_CEREMONY = prevStrict;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    getFtdpGroth16Keypair();
  }
});

test("Firefox moz-extension:// CORS is allowed ONLY on public read-only union catalog in production", async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevAllowed = process.env.FTDP_ALLOWED_EXTENSION_ORIGINS;
  process.env.NODE_ENV = "production";
  process.env.FTDP_ALLOWED_EXTENSION_ORIGINS = "chrome-extension://mmdppfbldaimlmajdhfblcbghnfadplf";
  try {
    const store = new FtdpStore();
    ensureAgenticState(store);
    const srv = createFtdpServer({
      store,
      apiKey: "prod-test-api-key-123456",
      jwtSecret: "prod-test-jwt-secret-0123456789abcdef",
      piiCrypto: new PiiEnvelopeCrypto("prod-test-pii-master-0123456789abcdef"),
      corsOrigin: "https://fairtradedata.org",
    });

    const ffCatalog = await srv.handleRequest(
      "GET",
      "/v1/x402/unions",
      { host: "api.fairtradedata.org", origin: "moz-extension://random-install-uuid-1234" },
      "",
      "203.0.113.50"
    );
    assert.equal(ffCatalog.status, 200);
    assert.equal(
      ffCatalog.headers["Access-Control-Allow-Origin"],
      "moz-extension://random-install-uuid-1234"
    );

    const ffPrivate = await srv.handleRequest(
      "POST",
      "/v1/passport/signals",
      { host: "api.fairtradedata.org", origin: "moz-extension://random-install-uuid-1234", "content-type": "application/json" },
      "{}",
      "203.0.113.50"
    );
    assert.notEqual(
      ffPrivate.headers["Access-Control-Allow-Origin"],
      "moz-extension://random-install-uuid-1234"
    );

    const evilChrome = await srv.handleRequest(
      "GET",
      "/v1/x402/unions",
      { host: "api.fairtradedata.org", origin: "chrome-extension://evil-unpinned-extension" },
      "",
      "203.0.113.50"
    );
    assert.notEqual(
      evilChrome.headers["Access-Control-Allow-Origin"],
      "chrome-extension://evil-unpinned-extension"
    );
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevAllowed === undefined) delete process.env.FTDP_ALLOWED_EXTENSION_ORIGINS;
    else process.env.FTDP_ALLOWED_EXTENSION_ORIGINS = prevAllowed;
  }
});

test("Groth16 prover fails closed in production without ceremony key or explicit dev SRS opt-in", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevPath = process.env.FTDP_ZK_CEREMONY_KEY_PATH;
  const prevDev = process.env.FTDP_ALLOW_DEV_GROTH16_SRS;
  process.env.NODE_ENV = "production";
  delete process.env.FTDP_ZK_CEREMONY_KEY_PATH;
  delete process.env.FTDP_ALLOW_DEV_GROTH16_SRS;
  try {
    assert.throws(() => getFtdpGroth16Keypair(), /FTDP_ZK_CEREMONY_KEY_PATH is required in production/);
    process.env.FTDP_ALLOW_DEV_GROTH16_SRS = "true";
    const kp = getFtdpGroth16Keypair();
    assert.equal(kp.soundness, "dev-attestation-only");
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevPath === undefined) delete process.env.FTDP_ZK_CEREMONY_KEY_PATH;
    else process.env.FTDP_ZK_CEREMONY_KEY_PATH = prevPath;
    if (prevDev === undefined) delete process.env.FTDP_ALLOW_DEV_GROTH16_SRS;
    else process.env.FTDP_ALLOW_DEV_GROTH16_SRS = prevDev;
  }
});
