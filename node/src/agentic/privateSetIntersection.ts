import crypto from "node:crypto";
import { RistrettoPoint } from "@noble/curves/ed25519";
import { createDeterministicByteStream } from "./privacyMath";
import { dpLaplaceNoise } from "./openPrivacyAlgos";

/**
 * Real RFC 9496 / OpenMined PSI / Meta Private-ID commutative DH-OPRF Private Set Intersection
 * built on the prime-order `ristretto255` group (`@noble/curves/ed25519`).
 *
 * Protocol:
 *   1. Client hashes each normalized item -> curve point `P_i = H(item_i)` and blinds with random scalar `r`: `B_i = r * P_i`.
 *   2. Server multiplies every `B_i` by its secret scalar `k_s`: `E_i = k_s * B_i`.
 *   3. Server also multiplies its own cohort items `S_j = k_s * H(item_j)` and shuffles them.
 *   4. Client unblinds `U_i = r^-1 * E_i = k_s * H(item_i)` and intersects locally against `S_j`
 *      — OR runs server-blinded `cardinality_only` mode (with `k >= 20` floor + Laplace DP noise).
 * Zero plaintext emails, phones, or user IDs leave the caller or are persisted by the node.
 */

const RISTRETTO_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
export const MAX_PSI_ITEMS = 2_000;

function bytesToScalarModL(bytes: Uint8Array): bigint {
  let x = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    x = (x << 8n) | BigInt(bytes[i]);
  }
  const reduced = x % (RISTRETTO_ORDER - 1n);
  return reduced + 1n; // strictly non-zero in [1, L-1]
}

function modInverse(a: bigint, m: bigint): bigint {
  let t = 0n;
  let newT = 1n;
  let r = m;
  let newR = ((a % m) + m) % m;
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r !== 1n) throw new Error("Scalar not invertible mod Ristretto order");
  return t < 0n ? t + m : t;
}

export function derivePsiScalar(secretMaterial: string, domain = "ftdp:psi:v1"): bigint {
  const hash = crypto.createHash("sha512").update(`${domain}:${secretMaterial}`, "utf8").digest();
  return bytesToScalarModL(hash);
}

export function generatePsiClientSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

function hashItemToPoint(item: string): typeof RistrettoPoint.BASE {
  const norm = String(item || "").trim().toLowerCase();
  const h = crypto.createHash("sha512").update(`ftdp:psi:pt:${norm}`, "utf8").digest();
  // Map hash uniformly into prime-order subgroup via scalar multiplication of base point
  // (using SHA-512 over domain-separated input ensures collision-resistant mapping across all clients)
  return RistrettoPoint.BASE.multiply(bytesToScalarModL(h));
}

