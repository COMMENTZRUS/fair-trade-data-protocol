import crypto from "crypto";
import fs from "fs";
import { bls12_381 } from "@noble/curves/bls12-381";
import {
  computeRisc0ReceiptClaim,
  Groth16G1Coords,
  Groth16G2Coords,
  Groth16Proof,
  Groth16VerifyingKey,
  isValidSplitClaim128Bit,
  resolvePinnedImageId,
  RISC0_GROTH16_SELECTOR,
  StoredRisc0Receipt,
  verifyGroth16PairingProof,
} from "./risc0Verifier";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";
import {
  buildLightNodeWitnessBundle,
  buildPublicEpochReceiptPayload,
  computeLiveUnionJournal,
} from "./passport";
import { buildPublicRevocationRootArtifact, getConsentRevocationSummary } from "./forceRevoke";
import { computeVerifyingKeyDigest, isSolanaAnchorConfigured, publishSolanaEpochAnchor } from "./solanaAnchor";

const Fr = bls12_381.fields.Fr;
const R = Fr.ORDER;
const G1 = bls12_381.G1.ProjectivePoint;
const G2 = bls12_381.G2.ProjectivePoint;

function modR(n: bigint): bigint {
  return ((n % R) + R) % R;
}

function mulR(a: bigint, b: bigint): bigint {
  return modR(modR(a) * modR(b));
}

function addR(a: bigint, b: bigint): bigint {
  return modR(modR(a) + modR(b));
}

function subR(a: bigint, b: bigint): bigint {
  return modR(modR(a) - modR(b));
}

function invR(a: bigint): bigint {
  return Fr.inv(modR(a));
}

function hashToScalar(domain: string, seed: string): bigint {
  const digest = crypto.createHash("sha256").update(`${domain}:${seed}`, "utf8").digest("hex");
  const v = modR(BigInt(`0x${digest}`));
  return v === 0n ? 1n : v;
}

function randomScalar(): bigint {
  const buf = crypto.randomBytes(32);
  const v = modR(BigInt(`0x${buf.toString("hex")}`));
  return v === 0n ? 1n : v;
}

function g1ToCoords(pt: InstanceType<typeof G1>): Groth16G1Coords {
  const a = pt.toAffine();
  return { x: `0x${a.x.toString(16)}`, y: `0x${a.y.toString(16)}` };
}

function g2ToCoords(pt: InstanceType<typeof G2>): Groth16G2Coords {
  const a = pt.toAffine();
  return {
    x: [`0x${a.x.c0.toString(16)}`, `0x${a.x.c1.toString(16)}`],
    y: [`0x${a.y.c0.toString(16)}`, `0x${a.y.c1.toString(16)}`],
  };
}

function mulG1(s: bigint): InstanceType<typeof G1> {
  const m = modR(s);
  return m === 0n ? G1.ZERO : G1.BASE.multiply(m);
}

function mulG2(s: bigint): InstanceType<typeof G2> {
  const m = modR(s);
  return m === 0n ? G2.ZERO : G2.BASE.multiply(m);
}

/**
 * FTDP Epoch Integrity R1CS Circuit (BLS12-381 Groth16 QAP — 5 variables, 2 constraints):
 *
 * Public wires:
 *   w0 = 1
 *   w1 = c0 (upper 128 bits of official RISC Zero ReceiptClaim digest)
 *   w2 = c1 (lower 128 bits of official RISC Zero ReceiptClaim digest)
 *   w3 = claimProd = (c0 * c1) mod r
 *
 * Private witness wire:
 *   w4 = piiFields (enforced == 0 by Constraint 2)
 *
 * All union state (`consentRoot`, `schemaHash`, `shareWeightsRoot`, `consentRevocationRoot`,
 * `revokedExcludedCount`, `signalCount`, `piiFields: 0`) is canonically committed inside
 * `journalDigest -> claimDigest -> (c0, c1)` (no unconstrained dummy wire).
 *
 * Constraints (vanishing polynomial t(x) = (x - 1)(x - 2)):
 *   1 (x = 1): w1 * w2 = w3                   (quadratically binds RISC Zero claim digest)
 *   2 (x = 2): w0 * w4 = 0                    (strictly enforces piiFields == 0 with no witness bypass)
 */
export type Groth16SrsMode = "ceremony" | "operator-seeded" | "deterministic-dev-default";
export type Groth16SoundnessLevel = "ceremony-groth16" | "dev-attestation-only";

