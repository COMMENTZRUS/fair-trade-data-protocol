import crypto from "crypto";
import { bls12_381 } from "@noble/curves/bls12-381";

export const RISC0_CLAIM_SPEC = "risc0.ReceiptClaim/v1.2";
export const RISC0_GROTH16_SELECTOR = "0x2f34b762"; // RISC Zero v3.2.0 Groth16 verifier selector (GHSA-q269-jqj2-29mg)

export const DEFAULT_FTDP_RISC0_IMAGE_ID = `0x${crypto
  .createHash("sha256")
  .update("ftdp:risc0:guest:ftdp-union-guest:v1", "utf8")
  .digest("hex")}`;

let warnedFallbackImageIdInProd = false;

export function resolvePinnedImageId(opts?: { strict?: boolean }): string {
  const envRaw = (process.env.FTDP_RISC0_IMAGE_ID || "").trim().toLowerCase();
  if (/^0x[0-9a-f]{64}$/.test(envRaw)) return envRaw;

  const isProd =
    process.env.NODE_ENV === "production" ||
    process.env.FTDP_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);
  const allowDevFallback = process.env.FTDP_ALLOW_DEV_GROTH16_SRS === "true";
  const strictCeremony = process.env.FTDP_ZK_STRICT_CEREMONY === "true";
  const mustFailClosed =
    opts?.strict === true ||
    strictCeremony ||
    (isProd && (envRaw.length > 0 || (!allowDevFallback && opts?.strict !== false)));

  if (mustFailClosed) {
    throw new Error(
      envRaw.length > 0
        ? "FTDP_RISC0_IMAGE_ID is malformed (expected 0x-prefixed 32-byte hex digest)"
        : "FTDP_RISC0_IMAGE_ID must be set to a 0x-prefixed 32-byte hex digest in production (set FTDP_ALLOW_DEV_GROTH16_SRS=true only for dev-attestation mode)"
    );
  }
  if (isProd && !warnedFallbackImageIdInProd) {
    warnedFallbackImageIdInProd = true;
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "FTDP_RISC0_IMAGE_ID is unset in production (FTDP_ALLOW_DEV_GROTH16_SRS=true); using placeholder dev-attestation imageId.",
      })
    );
  }
  return DEFAULT_FTDP_RISC0_IMAGE_ID;
}

const ZERO32 = Buffer.alloc(32, 0);

function hexToBuf32(hex: string): Buffer {
  const clean = hex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error(`Expected 32-byte hex digest, got "${hex.slice(0, 24)}"`);
  }
  return Buffer.from(clean, "hex");
}

function bufToHex(buf: Buffer): string {
  return `0x${buf.toString("hex")}`;
}