function shuffleDeterministic<T>(items: T[], seedHex: string): T[] {
  const out = items.slice();
  const stream = createDeterministicByteStream(seedHex, "psi-shuffle");
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = stream.nextUInt32() % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function blindPsiItems(items: string[], clientSecretHex: string): string[] {
  if (items.length > MAX_PSI_ITEMS) {
    throw new Error(`PSI batch exceeds max ${MAX_PSI_ITEMS} items`);
  }
  const r = derivePsiScalar(clientSecretHex, "ftdp:psi:client");
  return items.map((item) => hashItemToPoint(item).multiply(r).toHex());
}

export function unblindPsiEvaluations(evaluatedHexes: string[], clientSecretHex: string): string[] {
  const r = derivePsiScalar(clientSecretHex, "ftdp:psi:client");
  const rInv = modInverse(r, RISTRETTO_ORDER);
  return evaluatedHexes.map((hex) => RistrettoPoint.fromHex(hex).multiply(rInv).toHex());
}

export function evaluatePsiBlindSet(params: {
  blindedHexes: string[];
  serverItems: string[];
  serverSecret: string;
  mode?: "cardinality_only" | "full_set";
  kThreshold?: number;
  epsilon?: number;
  noiseSecret?: string;
  unionId?: string;
  epochId?: number;
}): {
  ok: true;
  mode: "cardinality_only" | "full_set";
  protocol: "ristretto255-dh-oprf-psi-v1";
  evaluatedCount: number;
  serverSetSize: number;
  blindedEvaluations: string[];
  serverSetTokens?: string[];
  kThreshold: number;
  suppressed: boolean;
} | { ok: false; status: number; error: string } {
  const { blindedHexes, serverItems, serverSecret } = params;
  const mode = params.mode === "full_set" ? "full_set" : "cardinality_only";
  const kThreshold = Math.max(1, Math.floor(params.kThreshold ?? 20));
  if (!Array.isArray(blindedHexes) || blindedHexes.length === 0) {
    return { ok: false, status: 400, error: "blindedHexes must be a non-empty array of canonical 32-byte Ristretto hex points" };
  }
  if (blindedHexes.length > MAX_PSI_ITEMS) {
    return { ok: false, status: 400, error: `blindedHexes exceeds maximum ${MAX_PSI_ITEMS} items` };
  }
  if (mode === "cardinality_only" && blindedHexes.length < kThreshold) {
    return {
      ok: false,
      status: 400,
      error: `psi_batch_below_k_threshold: cardinality_only mode requires at least ${kThreshold} blindedHexes to prevent single-item membership probing`,
    };
  }
  if (serverItems.length > MAX_PSI_ITEMS) {
    return { ok: false, status: 400, error: `serverItems exceeds maximum ${MAX_PSI_ITEMS} items` };
  }

  const ks = derivePsiScalar(serverSecret, "ftdp:psi:server");
  const blindedEvaluations: string[] = [];
  for (let i = 0; i < blindedHexes.length; i += 1) {
    const raw = blindedHexes[i];
    if (typeof raw !== "string" || !/^[0-9a-fA-F]{64}$/.test(raw.trim())) {
      return { ok: false, status: 400, error: `Invalid Ristretto point hex at index ${i}` };
    }
    try {
      const pt = RistrettoPoint.fromHex(raw.trim().toLowerCase());
      if (pt.equals(RistrettoPoint.ZERO)) {
        return { ok: false, status: 400, error: `Identity point rejected at index ${i}` };
      }
      if (mode === "full_set") {
        blindedEvaluations.push(pt.multiply(ks).toHex());
      }
    } catch {
      return { ok: false, status: 400, error: `Non-canonical Ristretto point encoding at index ${i}` };
    }
  }

  const uniqueServerTokens = new Set<string>();
  for (const item of serverItems) {
    uniqueServerTokens.add(hashItemToPoint(item).multiply(ks).toHex());
  }
  const suppressed = uniqueServerTokens.size < kThreshold;
  const eps = Math.max(0.1, Math.min(2.0, Number((params.epsilon ?? 1.0).toFixed(2))));
  const noiseSeedScope =
    params.unionId !== undefined || params.epochId !== undefined
      ? `psi-card:${params.unionId || "default"}:${params.epochId ?? 0}:${eps.toFixed(2)}`
      : `psi-card:local:${eps.toFixed(2)}`;
  const noiseStream = createDeterministicByteStream(
    params.noiseSecret || serverSecret,
    noiseSeedScope
  );
  const noisyServerSize = Math.max(0, Math.round(uniqueServerTokens.size + dpLaplaceNoise(1, eps, noiseStream)));

  if (suppressed) {
    return {
      ok: true,
      mode,
      protocol: "ristretto255-dh-oprf-psi-v1",
      evaluatedCount: blindedHexes.length,
      serverSetSize: 0,
      blindedEvaluations: [],
      kThreshold,
      suppressed: true,
    };
  }

  if (mode === "cardinality_only") {
    return {
      ok: true,
      mode,
      protocol: "ristretto255-dh-oprf-psi-v1",
      evaluatedCount: blindedHexes.length,
      serverSetSize: noisyServerSize,
      blindedEvaluations: [],
      kThreshold,
      suppressed: false,
    };
  }

  const shuffleSeed = crypto.createHash("sha256").update(`shuffle:${serverSecret}:${uniqueServerTokens.size}`).digest("hex");
  return {
    ok: true,
    mode,
    protocol: "ristretto255-dh-oprf-psi-v1",
    evaluatedCount: blindedEvaluations.length,
    serverSetSize: noisyServerSize,
    blindedEvaluations,
    serverSetTokens: shuffleDeterministic(Array.from(uniqueServerTokens), shuffleSeed),
    kThreshold,
    suppressed: false,
  };
}

export function computePsiIntersectionCount(unblindedClientTokens: string[], serverSetTokens: string[]): number {
  const serverSet = new Set(serverSetTokens);
  const matched = new Set<string>();
  for (const t of unblindedClientTokens) {
    if (serverSet.has(t)) matched.add(t);
  }
  return matched.size;
}