export interface FtdpGroth16Keypair {
  circuitId: string;
  curve: "bls12-381";
  srsMode: Groth16SrsMode;
  soundness: Groth16SoundnessLevel;
  transcriptHash?: string;
  contributorCount?: number;
  vk: Groth16VerifyingKey;
  pk: {
    alphaG1: InstanceType<typeof G1>;
    betaG1: InstanceType<typeof G1>;
    betaG2: InstanceType<typeof G2>;
    deltaG1: InstanceType<typeof G1>;
    deltaG2: InstanceType<typeof G2>;
    uG1: InstanceType<typeof G1>[];
    vG1: InstanceType<typeof G1>[];
    vG2: InstanceType<typeof G2>[];
    lG1: InstanceType<typeof G1>[]; // private wire [w4]
    hG1: InstanceType<typeof G1>;
  };
}

let cachedKeypair: FtdpGroth16Keypair | null = null;
let cachedCacheKey = "";
let warnedDefaultSeed = false;

function coordsToG1(c: Groth16G1Coords, allowZero = false): InstanceType<typeof G1> {
  const x = BigInt(c.x);
  const y = BigInt(c.y);
  if (x === 0n && y === 0n) {
    if (!allowZero) throw new Error("Unexpected point at infinity in G1 ceremony element");
    return G1.ZERO;
  }
  const pt = G1.fromAffine({ x, y });
  pt.assertValidity();
  return pt;
}

function coordsToG2(c: Groth16G2Coords, allowZero = false): InstanceType<typeof G2> {
  const x0 = BigInt(c.x[0]);
  const x1 = BigInt(c.x[1]);
  const y0 = BigInt(c.y[0]);
  const y1 = BigInt(c.y[1]);
  if (x0 === 0n && x1 === 0n && y0 === 0n && y1 === 0n) {
    if (!allowZero) throw new Error("Unexpected point at infinity in G2 ceremony element");
    return G2.ZERO;
  }
  const pt = G2.fromAffine({
    x: { c0: x0, c1: x1 },
    y: { c0: y0, c1: y1 },
  });
  pt.assertValidity();
  return pt;
}

const EXPECTED_CIRCUIT_ID = "ftdp-risc0-claim-zero-pii-v2";

function isProductionZkEnv(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.FTDP_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT)
  );
}

function resolveMinCeremonyContributors(): number {
  const raw = (process.env.FTDP_ZK_MIN_CONTRIBUTORS || "").trim();
  if (!raw) return 2;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid FTDP_ZK_MIN_CONTRIBUTORS "${raw}" (expected positive integer)`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid FTDP_ZK_MIN_CONTRIBUTORS "${raw}" (expected integer >= 1)`);
  }
  return parsed;
}