function sha256Bytes(parts: Buffer[]): Buffer {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

/**
 * Official RISC Zero `tagged_struct(tag, down, data)` SHA-256 commitment:
 *   SHA-256(SHA-256(tag) || down[0] || ... || down[k-1] || data || u16_le(down.length))
 */
export function risc0TaggedStruct(tag: string, down: Buffer[], data: Buffer = Buffer.alloc(0)): Buffer {
  const tagDigest = crypto.createHash("sha256").update(tag, "utf8").digest();
  const downLenLe = Buffer.alloc(2);
  downLenLe.writeUInt16LE(down.length, 0);
  return sha256Bytes([tagDigest, ...down, data, downLenLe]);
}

/**
 * Official RISC Zero zero-initialized post-execution SystemState digest:
 *   tagged_struct("risc0.SystemState", [ZERO32], u32_le(0))
 */
export function risc0ZeroSystemStateDigest(): Buffer {
  const pcZero = Buffer.alloc(4, 0);
  return risc0TaggedStruct("risc0.SystemState", [ZERO32], pcZero);
}

/**
 * Computes the official RISC Zero `risc0.Output` digest from a journal digest
 * (with zero assumptions digest for standalone receipts).
 */
export function computeRisc0OutputDigest(journalDigestHex: string, assumptionsDigestHex?: string): string {
  const journalBuf = hexToBuf32(journalDigestHex);
  const assumptionsBuf = assumptionsDigestHex ? hexToBuf32(assumptionsDigestHex) : ZERO32;
  return bufToHex(risc0TaggedStruct("risc0.Output", [journalBuf, assumptionsBuf]));
}

/**
 * Computes the official RISC Zero `risc0.ReceiptClaim` digest for a normally halted execution
 * (`exitCode = (Halted, 0)`, `input = ZERO32`, `post = SystemState(0)`).
 */
export function computeRisc0ReceiptClaim(params: {
  imageId: string;
  journalDigest: string;
  assumptionsDigest?: string;
}): {
  imageId: string;
  journalDigest: string;
  outputDigest: string;
  claimDigest: string;
  splitClaim: [string, string];
} {
  const imageIdBuf = hexToBuf32(params.imageId);
  const postStateBuf = risc0ZeroSystemStateDigest();
  const outputDigest = computeRisc0OutputDigest(params.journalDigest, params.assumptionsDigest);
  const outputBuf = hexToBuf32(outputDigest);

  // risc0.ReceiptClaim: down = [input(ZERO32), pre(imageId), post(SystemState(0)), output], data = [exit_sys(0), exit_user(0)]
  const exitCodes = Buffer.alloc(8, 0); // u32_le(0) || u32_le(0)
  const claimBuf = risc0TaggedStruct("risc0.ReceiptClaim", [ZERO32, imageIdBuf, postStateBuf, outputBuf], exitCodes);
  const claimDigest = bufToHex(claimBuf);

  // Split 256-bit claimDigest into two 128-bit BLS12-381 scalar field elements (Fr.ORDER)
  const c0 = `0x${claimBuf.subarray(0, 16).toString("hex")}`;
  const c1 = `0x${claimBuf.subarray(16, 32).toString("hex")}`;

  return {
    imageId: bufToHex(imageIdBuf),
    journalDigest: bufToHex(hexToBuf32(params.journalDigest)),
    outputDigest,
    claimDigest,
    splitClaim: [c0, c1],
  };
}

export interface Groth16G1Coords {
  x: string;
  y: string;
}

export interface Groth16G2Coords {
  x: [string, string]; // [c0, c1]
  y: [string, string]; // [c0, c1]
}

export interface Groth16VerifyingKey {
  curve?: "bls12-381";
  alpha: Groth16G1Coords;
  beta: Groth16G2Coords;
  gamma: Groth16G2Coords;
  delta: Groth16G2Coords;
  ic: Groth16G1Coords[];
}

export interface Groth16Proof {
  a: Groth16G1Coords;
  b: Groth16G2Coords;
  c: Groth16G1Coords;
}

function parseG1(coords: Groth16G1Coords, allowZero = false) {
  const x = BigInt(coords.x);
  const y = BigInt(coords.y);
  if (!allowZero && x === 0n && y === 0n) {
    throw new Error("Unexpected point at infinity in G1");
  }
  const pt = bls12_381.G1.ProjectivePoint.fromAffine({ x, y });
  pt.assertValidity();
  if (!allowZero && pt.equals(bls12_381.G1.ProjectivePoint.ZERO)) {
    throw new Error("Unexpected point at infinity in G1");
  }
  return pt;
}

function parseG2(coords: Groth16G2Coords, allowZero = false) {
  const x0 = BigInt(coords.x[0]);
  const x1 = BigInt(coords.x[1]);
  const y0 = BigInt(coords.y[0]);
  const y1 = BigInt(coords.y[1]);
  if (!allowZero && x0 === 0n && x1 === 0n && y0 === 0n && y1 === 0n) {
    throw new Error("Unexpected point at infinity in G2");
  }
  const pt = bls12_381.G2.ProjectivePoint.fromAffine({
    x: { c0: x0, c1: x1 },
    y: { c0: y0, c1: y1 },
  });
  pt.assertValidity();
  if (!allowZero && pt.equals(bls12_381.G2.ProjectivePoint.ZERO)) {
    throw new Error("Unexpected point at infinity in G2");
  }
  return pt;
}

/**
 * Cryptographically verifies a real Groth16 SNARK proof via BLS12-381 elliptic-curve bilinear pairings:
 *   e(A, B) == e(alpha, beta) * e(vk_x, gamma) * e(C, delta)
 * where vk_x = IC[0] + sum(publicInputs[i] * IC[i + 1]).
 */
export function verifyGroth16PairingProof(params: {
  vk: Groth16VerifyingKey;
  proof: Groth16Proof;
  publicInputs: bigint[];
}): { valid: boolean; reason?: string } {
  const { vk, proof, publicInputs } = params;
  if (!Array.isArray(vk.ic) || vk.ic.length !== publicInputs.length + 1) {
    return {
      valid: false,
      reason: `VK IC length (${vk.ic?.length ?? 0}) must equal publicInputs.length + 1 (${publicInputs.length + 1})`,
    };
  }

  try {
    const pA = parseG1(proof.a);
    const pB = parseG2(proof.b);
    const pC = parseG1(proof.c);
    const alpha = parseG1(vk.alpha);
    const beta = parseG2(vk.beta);
    const gamma = parseG2(vk.gamma);
    const delta = parseG2(vk.delta);

    let vkX = parseG1(vk.ic[0], false);
    for (let i = 0; i < publicInputs.length; i++) {
      const scalar = publicInputs[i];
      if (scalar < 0n || scalar >= bls12_381.fields.Fr.ORDER) {
        return {
          valid: false,
          reason: `Public input[${i}] is out of BLS12-381 scalar field range [0, r)`,
        };
      }
      // Validate every vk.ic point unconditionally even when publicInputs[i] === 0n
      const icPt = parseG1(vk.ic[i + 1], false);
      if (scalar !== 0n) {
        vkX = vkX.add(icPt.multiply(scalar));
      }
    }

    const lhs = bls12_381.pairing(pA, pB);
    const eAlphaBeta = bls12_381.pairing(alpha, beta);
    const eVkXGamma = bls12_381.pairing(vkX, gamma);
    const eCDelta = bls12_381.pairing(pC, delta);
    const rhs = bls12_381.fields.Fp12.mul(bls12_381.fields.Fp12.mul(eAlphaBeta, eVkXGamma), eCDelta);

    const ok = bls12_381.fields.Fp12.eql(lhs, rhs);
    return ok ? { valid: true } : { valid: false, reason: "Groth16 BLS12-381 pairing equation failed" };
  } catch (err) {
    return {
      valid: false,
      reason: `Groth16 BLS12-381 verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function isValidSplitClaim128Bit(publicInputs: bigint[]): boolean {
  if (publicInputs.length !== 3) return false;
  const max128 = 1n << 128n;
  const [c0, c1, prod] = publicInputs;
  if (c0 < 0n || c0 >= max128 || c1 < 0n || c1 >= max128) return false;
  return prod === (c0 * c1) % bls12_381.fields.Fr.ORDER;
}

export interface StoredRisc0Receipt {
  unionId: string;
  epochId: number;
  imageId: string;
  journalDigest: string;
  outputDigest: string;
  claimDigest: string;
  splitClaim: [string, string];
  proofMode:
    | "hybrid-risc0-stark+groth16"
    | "risc0-groth16-verified"
    | "risc0-stark-verified"
    | "risc0-claim-digest-witness";
  srsMode?: "ceremony" | "operator-seeded" | "deterministic-dev-default";
  soundness?: "ceremony-groth16" | "dev-attestation-only";
  groth16Verified: boolean;
  groth16Proof?: Groth16Proof;
  groth16PublicInputs?: string[];
  proofBytesHex?: string;
  proofByteLength?: number;
  sealPrefix?: string;
  starkVerified?: boolean;
  starkReceiptHash?: string;
  starkProverHost?: string;
  journal: {
    version: "FTDP_RISC0_V1";
    unionId: string;
    epochId: number;
    consentRoot: string;
    schemaHash: string;
    shareWeightsRoot: string;
    revocationRoot?: string;
    recordsRoot?: string;
    totalShareUnits?: number;
    consentRevocationRoot?: string;
    revokedExcludedCount?: number;
    totalRecords: number;
    contributorCount: number;
    piiFields: 0;
  };
  verifiedAt: number;
}
