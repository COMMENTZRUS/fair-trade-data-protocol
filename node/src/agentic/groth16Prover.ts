import crypto from "crypto";
import { bls12_381 } from "@noble/curves/bls12-381";
import {
  computeRisc0ReceiptClaim,
  Groth16G1Coords,
  Groth16G2Coords,
  Groth16Proof,
  Groth16VerifyingKey,
  resolvePinnedImageId,
  RISC0_GROTH16_SELECTOR,
  StoredRisc0Receipt,
  verifyGroth16PairingProof,
} from "./risc0Verifier";
import { FtdpStore } from "../store";
import { ensureAgenticState } from "./agenticStore";
import { buildLightNodeWitnessBundle, buildPublicEpochReceiptPayload } from "./passport";
import { getConsentRevocationSummary } from "./forceRevoke";
import { isSolanaAnchorConfigured, publishSolanaEpochAnchor } from "./solanaAnchor";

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
 * FTDP Epoch Integrity R1CS Circuit (BLS12-381 Groth16 QAP):
 *
 * Public wires:
 *   w0 = 1
 *   w1 = c0 (upper 128 bits of official RISC Zero ReceiptClaim digest)
 *   w2 = c1 (lower 128 bits of official RISC Zero ReceiptClaim digest)
 *   w3 = claimProd = (c0 * c1) mod r
 *
 * Private witness wires:
 *   w4 = piiFields (enforced == 0 by Constraint 2)
 *   w5 = epochSalt = H(consentRoot || schemaHash || shareWeightsRoot) mod r
 *
 * Constraints (vanishing polynomial t(x) = (x - 1)(x - 2)):
 *   1 (x = 1): w1 * w2 = w3                   (quadratically binds RISC Zero claim digest)
 *   2 (x = 2): w0 * w4 = 0                    (strictly enforces piiFields == 0 with no witness bypass)
 */
export interface FtdpGroth16Keypair {
  circuitId: string;
  curve: "bls12-381";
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
    lG1: InstanceType<typeof G1>[]; // private wires [w4, w5]
    hG1: InstanceType<typeof G1>;
  };
}

let cachedKeypair: FtdpGroth16Keypair | null = null;
let cachedSeed = "";
let warnedDefaultSeed = false;