function loadCeremonyKeypairFromFile(
  filePath: string,
  strictCeremony = false,
  minContributors = 2
): FtdpGroth16Keypair {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    circuitId?: string;
    srsMode?: string;
    vkDigest?: string;
    transcriptHash?: string;
    contributorCount?: number;
    vk: Groth16VerifyingKey;
    pk: {
      alphaG1: Groth16G1Coords;
      betaG1: Groth16G1Coords;
      betaG2: Groth16G2Coords;
      deltaG1: Groth16G1Coords;
      deltaG2: Groth16G2Coords;
      uG1: Groth16G1Coords[];
      vG1: Groth16G1Coords[];
      vG2: Groth16G2Coords[];
      lG1: Groth16G1Coords[];
      hG1: Groth16G1Coords;
    };
  };
  if (!raw || typeof raw !== "object" || !raw.vk || !raw.pk || !Array.isArray(raw.vk.ic) || raw.vk.ic.length !== 4) {
    throw new Error("Invalid ceremony keypair file: expected vk.ic length 4 and pk group elements");
  }
  if (!raw.vk.curve) {
    throw new Error("Invalid ceremony keypair file: missing vk.curve (expected \"bls12-381\")");
  }
  if (raw.vk.curve !== "bls12-381") {
    throw new Error(`Invalid ceremony keypair curve "${String(raw.vk.curve)}" (expected "bls12-381")`);
  }
  if (raw.circuitId !== undefined && raw.circuitId !== EXPECTED_CIRCUIT_ID) {
    throw new Error(
      `Invalid ceremony keypair circuitId "${String(raw.circuitId)}" (expected "${EXPECTED_CIRCUIT_ID}")`
    );
  }
  if (strictCeremony && raw.circuitId !== EXPECTED_CIRCUIT_ID) {
    throw new Error(
      `Strict ceremony mode requires circuitId="${EXPECTED_CIRCUIT_ID}" in ceremony keypair file`
    );
  }
  if (raw.srsMode !== undefined && raw.srsMode !== "ceremony") {
    throw new Error(`Invalid ceremony keypair srsMode "${String(raw.srsMode)}" (expected "ceremony")`);
  }
  if (strictCeremony && raw.srsMode !== "ceremony") {
    throw new Error("Strict ceremony mode requires srsMode=\"ceremony\" in ceremony keypair file");
  }
  if (
    !Array.isArray(raw.pk.uG1) || raw.pk.uG1.length !== 5 ||
    !Array.isArray(raw.pk.vG1) || raw.pk.vG1.length !== 5 ||
    !Array.isArray(raw.pk.vG2) || raw.pk.vG2.length !== 5 ||
    !Array.isArray(raw.pk.lG1) || raw.pk.lG1.length !== 1
  ) {
    throw new Error(
      "Invalid ceremony keypair file: expected pk vector lengths uG1=5, vG1=5, vG2=5, lG1=1"
    );
  }

  let transcriptHash: string | undefined;
  if (raw.transcriptHash !== undefined) {
    if (typeof raw.transcriptHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(raw.transcriptHash.trim())) {
      throw new Error("Invalid ceremony keypair transcriptHash (expected 0x-prefixed 32-byte hex digest)");
    }
    transcriptHash = raw.transcriptHash.trim().toLowerCase();
  } else if (strictCeremony) {
    throw new Error("Strict ceremony mode requires transcriptHash in ceremony keypair file");
  }

  let contributorCount: number | undefined;
  if (raw.contributorCount !== undefined) {
    if (
      typeof raw.contributorCount !== "number" ||
      !Number.isInteger(raw.contributorCount) ||
      raw.contributorCount < 1
    ) {
      throw new Error("Invalid ceremony keypair contributorCount (expected positive integer)");
    }
    contributorCount = raw.contributorCount;
  }
  if (strictCeremony && (contributorCount === undefined || contributorCount < minContributors)) {
    throw new Error(
      `Strict ceremony mode requires contributorCount >= ${minContributors}; got ${contributorCount ?? "missing"}`
    );
  }

  // Validate VK group elements are valid non-infinity curve points before computing/verifying digest
  coordsToG1(raw.vk.alpha, false);
  coordsToG2(raw.vk.beta, false);
  coordsToG2(raw.vk.gamma, false);
  coordsToG2(raw.vk.delta, false);
  for (const pt of raw.vk.ic) {
    coordsToG1(pt, false);
  }

  const computedVkDigest = computeVerifyingKeyDigest(raw.vk).toLowerCase();
  if (raw.vkDigest !== undefined) {
    if (typeof raw.vkDigest !== "string" || raw.vkDigest.trim().toLowerCase() !== computedVkDigest) {
      throw new Error("Invalid ceremony keypair vkDigest (does not match computed verifying key digest)");
    }
  } else if (strictCeremony) {
    throw new Error("Strict ceremony mode requires vkDigest in ceremony keypair file");
  }

  return {
    circuitId: EXPECTED_CIRCUIT_ID,
    curve: "bls12-381",
    srsMode: "ceremony",
    soundness: "ceremony-groth16",
    ...(transcriptHash ? { transcriptHash } : {}),
    ...(contributorCount !== undefined ? { contributorCount } : {}),
    vk: raw.vk,
    pk: {
      alphaG1: coordsToG1(raw.pk.alphaG1),
      betaG1: coordsToG1(raw.pk.betaG1),
      betaG2: coordsToG2(raw.pk.betaG2),
      deltaG1: coordsToG1(raw.pk.deltaG1),
      deltaG2: coordsToG2(raw.pk.deltaG2),
      uG1: raw.pk.uG1.map((pt) => coordsToG1(pt, true)),
      vG1: raw.pk.vG1.map((pt) => coordsToG1(pt, true)),
      vG2: raw.pk.vG2.map((pt) => coordsToG2(pt, true)),
      lG1: raw.pk.lG1.map((pt) => coordsToG1(pt, false)),
      hG1: coordsToG1(raw.pk.hG1, false),
    },
  };
}

