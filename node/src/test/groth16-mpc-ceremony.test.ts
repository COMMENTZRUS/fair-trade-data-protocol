import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFtdpServer } from "../server";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "../agentic/agenticStore";
import { getFtdpGroth16Keypair, proveFtdpEpochGroth16, RailwayGroth16EpochWorker } from "../agentic/groth16Prover";
import { resolvePinnedImageId, verifyGroth16PairingProof } from "../agentic/risc0Verifier";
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

test("Hardening (#176): strict ceremony metadata, genesis/label/z checks, point-at-infinity, FTDP_ENV & worker fail-closed", async () => {
  const scriptPath = path.resolve(__dirname, "../../scripts/groth16-mpc-ceremony.mjs");
  const { bls12_381 } = await import("@noble/curves/bls12-381");
  const crypto = await import("node:crypto");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ftdp-zk-hardening-"));
  const r0 = path.join(tmpDir, "round-0.json");
  const r1 = path.join(tmpDir, "round-1.json");
  const r2 = path.join(tmpDir, "round-2.json");
  const tamperedPath = path.join(tmpDir, "tampered.json");
  const goodKpPath = path.join(tmpDir, "good-kp.json");
  const badKpPath = path.join(tmpDir, "bad-kp.json");

  const runCli = (args: string[]) =>
    execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: path.resolve(__dirname, "../.."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    FTDP_ENV: process.env.FTDP_ENV,
    FTDP_ZK_CEREMONY_KEY_PATH: process.env.FTDP_ZK_CEREMONY_KEY_PATH,
    FTDP_ZK_STRICT_CEREMONY: process.env.FTDP_ZK_STRICT_CEREMONY,
    FTDP_ZK_MIN_CONTRIBUTORS: process.env.FTDP_ZK_MIN_CONTRIBUTORS,
    FTDP_ALLOW_DEV_GROTH16_SRS: process.env.FTDP_ALLOW_DEV_GROTH16_SRS,
    FTDP_RISC0_IMAGE_ID: process.env.FTDP_RISC0_IMAGE_ID,
  };

  try {
    // 1. CLI label validation, invalid --min-contributors, and finalize banner env var
    runCli(["init", "--out", r0]);
    assert.throws(() => runCli(["contribute", "--in", r0, "--out", r1, "--label", "bad|label"]));
    assert.throws(() => runCli(["contribute", "--in", r0, "--out", r1, "--label", "   "]));
    runCli(["contribute", "--in", r0, "--out", r1, "--label", "alice"]);
    assert.throws(() => runCli(["contribute", "--in", r1, "--out", r2, "--label", "alice"]));
    runCli(["contribute", "--in", r1, "--out", r2, "--label", "bob"]);
    assert.throws(() => runCli(["finalize", "--in", r2, "--out", goodKpPath, "--min-contributors", "0"]));
    assert.throws(() => runCli(["finalize", "--in", r2, "--out", goodKpPath, "--min-contributors", "1.5"]));
    const finalizeOut = runCli(["finalize", "--in", r2, "--out", goodKpPath, "--min-contributors", "2"]);
    assert.match(finalizeOut, /FTDP_ZK_CEREMONY_KEY_PATH=/);
    assert.match(finalizeOut, /FTDP_RISC0_IMAGE_ID/);

    // 2. verify rejects non-canonical genesis, roundCount mismatch, and z >= R
    const validT = JSON.parse(fs.readFileSync(r1, "utf8")) as {
      schema: string;
      circuitId: string;
      roundCount: number;
      genesisHash: string;
      transcriptHash: string;
      initialState: Record<string, unknown>;
      state: Record<string, unknown>;
      rounds: Array<{ proofs: { pokAlpha: { z: string } } }>;
    };
    assert.match(runCli(["verify", "--in", r1]), /verified 1 contributor round/);

    const badRoundCount = structuredClone(validT);
    badRoundCount.roundCount = 99;
    fs.writeFileSync(tamperedPath, JSON.stringify(badRoundCount), "utf8");
    assert.throws(() => runCli(["verify", "--in", tamperedPath]));

    const badZ = structuredClone(validT);
    badZ.rounds[0].proofs.pokAlpha.z = `0x${bls12_381.fields.Fr.ORDER.toString(16)}`;
    fs.writeFileSync(tamperedPath, JSON.stringify(badZ), "utf8");
    assert.throws(() => runCli(["verify", "--in", tamperedPath]));

    const spoofedGenesis = JSON.parse(fs.readFileSync(r0, "utf8")) as {
      schema: string;
      circuitId: string;
      genesisHash: string;
      transcriptHash: string;
      initialState: Record<string, unknown>;
      state: Record<string, unknown>;
    };
    const g1Two = bls12_381.G1.ProjectivePoint.BASE.multiply(2n).toAffine();
    spoofedGenesis.initialState.alphaG1 = { x: `0x${g1Two.x.toString(16)}`, y: `0x${g1Two.y.toString(16)}` };
    spoofedGenesis.state = spoofedGenesis.initialState;
    const stable = (o: unknown): string => {
      if (o === null || typeof o !== "object") return JSON.stringify(o);
      if (Array.isArray(o)) return `[${o.map(stable).join(",")}]`;
      const rec = o as Record<string, unknown>;
      return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stable(rec[k])}`).join(",")}}`;
    };
    const fakeHash = `0x${crypto.createHash("sha256").update(stable({ schema: spoofedGenesis.schema, circuitId: spoofedGenesis.circuitId, state: spoofedGenesis.initialState }), "utf8").digest("hex")}`;
    spoofedGenesis.genesisHash = fakeHash;
    spoofedGenesis.transcriptHash = fakeHash;
    fs.writeFileSync(tamperedPath, JSON.stringify(spoofedGenesis), "utf8");
    assert.throws(() => runCli(["verify", "--in", tamperedPath]));

    // 3. Strict ceremony loader rejects missing/bad metadata & respects FTDP_ZK_MIN_CONTRIBUTORS
    const goodKp = JSON.parse(fs.readFileSync(goodKpPath, "utf8")) as Record<string, unknown>;
    process.env.FTDP_ZK_CEREMONY_KEY_PATH = badKpPath;
    process.env.FTDP_ZK_STRICT_CEREMONY = "true";
    delete process.env.FTDP_ZK_MIN_CONTRIBUTORS;

    for (const mutator of [
      (k: Record<string, unknown>) => { delete k.transcriptHash; },
      (k: Record<string, unknown>) => { k.transcriptHash = "not-hex"; },
      (k: Record<string, unknown>) => { k.circuitId = "wrong-circuit"; },
      (k: Record<string, unknown>) => { k.srsMode = "operator-seeded"; },
      (k: Record<string, unknown>) => { k.vkDigest = `0x${"00".repeat(32)}`; },
      (k: Record<string, unknown>) => { k.contributorCount = 1; },
    ]) {
      const copy = structuredClone(goodKp);
      mutator(copy);
      fs.writeFileSync(badKpPath, JSON.stringify(copy), "utf8");
      assert.throws(() => getFtdpGroth16Keypair());
    }

    fs.writeFileSync(badKpPath, JSON.stringify(goodKp), "utf8");
    process.env.FTDP_ZK_MIN_CONTRIBUTORS = "3";
    assert.throws(() => getFtdpGroth16Keypair(), /contributorCount >= 3/);
    process.env.FTDP_ZK_MIN_CONTRIBUTORS = "2";
    assert.equal(getFtdpGroth16Keypair().contributorCount, 2);

    // 4. verifyGroth16PairingProof rejects (0,0) infinity on proof & unused vk.ic slot (scalar === 0n)
    const kp = getFtdpGroth16Keypair();
    const proved = proveFtdpEpochGroth16({
      splitClaim: [`0x${"0".repeat(32)}`, `0x${"1".repeat(32)}`],
      piiFields: 0,
      keypair: kp,
    });
    const zeroG1 = { x: "0x0", y: "0x0" };
    assert.equal(
      verifyGroth16PairingProof({
        vk: kp.vk,
        proof: { ...proved.proof, a: zeroG1 },
        publicInputs: proved.publicInputs.map((v) => BigInt(v)),
      }).valid,
      false
    );
    const badVkIc = structuredClone(kp.vk);
    badVkIc.ic[1] = zeroG1; // corresponds to publicInputs[0] === 0n
    assert.equal(
      verifyGroth16PairingProof({
        vk: badVkIc,
        proof: proved.proof,
        publicInputs: proved.publicInputs.map((v) => BigInt(v)),
      }).valid,
      false
    );

    // 5. FTDP_ENV=production fails closed on both getFtdpGroth16Keypair & resolvePinnedImageId
    delete process.env.NODE_ENV;
    delete process.env.FTDP_ZK_CEREMONY_KEY_PATH;
    delete process.env.FTDP_ZK_STRICT_CEREMONY;
    delete process.env.FTDP_ALLOW_DEV_GROTH16_SRS;
    delete process.env.FTDP_RISC0_IMAGE_ID;
    process.env.FTDP_ENV = "production";
    assert.throws(() => getFtdpGroth16Keypair(), /FTDP_ZK_CEREMONY_KEY_PATH is required in production/);
    assert.throws(() => resolvePinnedImageId(), /FTDP_RISC0_IMAGE_ID must be set/);

    // 6. RailwayGroth16EpochWorker.start() throws under FTDP_ZK_STRICT_CEREMONY=true when file missing
    delete process.env.FTDP_ENV;
    process.env.FTDP_ZK_STRICT_CEREMONY = "true";
    process.env.FTDP_ZK_CEREMONY_KEY_PATH = path.join(tmpDir, "missing.json");
    const store = new FtdpStore();
    ensureAgenticState(store);
    const worker = new RailwayGroth16EpochWorker(store);
    assert.throws(() => worker.start(600_000));
    worker.stop();
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