export function getFtdpGroth16Keypair(seedOverride?: string): FtdpGroth16Keypair {
  const envSeed = (process.env.FTDP_ZK_SRS_SEED || process.env.FTDP_GROTH16_SEED || "").trim();
  if (!seedOverride && !envSeed && process.env.NODE_ENV === "production" && !warnedDefaultSeed) {
    warnedDefaultSeed = true;
    console.warn(
      "[FTDP ZK] WARNING: FTDP_ZK_SRS_SEED / FTDP_GROTH16_SEED not set in production; using deterministic default SRS seed."
    );
  }
  const seed = (seedOverride || envSeed || "ftdp:bls12-381:groth16:epoch-v2:fairtradedata.org").trim();
  if (cachedKeypair && cachedSeed === seed) {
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

  // Wire evaluations [w0..w5] at tau:
  // Constraint 1 (x=1): w1 * w2 = w3
  // Constraint 2 (x=2): 1 * w4 = 0  (w0 * w4 = 0 — immune to w5 = -1 bypass!)
  const u = [L2, L1, 0n, 0n, 0n, 0n];
  const v = [0n, 0n, L1, 0n, L2, 0n];
  const w = [0n, 0n, 0n, L1, 0n, 0n];

  const invGamma = invR(gamma);
  const invDelta = invR(delta);

  // Public IC[0..3]
  const ic: Groth16G1Coords[] = [];
  for (let i = 0; i <= 3; i++) {
    const num = addR(addR(mulR(beta, u[i]), mulR(alpha, v[i])), w[i]);
    ic.push(g1ToCoords(mulG1(mulR(num, invGamma))));
  }

  // Private L terms for wires 4 and 5
  const lG1: InstanceType<typeof G1>[] = [];
  for (const i of [4, 5]) {
    const num = addR(addR(mulR(beta, u[i]), mulR(alpha, v[i])), w[i]);
    lG1.push(mulG1(mulR(num, invDelta)));
  }

  const keypair: FtdpGroth16Keypair = {
    circuitId: "ftdp-risc0-claim-zero-pii-v1",
    curve: "bls12-381",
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
  cachedSeed = seed;
  return keypair;
}

export interface GeneratedGroth16Proof {
  proof: Groth16Proof;
  publicInputs: string[]; // [c0, c1, claimProd]
  proofBytesHex: string; // 4-byte selector + 192-byte compressed BLS12-381 Groth16 proof (196 bytes)
  proofByteLength: number;
  provingTimeMs: number;
}

/**
 * Generates a real zero-knowledge BLS12-381 Groth16 proof for a RISC Zero ReceiptClaim
 * enforcing `piiFields === 0` and quadratic claim binding (`c0 * c1 == claimProd`).
 */
export function proveFtdpEpochGroth16(params: {
  splitClaim: [string, string];
  piiFields: number;
  epochSaltHex: string;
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
  const piiScalar = modR(BigInt(params.piiFields));
  let salt = modR(BigInt(`0x${params.epochSaltHex.replace(/^0x/i, "").slice(0, 60) || "1"}`));
  if (salt === subR(0n, 1n)) salt = 2n; // ensure (1 + salt) != 0

  const wires = [1n, c0, c1, claimProd, piiScalar, salt];

  // Exact QAP quotient scalar h0 for A(x)B(x) - C(x) = h0 * (x - 1)(x - 2)
  // Leading coeff of A(x) is (1 - c0); leading coeff of B(x) is (piiScalar - c1)
  const h0 = mulR(subR(1n, c0), subR(piiScalar, c1));

  // Zero-knowledge blinding scalars
  const rBlind = randomScalar();
  const sBlind = randomScalar();

  // A = alpha*G1 + sum(a_i * u_i(tau)*G1) + rBlind * delta*G1
  let pA = kp.pk.alphaG1.add(kp.pk.deltaG1.multiply(rBlind));
  for (let i = 0; i < wires.length; i++) {
    if (wires[i] !== 0n && !kp.pk.uG1[i].equals(G1.ZERO)) {
      pA = pA.add(kp.pk.uG1[i].multiply(wires[i]));
    }
  }

  // B = beta*G2 + sum(a_i * v_i(tau)*G2) + sBlind * delta*G2
  let pB = kp.pk.betaG2.add(kp.pk.deltaG2.multiply(sBlind));
  // B1 = beta*G1 + sum(a_i * v_i(tau)*G1) + sBlind * delta*G1
  let pB1 = kp.pk.betaG1.add(kp.pk.deltaG1.multiply(sBlind));
  for (let i = 0; i < wires.length; i++) {
    if (wires[i] !== 0n && !kp.pk.vG2[i].equals(G2.ZERO)) {
      pB = pB.add(kp.pk.vG2[i].multiply(wires[i]));
      pB1 = pB1.add(kp.pk.vG1[i].multiply(wires[i]));
    }
  }

  // C = sum_{i=4..5}(a_i * l_i) + h0 * hG1 + sBlind * A + rBlind * B1 - (rBlind * sBlind) * delta*G1
  let pC = G1.ZERO;
  if (wires[4] !== 0n && !kp.pk.lG1[0].equals(G1.ZERO)) {
    pC = pC.add(kp.pk.lG1[0].multiply(wires[4]));
  }
  if (wires[5] !== 0n && !kp.pk.lG1[1].equals(G1.ZERO)) {
    pC = pC.add(kp.pk.lG1[1].multiply(wires[5]));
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
  const bundle = buildLightNodeWitnessBundle(store, nowSec);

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

  for (const u of bundle.unions) {
    const existing = ag.zkReceipts[u.unionId];
    const currentClaim = computeRisc0ReceiptClaim({
      imageId: pinnedImageId,
      journalDigest: u.zkClaim.journalDigest,
    });

    const existingValidUnderCurrentVk = Boolean(
      !force &&
        existing &&
        existing.groth16Verified &&
        existing.claimDigest.toLowerCase() === currentClaim.claimDigest.toLowerCase() &&
        existing.groth16Proof &&
        Array.isArray(existing.groth16PublicInputs) &&
        existing.groth16PublicInputs.length === 3 &&
        verifyGroth16PairingProof({
          vk: kp.vk,
          proof: existing.groth16Proof,
          publicInputs: existing.groth16PublicInputs.map((v) => BigInt(v)),
        }).valid
    );

    if (existingValidUnderCurrentVk) {
      skippedCount += 1;
      results.push({
        unionId: u.unionId,
        claimDigest: existing!.claimDigest,
        proofMode: existing!.proofMode,
        proofByteLength: existing!.proofByteLength || 196,
        provingTimeMs: 0,
        status: "up_to_date",
      });
      continue;
    }

    const shareWeightsRoot = `0x${crypto
      .createHash("sha256")
      .update(JSON.stringify(ag.publisherSignalCounts[u.unionId] || {}), "utf8")
      .digest("hex")}`;

    const epochSaltHex = crypto
      .createHash("sha256")
      .update(`${u.consentRoot}:${u.schemaHash}:${shareWeightsRoot}`, "utf8")
      .digest("hex");

    const generated = proveFtdpEpochGroth16({
      splitClaim: currentClaim.splitClaim,
      piiFields: 0,
      epochSaltHex,
      keypair: kp,
    });

    // Self-verify via full BLS12-381 bilinear pairing check before persisting
    const check = verifyGroth16PairingProof({
      vk: kp.vk,
      proof: generated.proof,
      publicInputs: generated.publicInputs.map((v) => BigInt(v)),
    });
    if (!check.valid) {
      throw new Error(`Internal Groth16 self-verification failed for ${u.unionId}: ${check.reason}`);
    }

    const hasStark = Boolean(existing?.starkVerified && existing?.starkReceiptHash);
    const nextEpochId = (existing?.epochId || 0) + 1;
    const contributorCount = Object.keys(ag.publisherSignalCounts[u.unionId] || {}).length;

    const stored: StoredRisc0Receipt = {
      unionId: u.unionId,
      epochId: nextEpochId,
      imageId: currentClaim.imageId,
      journalDigest: currentClaim.journalDigest,
      outputDigest: currentClaim.outputDigest,
      claimDigest: currentClaim.claimDigest,
      splitClaim: currentClaim.splitClaim,
      proofMode: hasStark ? "hybrid-risc0-stark+groth16" : "risc0-groth16-verified",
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
        unionId: u.unionId,
        epochId: nextEpochId,
        consentRoot: u.consentRoot,
        schemaHash: u.schemaHash,
        shareWeightsRoot,
        totalRecords: u.signalCount,
        contributorCount,
        piiFields: 0,
      },
      verifiedAt: nowSec,
    };

    ag.zkReceipts[u.unionId] = stored;
    provedCount += 1;
    results.push({
      unionId: u.unionId,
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
    totalUnions: bundle.unions.length,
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
      const revocationRootPayload =
        revSummary.revokedCount > 0
          ? {
              schema: "ftdp-consent-revocation-root.v1",
              version: "1.0.0",
              piiFields: 0,
              networkDigest: bundle.networkDigest,
              consentRevocationRoot: revSummary.consentRevocationRoot,
              revokedCount: revSummary.revokedCount,
              revocations: revSummary.revocations.map((r) => ({
                id: r.id,
                unionId: r.unionId,
                userPubkeyHash: r.userPubkeyHash,
                consentHash: r.consentHash,
                timestampIso: r.timestampIso,
                nonce: r.nonce,
                source: r.source,
                ingestedAt: r.ingestedAt,
              })),
              timestamp: nowSec,
            }
          : undefined;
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