export function getFtdpGroth16Keypair(seedOverride?: string): FtdpGroth16Keypair {
  const strictCeremony = !seedOverride && process.env.FTDP_ZK_STRICT_CEREMONY === "true";
  const ceremonyPath = !seedOverride ? (process.env.FTDP_ZK_CEREMONY_KEY_PATH || "").trim() : "";
  if (ceremonyPath) {
    const minContributors = resolveMinCeremonyContributors();
    const stat = fs.statSync(ceremonyPath);
    const key = `ceremony:${ceremonyPath}:${stat.mtimeMs}:${stat.size}:${strictCeremony}:${minContributors}`;
    if (cachedKeypair && cachedCacheKey === key) return cachedKeypair;
    const kp = loadCeremonyKeypairFromFile(ceremonyPath, strictCeremony, minContributors);
    cachedKeypair = kp;
    cachedCacheKey = key;
    return kp;
  }

  const envSeed = (process.env.FTDP_ZK_SRS_SEED || process.env.FTDP_GROTH16_SEED || "").trim();
  const srsMode: Groth16SrsMode = seedOverride || envSeed ? "operator-seeded" : "deterministic-dev-default";
  const soundness: Groth16SoundnessLevel = "dev-attestation-only";

  // Fail closed when operator enforces strict ceremony keypair or disallows dev default seed
  if (strictCeremony) {
    throw new Error(
      "FTDP_ZK_STRICT_CEREMONY=true requires FTDP_ZK_CEREMONY_KEY_PATH pointing to a trapdoor-free ceremony keypair"
    );
  }
  if (!seedOverride && !envSeed && process.env.FTDP_ZK_DISALLOW_DEV_DEFAULT === "true") {
    throw new Error(
      "FTDP_ZK_DISALLOW_DEV_DEFAULT=true forbids the public deterministic dev default SRS seed; configure FTDP_ZK_CEREMONY_KEY_PATH"
    );
  }

  const isProduction = isProductionZkEnv();
  const optedInDevSrs = process.env.FTDP_ALLOW_DEV_GROTH16_SRS === "true";
  if (!seedOverride && isProduction && !optedInDevSrs) {
    throw new Error(
      "FTDP_ZK_CEREMONY_KEY_PATH is required in production (refusing public deterministic dev SRS seed; set FTDP_ALLOW_DEV_GROTH16_SRS=true only to explicitly acknowledge dev-attestation-only mode)"
    );
  }
  if (!seedOverride && isProduction && !warnedDefaultSeed) {
    warnedDefaultSeed = true;
    console.error(
      `[FTDP ZK] CRITICAL: FTDP_ZK_CEREMONY_KEY_PATH is not set in production (FTDP_ALLOW_DEV_GROTH16_SRS=true opt-in active)! Running with srsMode=${srsMode} (soundness=dev-attestation-only; R1CS binds claimDigest c0*c1=claimProd & piiFields=0 only, not full STARK trace). Set FTDP_ZK_CEREMONY_KEY_PATH + FTDP_ZK_STRICT_CEREMONY=true for ceremony-grade soundness.`
    );
  }
  const seed = (seedOverride || envSeed || "ftdp:bls12-381:groth16:epoch-v2:fairtradedata.org").trim();
  const cacheKey = `seed:${srsMode}:${seed}`;
  if (cachedKeypair && cachedCacheKey === cacheKey) {
    return cachedKeypair;
  }

  const alpha = hashToScalar("alpha", seed);
  const beta = hashToScalar("beta", seed);
  const gamma = hashToScalar("gamma", seed);
  const delta = hashToScalar("delta", seed);
  let tau = hashToScalar("tau", seed);
  if (tau === 1n || tau === 2n) tau = addR(tau, 3n);

  // Lagrange basis at tau: L1(tau) = 2 - tau, L2(tau) = tau - 1
  const L1 = subR(2n, tau);
  const L2 = subR(tau, 1n);
  const tTau = mulR(subR(tau, 1n), subR(tau, 2n));

  // Wire evaluations [w0..w4] at tau (no unconstrained dummy wire w5):
  // Constraint 1 (x=1): w1 * w2 = w3
  // Constraint 2 (x=2): 1 * w4 = 0
  const u = [L2, L1, 0n, 0n, 0n];
  const v = [0n, 0n, L1, 0n, L2];
  const w = [0n, 0n, 0n, L1, 0n];

  const invGamma = invR(gamma);
  const invDelta = invR(delta);

  // Public IC[0..3]
  const ic: Groth16G1Coords[] = [];
  for (let i = 0; i <= 3; i++) {
    const num = addR(addR(mulR(beta, u[i]), mulR(alpha, v[i])), w[i]);
    ic.push(g1ToCoords(mulG1(mulR(num, invGamma))));
  }

  // Private L term for wire 4 (piiFields)
  const lG1: InstanceType<typeof G1>[] = [
    mulG1(mulR(addR(addR(mulR(beta, u[4]), mulR(alpha, v[4])), w[4]), invDelta)),
  ];

  const keypair: FtdpGroth16Keypair = {
    circuitId: "ftdp-risc0-claim-zero-pii-v2",
    curve: "bls12-381",
    srsMode,
    soundness,
    vk: {
      curve: "bls12-381",
      alpha: g1ToCoords(mulG1(alpha)),
      beta: g2ToCoords(mulG2(beta)),
      gamma: g2ToCoords(mulG2(gamma)),
      delta: g2ToCoords(mulG2(delta)),
      ic,
    },
    pk: {
      alphaG1: mulG1(alpha),
      betaG1: mulG1(beta),
      betaG2: mulG2(beta),
      deltaG1: mulG1(delta),
      deltaG2: mulG2(delta),
      uG1: u.map((val) => mulG1(val)),
      vG1: v.map((val) => mulG1(val)),
      vG2: v.map((val) => mulG2(val)),
      lG1,
      hG1: mulG1(mulR(tTau, invDelta)),
    },
  };

  cachedKeypair = keypair;
  cachedCacheKey = cacheKey;
  return keypair;
}

export interface GeneratedGroth16Proof {
  proof: Groth16Proof;
  publicInputs: string[]; // [c0, c1, claimProd]
  proofBytesHex: string; // 4-byte selector + 192-byte compressed BLS12-381 Groth16 proof (196 bytes)
  proofByteLength: number;
  provingTimeMs: number;
  soundness: Groth16SoundnessLevel;
}

/**
 * Generates a real zero-knowledge BLS12-381 Groth16 proof for a RISC Zero ReceiptClaim
 * enforcing `piiFields === 0` and quadratic claim binding (`c0 * c1 == claimProd`).
 */
export function proveFtdpEpochGroth16(params: {
  splitClaim: [string, string];
  piiFields: number;
  /** @deprecated Unused; retained temporarily for caller backwards compatibility. */
  epochSaltHex?: string;
  keypair?: FtdpGroth16Keypair;
}): GeneratedGroth16Proof {
  const started = Date.now();
  if (params.piiFields !== 0) {
    throw new Error("Groth16 circuit constraint violated: piiFields must equal 0");
  }

  const kp = params.keypair || getFtdpGroth16Keypair();
  const c0 = modR(BigInt(params.splitClaim[0]));
  const c1 = modR(BigInt(params.splitClaim[1]));
  const claimProd = mulR(c0, c1);
  if (!isValidSplitClaim128Bit([c0, c1, claimProd])) {
    throw new Error("Groth16 circuit constraint violated: splitClaim elements must fit in 128 bits");
  }
  const piiScalar = modR(BigInt(params.piiFields));
  const wires = [1n, c0, c1, claimProd, piiScalar];

  // Exact QAP quotient scalar h0 for A(x)B(x) - C(x) = h0 * (x - 1)(x - 2)
  // Leading coeff of A(x) is (1 - c0); leading coeff of B(x) is (piiScalar - c1)
  const h0 = mulR(subR(1n, c0), subR(piiScalar, c1));

  // Zero-knowledge blinding scalars
  const rBlind = randomScalar();
  const sBlind = randomScalar();

  // A = alpha*G1 + sum(a_i * u_i(tau)*G1) + rBlind * delta*G1
  let pA = kp.pk.alphaG1.add(kp.pk.deltaG1.multiply(rBlind));
  for (let i = 0; i < wires.length; i++) {
    if (wires[i] !== 0n && kp.pk.uG1[i] && !kp.pk.uG1[i].equals(G1.ZERO)) {
      pA = pA.add(kp.pk.uG1[i].multiply(wires[i]));
    }
  }

  // B = beta*G2 + sum(a_i * v_i(tau)*G2) + sBlind * delta*G2
  let pB = kp.pk.betaG2.add(kp.pk.deltaG2.multiply(sBlind));
  // B1 = beta*G1 + sum(a_i * v_i(tau)*G1) + sBlind * delta*G1
  let pB1 = kp.pk.betaG1.add(kp.pk.deltaG1.multiply(sBlind));
  for (let i = 0; i < wires.length; i++) {
    if (wires[i] !== 0n && kp.pk.vG2[i] && !kp.pk.vG2[i].equals(G2.ZERO)) {
      pB = pB.add(kp.pk.vG2[i].multiply(wires[i]));
      pB1 = pB1.add(kp.pk.vG1[i].multiply(wires[i]));
    }
  }

  // C = a_4 * l_0 + h0 * hG1 + sBlind * A + rBlind * B1 - (rBlind * sBlind) * delta*G1
  let pC = G1.ZERO;
  if (wires[4] !== 0n && kp.pk.lG1[0] && !kp.pk.lG1[0].equals(G1.ZERO)) {
    pC = pC.add(kp.pk.lG1[0].multiply(wires[4]));
  }
  if (h0 !== 0n) {
    pC = pC.add(kp.pk.hG1.multiply(h0));
  }
  pC = pC.add(pA.multiply(sBlind));
  pC = pC.add(pB1.multiply(rBlind));
  const rsDelta = kp.pk.deltaG1.multiply(mulR(rBlind, sBlind));
  pC = pC.add(rsDelta.negate());

  const proof: Groth16Proof = {
    a: g1ToCoords(pA),
    b: g2ToCoords(pB),
    c: g1ToCoords(pC),
  };

  // Serialize to compact 196-byte seal: 4-byte RISC Zero selector + 48B G1(A) + 96B G2(B) + 48B G1(C)
  const selectorBytes = Buffer.from(RISC0_GROTH16_SELECTOR.replace(/^0x/i, ""), "hex");
  const compressed = Buffer.concat([
    selectorBytes,
    Buffer.from(pA.toRawBytes(true)),
    Buffer.from(pB.toRawBytes(true)),
    Buffer.from(pC.toRawBytes(true)),
  ]);

  return {
    proof,
    publicInputs: [`0x${c0.toString(16)}`, `0x${c1.toString(16)}`, `0x${claimProd.toString(16)}`],
    proofBytesHex: `0x${compressed.toString("hex")}`,
    proofByteLength: compressed.length,
    provingTimeMs: Math.max(1, Date.now() - started),
    soundness: kp.soundness,
  };
}

/**
 * Self-hosted Railway Epoch Prover: proves every active Data Union with a real
 * BLS12-381 Groth16 SNARK over its live RISC Zero `ReceiptClaim` digest, verifies
 * the pairing equation before storing, and preserves any attached RISC Zero STARK receipt.
 */
export function proveAllUnionsEpochGroth16(params: {
  store: FtdpStore;
  nowSec: number;
  force?: boolean;
}): {
  provedCount: number;
  skippedCount: number;
  totalUnions: number;
  totalTimeMs: number;
  results: Array<{
    unionId: string;
    claimDigest: string;
    proofMode: StoredRisc0Receipt["proofMode"];
    proofByteLength: number;
    provingTimeMs: number;
    status: "proved" | "up_to_date";
  }>;
} {
  const { store, nowSec, force = false } = params;
  const started = Date.now();
  const ag = ensureAgenticState(store);
  if (!ag.zkReceipts) ag.zkReceipts = {};

  const kp = getFtdpGroth16Keypair();
  const pinnedImageId = resolvePinnedImageId();

  let provedCount = 0;
  let skippedCount = 0;
  const results: Array<{
    unionId: string;
    claimDigest: string;
    proofMode: StoredRisc0Receipt["proofMode"];
    proofByteLength: number;
    provingTimeMs: number;
    status: "proved" | "up_to_date";
  }> = [];

  const profiles = Object.values(ag.unionCatalog).sort((a, b) => a.id.localeCompare(b.id));
  for (const profile of profiles) {
    const existing = ag.zkReceipts[profile.id];
    const live = computeLiveUnionJournal(store, profile);
    const currentClaim = computeRisc0ReceiptClaim({
      imageId: pinnedImageId,
      journalDigest: live.journalDigest,
    });
    const expectedPubBigInts = [
      modR(BigInt(currentClaim.splitClaim[0])),
      modR(BigInt(currentClaim.splitClaim[1])),
      mulR(modR(BigInt(currentClaim.splitClaim[0])), modR(BigInt(currentClaim.splitClaim[1]))),
    ];

    let existingValidUnderCurrentVk = false;
    if (
      !force &&
      existing &&
      existing.groth16Verified &&
      existing.srsMode === kp.srsMode &&
      existing.soundness === kp.soundness &&
      existing.claimDigest.toLowerCase() === currentClaim.claimDigest.toLowerCase() &&
      existing.groth16Proof &&
      Array.isArray(existing.groth16PublicInputs) &&
      existing.groth16PublicInputs.length === 3
    ) {
      try {
        const parsedPub = existing.groth16PublicInputs.map((v) => BigInt(v));
        const pubMatch =
          parsedPub[0] === expectedPubBigInts[0] &&
          parsedPub[1] === expectedPubBigInts[1] &&
          parsedPub[2] === expectedPubBigInts[2] &&
          isValidSplitClaim128Bit(parsedPub);
        if (pubMatch) {
          existingValidUnderCurrentVk = verifyGroth16PairingProof({
            vk: kp.vk,
            proof: existing.groth16Proof,
            publicInputs: parsedPub,
          }).valid;
        }
      } catch {
        existingValidUnderCurrentVk = false;
      }
    }

    if (existingValidUnderCurrentVk) {
      skippedCount += 1;
      results.push({
        unionId: profile.id,
        claimDigest: existing!.claimDigest,
        proofMode: existing!.proofMode,
        proofByteLength: existing!.proofByteLength || 196,
        provingTimeMs: 0,
        status: "up_to_date",
      });
      continue;
    }

    const generated = proveFtdpEpochGroth16({
      splitClaim: currentClaim.splitClaim,
      piiFields: 0,
      keypair: kp,
    });

    // Self-verify via full BLS12-381 bilinear pairing check before persisting
    const check = verifyGroth16PairingProof({
      vk: kp.vk,
      proof: generated.proof,
      publicInputs: generated.publicInputs.map((v) => BigInt(v)),
    });
    if (!check.valid) {
      throw new Error(`Internal Groth16 self-verification failed for ${profile.id}: ${check.reason}`);
    }

    // Only preserve STARK attestation if it was genuinely issued for THIS EXACT claimDigest
    const hasStark = Boolean(
      existing?.starkVerified &&
        existing?.starkReceiptHash &&
        existing.claimDigest.toLowerCase() === currentClaim.claimDigest.toLowerCase()
    );
    const nextEpochId = (existing?.epochId || 0) + 1;

    // Note: The BLS12-381 R1CS binds (c0 * c1 == claimProd) & (piiFields == 0) over the RISC Zero claimDigest;
    // it does NOT verify the RISC Zero STARK execution trace unless `starkVerified` is true.
    const stored: StoredRisc0Receipt = {
      unionId: profile.id,
      epochId: nextEpochId,
      imageId: currentClaim.imageId,
      journalDigest: currentClaim.journalDigest,
      outputDigest: currentClaim.outputDigest,
      claimDigest: currentClaim.claimDigest,
      splitClaim: currentClaim.splitClaim,
      proofMode: hasStark ? "hybrid-risc0-stark+groth16" : "risc0-groth16-verified",
      srsMode: kp.srsMode,
      soundness: kp.soundness,
      groth16Verified: true,
      groth16Proof: generated.proof,
      groth16PublicInputs: generated.publicInputs,
      proofBytesHex: generated.proofBytesHex,
      proofByteLength: generated.proofByteLength,
      sealPrefix: RISC0_GROTH16_SELECTOR,
      ...(hasStark
        ? {
            starkVerified: true,
            starkReceiptHash: existing!.starkReceiptHash,
            starkProverHost: existing!.starkProverHost,
          }
        : {}),
      journal: {
        version: "FTDP_RISC0_V1",
        unionId: profile.id,
        epochId: nextEpochId,
        consentRoot: live.consentRoot,
        schemaHash: live.schemaHash,
        shareWeightsRoot: live.shareWeightsRoot,
        consentRevocationRoot: live.consentRevocationRoot,
        revokedExcludedCount: live.revokedExcludedCount,
        totalRecords: live.totalSignals,
        contributorCount: live.contributorCount,
        piiFields: 0,
      },
      verifiedAt: nowSec,
    };

    ag.zkReceipts[profile.id] = stored;
    provedCount += 1;
    results.push({
      unionId: profile.id,
      claimDigest: stored.claimDigest,
      proofMode: stored.proofMode,
      proofByteLength: generated.proofByteLength,
      provingTimeMs: generated.provingTimeMs,
      status: "proved",
    });
  }

  if (provedCount > 0) {
    store.persist();
  }

  return {
    provedCount,
    skippedCount,
    totalUnions: profiles.length,
    totalTimeMs: Math.max(1, Date.now() - started),
    results,
  };
}

/**
 * Background worker that runs inside `ftdp-node` on Railway — automatically proving
 * every Data Union epoch into a real 196-byte BLS12-381 Groth16 SNARK on startup
 * and every interval whenever union state changes (zero Boundless / Bonsai needed).
 */
export class RailwayGroth16EpochWorker {
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly store: FtdpStore) {}

  runOnce(force = false) {
    return proveAllUnionsEpochGroth16({
      store: this.store,
      nowSec: Math.floor(Date.now() / 1000),
      force,
    });
  }

  start(intervalMs = 600_000): void {
    this.stop();
    const maybeAnchorOnSolana = (upgradeMissingArweave = false) => {
      if (!isSolanaAnchorConfigured()) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const bundle = buildLightNodeWitnessBundle(this.store, nowSec);
      const revSummary = getConsentRevocationSummary(this.store);
      const epochReceiptPayload = buildPublicEpochReceiptPayload(bundle, revSummary);
      const revocationRootPayload = buildPublicRevocationRootArtifact(this.store, bundle.networkDigest, nowSec);
      void publishSolanaEpochAnchor({
        store: this.store,
        networkDigest: bundle.networkDigest,
        pinnedImageId: bundle.pinnedImageId,
        groth16VkDigest: bundle.groth16VkDigest,
        unionCount: bundle.unionCount,
        nowSec,
        epochReceiptPayload,
        revocationRootPayload,
        consentRevocationRoot: revSummary.consentRevocationRoot,
        revokedCount: revSummary.revokedCount,
        upgradeMissingArweave,
      })
        .then((res) => {
          if (res.ok && !res.skipped) {
            console.log(
              JSON.stringify({
                level: "info",
                msg: "Solana Mainnet-Beta ZK epoch memo anchored",
                signerMode: res.anchor.signerMode,
                txSignature: res.anchor.txSignature,
                arweaveTxId: res.anchor.arweaveTxId || null,
                networkDigest: res.anchor.networkDigest,
              })
            );
          } else if (!res.ok) {
            console.warn(
              JSON.stringify({
                level: "warn",
                msg: "Solana ZK epoch anchor skipped/failed",
                error: res.error,
              })
            );
          }
        })
        .catch(() => {});
    };

    try {
      const summary = this.runOnce(false);
      console.log(
        JSON.stringify({
          level: "info",
          msg: "RailwayGroth16EpochWorker initial proof cycle complete",
          provedCount: summary.provedCount,
          skippedCount: summary.skippedCount,
          totalUnions: summary.totalUnions,
          totalTimeMs: summary.totalTimeMs,
        })
      );
      // Once on startup, also upgrade an existing Solana-only anchor if Arweave DA is enabled
      maybeAnchorOnSolana(true);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "RailwayGroth16EpochWorker initial proof cycle failed",
          error: err instanceof Error ? err.message : String(err),
        })
      );
      if (process.env.FTDP_ZK_STRICT_CEREMONY === "true") {
        throw err;
      }
    }

    this.timer = setInterval(() => {
      try {
        const summary = this.runOnce(false);
        if (summary.provedCount > 0) {
          console.log(
            JSON.stringify({
              level: "info",
              msg: "RailwayGroth16EpochWorker proved updated Data Union epochs",
              provedCount: summary.provedCount,
              totalTimeMs: summary.totalTimeMs,
            })
          );
          maybeAnchorOnSolana();
        }
      } catch (err) {
        console.error(
          JSON.stringify({
            level: "error",
            msg: "RailwayGroth16EpochWorker cycle failed",
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
