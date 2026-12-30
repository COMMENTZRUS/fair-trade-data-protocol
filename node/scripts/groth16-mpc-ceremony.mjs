/**
 * Multi-Party (MPC) BLS12-381 Groth16 Setup Ceremony CLI for FTDP's 5-variable
 * epoch integrity circuit (`w1 * w2 = w3`, `1 * w4 = 0`).
 *
 * Security property (1-of-N trust):
 *   After K independent contributors run `contribute`, the effective trapdoors are
 *   (Π alpha_k, Π beta_k, Π gamma_k, Π delta_k, Π tau_k). No trapdoor scalar is
 *   ever reconstructed or written to disk. As long as AT LEAST ONE contributor
 *   is honest and deletes their local memory, the resulting keypair is toxic-waste-free.
 *
 * Commands:
 *   node node/scripts/groth16-mpc-ceremony.mjs init --out round-0.json
 *   node node/scripts/groth16-mpc-ceremony.mjs contribute --in round-0.json --out round-1.json --label "alice"
 *   node node/scripts/groth16-mpc-ceremony.mjs verify --in round-N.json
 *   node node/scripts/groth16-mpc-ceremony.mjs finalize --in round-N.json --out ftdp-groth16-ceremony-keypair.json
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bls12_381 } from "@noble/curves/bls12-381";

const Fr = bls12_381.fields.Fr;
const R = Fr.ORDER;
const G1 = bls12_381.G1.ProjectivePoint;
const G2 = bls12_381.G2.ProjectivePoint;
const pairing = bls12_381.pairing;
const Fp12 = bls12_381.fields.Fp12;

export const CIRCUIT_ID = "ftdp-risc0-claim-zero-pii-v2";
const TRANSCRIPT_SCHEMA = "ftdp-groth16-mpc-transcript.v1";

const modR = (n) => ((n % R) + R) % R;
const mulR = (a, b) => modR(modR(a) * modR(b));
const addR = (a, b) => modR(modR(a) + modR(b));
const subR = (a, b) => modR(modR(a) - modR(b));
const invR = (a) => Fr.inv(modR(a));

function randScalar() {
  // 384 random bits mod 255-bit Fr.ORDER yields negligible (< 2^-129) modulo bias
  while (true) {
    const v = modR(BigInt(`0x${crypto.randomBytes(48).toString("hex")}`));
    if (v !== 0n) return v;
  }
}

function validateLabel(label) {
  if (typeof label !== "string") throw new Error("Contributor label must be a string");
  const trimmed = label.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new Error("Contributor label must be 1..80 non-empty characters");
  }
  if (trimmed.includes("|")) {
    throw new Error("Contributor label must not contain '|'");
  }
  return trimmed;
}

function g1ToCoords(pt) {
  if (pt.equals(G1.ZERO)) return { x: "0x0", y: "0x0" };
  const a = pt.toAffine();
  return { x: `0x${a.x.toString(16)}`, y: `0x${a.y.toString(16)}` };
}

function coordsToG1(c, allowZero = false) {
  const x = BigInt(c.x);
  const y = BigInt(c.y);
  if (x === 0n && y === 0n) {
    if (!allowZero) throw new Error("Unexpected point at infinity in G1");
    return G1.ZERO;
  }
  const pt = G1.fromAffine({ x, y });
  pt.assertValidity();
  return pt;
}

function g2ToCoords(pt) {
  if (pt.equals(G2.ZERO)) return { x: ["0x0", "0x0"], y: ["0x0", "0x0"] };
  const a = pt.toAffine();
  return {
    x: [`0x${a.x.c0.toString(16)}`, `0x${a.x.c1.toString(16)}`],
    y: [`0x${a.y.c0.toString(16)}`, `0x${a.y.c1.toString(16)}`],
  };
}

function coordsToG2(c, allowZero = false) {
  const x0 = BigInt(c.x[0]);
  const x1 = BigInt(c.x[1]);
  const y0 = BigInt(c.y[0]);
  const y1 = BigInt(c.y[1]);
  if (x0 === 0n && x1 === 0n && y0 === 0n && y1 === 0n) {
    if (!allowZero) throw new Error("Unexpected point at infinity in G2");
    return G2.ZERO;
  }
  const pt = G2.fromAffine({ x: { c0: x0, c1: x1 }, y: { c0: y0, c1: y1 } });
  pt.assertValidity();
  return pt;
}

function mulG1(pt, s) {
  const m = modR(s);
  return m === 0n ? G1.ZERO : pt.multiply(m);
}

function mulG2(pt, s) {
  const m = modR(s);
  return m === 0n ? G2.ZERO : pt.multiply(m);
}

function sha256Hex(str) {
  return `0x${crypto.createHash("sha256").update(str, "utf8").digest("hex")}`;
}

function stableStringify(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(",")}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function schnorrChallenge(domain, prevHash, label, pkCoords, rCoords) {
  return modR(
    BigInt(sha256Hex(`${domain}|${prevHash}|${label}|${stableStringify(pkCoords)}|${stableStringify(rCoords)}`))
  );
}

function proveKnowledgeG1(scalar, domain, prevHash, label) {
  const k = randScalar();
  const pk = g1ToCoords(mulG1(G1.BASE, scalar));
  const rPt = g1ToCoords(mulG1(G1.BASE, k));
  const c = schnorrChallenge(domain, prevHash, label, pk, rPt);
  const z = addR(k, mulR(c, scalar));
  return { pk, r: rPt, z: `0x${z.toString(16)}` };
}

function verifyKnowledgeG1(proof, domain, prevHash, label) {
  const pk = coordsToG1(proof.pk);
  const rPt = coordsToG1(proof.r);
  const z = BigInt(proof.z);
  if (z < 0n || z >= R) return false;
  const c = schnorrChallenge(domain, prevHash, label, proof.pk, proof.r);
  const lhs = mulG1(G1.BASE, z);
  const rhs = rPt.add(mulG1(pk, c));
  return lhs.equals(rhs);
}

function pairingEq(p1, q1, p2, q2) {
  return Fp12.eql(pairing(p1, q1), pairing(p2, q2));
}

function computeStateHash(state) {
  return sha256Hex(stableStringify(state));
}

function computeRoundHash(roundEntry) {
  const { roundHash: _ignored, ...rest } = roundEntry;
  return sha256Hex(stableStringify(rest));
}

function computeVkDigest(vk) {
  const canonicalVk = JSON.stringify({
    curve: vk.curve,
    alpha: [vk.alpha.x.toLowerCase(), vk.alpha.y.toLowerCase()],
    beta: [vk.beta.x.map((s) => s.toLowerCase()), vk.beta.y.map((s) => s.toLowerCase())],
    gamma: [vk.gamma.x.map((s) => s.toLowerCase()), vk.gamma.y.map((s) => s.toLowerCase())],
    delta: [vk.delta.x.map((s) => s.toLowerCase()), vk.delta.y.map((s) => s.toLowerCase())],
    ic: vk.ic.map((pt) => [pt.x.toLowerCase(), pt.y.toLowerCase()]),
  });
  return sha256Hex(canonicalVk);
}

export function initTranscript() {
  const g1 = g1ToCoords(G1.BASE);
  const g2 = g2ToCoords(G2.BASE);
  const state = {
    alphaG1: g1,
    betaG1: g1,
    betaG2: g2,
    gammaG2: g2,
    deltaG1: g1,
    deltaG2: g2,
    tauPowG1: [g1, g1, g1],
    tauPowG2: [g2, g2, g2],
    alphaTauG1: [g1, g1],
    betaTauG1: [g1, g1],
    invGammaW: [g1, g1],
    invGammaBetaTau: [g1, g1],
    invGammaAlphaTau: [g1, g1],
    invDeltaAlphaTau: [g1, g1],
    invDeltaTau: [g1, g1, g1],
  };
  const genesisHash = computeStateHash({ schema: TRANSCRIPT_SCHEMA, circuitId: CIRCUIT_ID, state });
  return {
    schema: TRANSCRIPT_SCHEMA,
    circuitId: CIRCUIT_ID,
    curve: "bls12-381",
    genesisHash,
    roundCount: 0,
    initialState: state,
    state,
    rounds: [],
    transcriptHash: genesisHash,
  };
}

export function contributeTranscript(transcript, labelRaw) {
  if (transcript.schema !== TRANSCRIPT_SCHEMA || transcript.circuitId !== CIRCUIT_ID) {
    throw new Error("Unsupported ceremony transcript schema or circuitId");
  }
  const label = validateLabel(
    labelRaw === undefined ? `contributor-${transcript.roundCount + 1}` : String(labelRaw)
  );
  if (transcript.rounds.some((r) => r.label === label)) {
    throw new Error(`Duplicate contributor label "${label}" (labels must be unique across rounds)`);
  }
  const prevState = transcript.state;
  const prevHash = transcript.transcriptHash;

  const alpha = randScalar();
  const beta = randScalar();
  const gamma = randScalar();
  const delta = randScalar();
  let tau = randScalar();
  while (tau === 1n || tau === 2n) tau = randScalar();

  const tauSq = mulR(tau, tau);
  const invGamma = invR(gamma);
  const invDelta = invR(delta);
  const tauPowers = [1n, tau, tauSq];

  const nextState = {
    alphaG1: g1ToCoords(mulG1(coordsToG1(prevState.alphaG1), alpha)),
    betaG1: g1ToCoords(mulG1(coordsToG1(prevState.betaG1), beta)),
    betaG2: g2ToCoords(mulG2(coordsToG2(prevState.betaG2), beta)),
    gammaG2: g2ToCoords(mulG2(coordsToG2(prevState.gammaG2), gamma)),
    deltaG1: g1ToCoords(mulG1(coordsToG1(prevState.deltaG1), delta)),
    deltaG2: g2ToCoords(mulG2(coordsToG2(prevState.deltaG2), delta)),
    tauPowG1: prevState.tauPowG1.map((c, i) => g1ToCoords(mulG1(coordsToG1(c), tauPowers[i]))),
    tauPowG2: prevState.tauPowG2.map((c, i) => g2ToCoords(mulG2(coordsToG2(c), tauPowers[i]))),
    alphaTauG1: prevState.alphaTauG1.map((c, i) => g1ToCoords(mulG1(coordsToG1(c), mulR(alpha, tauPowers[i])))),
    betaTauG1: prevState.betaTauG1.map((c, i) => g1ToCoords(mulG1(coordsToG1(c), mulR(beta, tauPowers[i])))),
    invGammaW: prevState.invGammaW.map((c, i) => g1ToCoords(mulG1(coordsToG1(c), mulR(tauPowers[i], invGamma)))),
    invGammaBetaTau: prevState.invGammaBetaTau.map((c, i) =>
      g1ToCoords(mulG1(coordsToG1(c), mulR(mulR(beta, tauPowers[i]), invGamma)))
    ),
    invGammaAlphaTau: prevState.invGammaAlphaTau.map((c, i) =>
      g1ToCoords(mulG1(coordsToG1(c), mulR(mulR(alpha, tauPowers[i]), invGamma)))
    ),
    invDeltaAlphaTau: prevState.invDeltaAlphaTau.map((c, i) =>
      g1ToCoords(mulG1(coordsToG1(c), mulR(mulR(alpha, tauPowers[i]), invDelta)))
    ),
    invDeltaTau: prevState.invDeltaTau.map((c, i) => g1ToCoords(mulG1(coordsToG1(c), mulR(tauPowers[i], invDelta)))),
  };

  const proofs = {
    alphaG2: g2ToCoords(mulG2(G2.BASE, alpha)),
    betaG2: g2ToCoords(mulG2(G2.BASE, beta)),
    deltaG2: g2ToCoords(mulG2(G2.BASE, delta)),
    tauG2: g2ToCoords(mulG2(G2.BASE, tau)),
    pokAlpha: proveKnowledgeG1(alpha, "ftdp:mpc:alpha", prevHash, label),
    pokBeta: proveKnowledgeG1(beta, "ftdp:mpc:beta", prevHash, label),
    pokGamma: proveKnowledgeG1(gamma, "ftdp:mpc:gamma", prevHash, label),
    pokDelta: proveKnowledgeG1(delta, "ftdp:mpc:delta", prevHash, label),
    pokTau: proveKnowledgeG1(tau, "ftdp:mpc:tau", prevHash, label),
  };

  const roundEntry = {
    round: transcript.roundCount + 1,
    label,
    contributedAt: new Date().toISOString(),
    prevTranscriptHash: prevHash,
    stateHash: computeStateHash(nextState),
    stateAfter: nextState,
    proofs,
  };
  roundEntry.roundHash = computeRoundHash(roundEntry);

  return {
    ...transcript,
    roundCount: roundEntry.round,
    state: nextState,
    rounds: [...transcript.rounds, roundEntry],
    transcriptHash: roundEntry.roundHash,
  };
}

export function verifyTranscript(transcript) {
  if (!transcript || transcript.schema !== TRANSCRIPT_SCHEMA || transcript.circuitId !== CIRCUIT_ID) {
    return { ok: false, error: "Invalid transcript schema or circuitId" };
  }
  if (!Array.isArray(transcript.rounds) || transcript.roundCount !== transcript.rounds.length) {
    return { ok: false, error: "Transcript roundCount does not match rounds.length" };
  }
  const canonicalGenesis = initTranscript();
  if (computeStateHash(transcript.initialState) !== computeStateHash(canonicalGenesis.initialState)) {
    return { ok: false, error: "Initial state does not match canonical genesis state" };
  }
  const expectedGenesis = computeStateHash({
    schema: TRANSCRIPT_SCHEMA,
    circuitId: CIRCUIT_ID,
    state: transcript.initialState,
  });
  if (transcript.genesisHash !== expectedGenesis) {
    return { ok: false, error: "Genesis state hash mismatch" };
  }

  let prevState = transcript.initialState;
  let prevHash = expectedGenesis;
  const seenLabels = new Set();

  for (let i = 0; i < transcript.rounds.length; i++) {
    const r = transcript.rounds[i];
    if (r.round !== i + 1) return { ok: false, error: `Unexpected round index at ${i}` };
    try {
      const checkedLabel = validateLabel(r.label);
      if (checkedLabel !== r.label) {
        return { ok: false, error: `Untrimmed contributor label at round ${r.round}` };
      }
    } catch (err) {
      return { ok: false, error: `Invalid contributor label at round ${r.round}: ${err.message}` };
    }
    if (seenLabels.has(r.label)) {
      return { ok: false, error: `Duplicate contributor label "${r.label}" at round ${r.round}` };
    }
    seenLabels.add(r.label);
    if (r.prevTranscriptHash !== prevHash) return { ok: false, error: `Broken hash chain at round ${r.round}` };
    if (r.roundHash !== computeRoundHash(r)) return { ok: false, error: `Tampered roundHash at round ${r.round}` };
    if (r.stateHash !== computeStateHash(r.stateAfter)) {
      return { ok: false, error: `Tampered stateHash at round ${r.round}` };
    }

    // Verify Fiat-Shamir Schnorr PoKs bound to prevTranscriptHash & contributor label
    const p = r.proofs;
    if (!verifyKnowledgeG1(p.pokAlpha, "ftdp:mpc:alpha", prevHash, r.label)) {
      return { ok: false, error: `Invalid alpha PoK at round ${r.round}` };
    }
    if (!verifyKnowledgeG1(p.pokBeta, "ftdp:mpc:beta", prevHash, r.label)) {
      return { ok: false, error: `Invalid beta PoK at round ${r.round}` };
    }
    if (!verifyKnowledgeG1(p.pokGamma, "ftdp:mpc:gamma", prevHash, r.label)) {
      return { ok: false, error: `Invalid gamma PoK at round ${r.round}` };
    }
    if (!verifyKnowledgeG1(p.pokDelta, "ftdp:mpc:delta", prevHash, r.label)) {
      return { ok: false, error: `Invalid delta PoK at round ${r.round}` };
    }
    if (!verifyKnowledgeG1(p.pokTau, "ftdp:mpc:tau", prevHash, r.label)) {
      return { ok: false, error: `Invalid tau PoK at round ${r.round}` };
    }

    const alphaG2 = coordsToG2(p.alphaG2);
    const betaG2 = coordsToG2(p.betaG2);
    const deltaG2 = coordsToG2(p.deltaG2);
    const tauG2 = coordsToG2(p.tauG2);
    const gammaG1 = coordsToG1(p.pokGamma.pk);

    // Confirm G1/G2 PoK pairs match each other
    if (!pairingEq(coordsToG1(p.pokAlpha.pk), G2.BASE, G1.BASE, alphaG2)) {
      return { ok: false, error: `alpha G1/G2 mismatch at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(p.pokBeta.pk), G2.BASE, G1.BASE, betaG2)) {
      return { ok: false, error: `beta G1/G2 mismatch at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(p.pokDelta.pk), G2.BASE, G1.BASE, deltaG2)) {
      return { ok: false, error: `delta G1/G2 mismatch at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(p.pokTau.pk), G2.BASE, G1.BASE, tauG2)) {
      return { ok: false, error: `tau G1/G2 mismatch at round ${r.round}` };
    }

    // Pairing ratio checks proving prev -> next transition is exact
    const next = r.stateAfter;
    if (!pairingEq(coordsToG1(next.alphaG1), G2.BASE, coordsToG1(prevState.alphaG1), alphaG2)) {
      return { ok: false, error: `alpha transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(next.betaG1), G2.BASE, coordsToG1(prevState.betaG1), betaG2)) {
      return { ok: false, error: `beta G1 transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(G1.BASE, coordsToG2(next.betaG2), coordsToG1(p.pokBeta.pk), coordsToG2(prevState.betaG2))) {
      return { ok: false, error: `beta G2 transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(gammaG1, coordsToG2(prevState.gammaG2), G1.BASE, coordsToG2(next.gammaG2))) {
      return { ok: false, error: `gamma transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(next.deltaG1), G2.BASE, coordsToG1(prevState.deltaG1), deltaG2)) {
      return { ok: false, error: `delta G1 transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(G1.BASE, coordsToG2(next.deltaG2), coordsToG1(p.pokDelta.pk), coordsToG2(prevState.deltaG2))) {
      return { ok: false, error: `delta G2 transition pairing failed at round ${r.round}` };
    }
    if (!pairingEq(coordsToG1(next.tauPowG1[1]), G2.BASE, coordsToG1(prevState.tauPowG1[1]), tauG2)) {
      return { ok: false, error: `tau transition pairing failed at round ${r.round}` };
    }

    prevState = next;
    prevHash = r.roundHash;
  }

  if (computeStateHash(transcript.state) !== computeStateHash(prevState)) {
    return { ok: false, error: "Final transcript state does not match last round" };
  }
  if (transcript.transcriptHash !== prevHash) {
    return { ok: false, error: "Final transcriptHash mismatch" };
  }

  // Global cross-term consistency checks on the final accumulated state
  const s = transcript.state;
  const alphaG1 = coordsToG1(s.alphaG1);
  const betaG1 = coordsToG1(s.betaG1);
  const betaG2 = coordsToG2(s.betaG2);
  const gammaG2 = coordsToG2(s.gammaG2);
  const deltaG1 = coordsToG1(s.deltaG1);
  const deltaG2 = coordsToG2(s.deltaG2);
  const tau1G1 = coordsToG1(s.tauPowG1[1]);
  const tau2G1 = coordsToG1(s.tauPowG1[2]);
  const tau1G2 = coordsToG2(s.tauPowG2[1]);
  const alphaTau1 = coordsToG1(s.alphaTauG1[1]);
  const betaTau1 = coordsToG1(s.betaTauG1[1]);

  if (!pairingEq(betaG1, G2.BASE, G1.BASE, betaG2)) return { ok: false, error: "Final beta G1/G2 mismatch" };
  if (!pairingEq(deltaG1, G2.BASE, G1.BASE, deltaG2)) return { ok: false, error: "Final delta G1/G2 mismatch" };
  if (!pairingEq(tau1G1, G2.BASE, G1.BASE, tau1G2)) return { ok: false, error: "Final tau G1/G2 mismatch" };
  if (!pairingEq(tau2G1, G2.BASE, tau1G1, tau1G2)) return { ok: false, error: "Final tau^2 mismatch" };
  if (!pairingEq(alphaTau1, G2.BASE, alphaG1, tau1G2)) return { ok: false, error: "Final alpha*tau mismatch" };
  if (!pairingEq(betaTau1, G2.BASE, betaG1, tau1G2)) return { ok: false, error: "Final beta*tau mismatch" };

  if (!pairingEq(coordsToG1(s.invGammaW[0]), gammaG2, G1.BASE, G2.BASE)) {
    return { ok: false, error: "Final 1/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invGammaW[1]), gammaG2, tau1G1, G2.BASE)) {
    return { ok: false, error: "Final tau/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invGammaBetaTau[0]), gammaG2, betaG1, G2.BASE)) {
    return { ok: false, error: "Final beta/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invGammaBetaTau[1]), gammaG2, betaTau1, G2.BASE)) {
    return { ok: false, error: "Final beta*tau/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invGammaAlphaTau[0]), gammaG2, alphaG1, G2.BASE)) {
    return { ok: false, error: "Final alpha/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invGammaAlphaTau[1]), gammaG2, alphaTau1, G2.BASE)) {
    return { ok: false, error: "Final alpha*tau/gamma mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invDeltaAlphaTau[0]), deltaG2, alphaG1, G2.BASE)) {
    return { ok: false, error: "Final alpha/delta mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invDeltaAlphaTau[1]), deltaG2, alphaTau1, G2.BASE)) {
    return { ok: false, error: "Final alpha*tau/delta mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invDeltaTau[0]), deltaG2, G1.BASE, G2.BASE)) {
    return { ok: false, error: "Final 1/delta mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invDeltaTau[1]), deltaG2, tau1G1, G2.BASE)) {
    return { ok: false, error: "Final tau/delta mismatch" };
  }
  if (!pairingEq(coordsToG1(s.invDeltaTau[2]), deltaG2, tau2G1, G2.BASE)) {
    return { ok: false, error: "Final tau^2/delta mismatch" };
  }

  return { ok: true, roundCount: transcript.rounds.length, transcriptHash: transcript.transcriptHash };
}

export function finalizeTranscript(transcript, minContributors = 1) {
  const check = verifyTranscript(transcript);
  if (!check.ok) throw new Error(`Ceremony verification failed: ${check.error}`);
  if (check.roundCount < minContributors) {
    throw new Error(`Ceremony requires at least ${minContributors} contributor round(s); got ${check.roundCount}`);
  }

  const s = transcript.state;
  const tau1G1 = coordsToG1(s.tauPowG1[1]);
  const tau1G2 = coordsToG2(s.tauPowG2[1]);
  const L1G1 = G1.BASE.multiply(2n).subtract(tau1G1);
  const L2G1 = tau1G1.subtract(G1.BASE);
  const L1G2 = G2.BASE.multiply(2n).subtract(tau1G2);
  const L2G2 = tau1G2.subtract(G2.BASE);

  // t(tau) = (tau - 1)(tau - 2) = 2 - 3*tau + tau^2
  const hG1 = coordsToG1(s.invDeltaTau[0])
    .multiply(2n)
    .subtract(coordsToG1(s.invDeltaTau[1]).multiply(3n))
    .add(coordsToG1(s.invDeltaTau[2]));
  if (hG1.equals(G1.ZERO)) {
    throw new Error("Degenerate tau (tau is 1 or 2); re-run ceremony contribution");
  }

  // ic[i] = [(beta*u_i(tau) + alpha*v_i(tau) + w_i(tau)) / gamma]_1
  const icPts = [
    coordsToG1(s.invGammaBetaTau[1]).subtract(coordsToG1(s.invGammaBetaTau[0])), // w0: u0 = L2 = tau - 1
    coordsToG1(s.invGammaBetaTau[0]).multiply(2n).subtract(coordsToG1(s.invGammaBetaTau[1])), // w1: u1 = L1 = 2 - tau
    coordsToG1(s.invGammaAlphaTau[0]).multiply(2n).subtract(coordsToG1(s.invGammaAlphaTau[1])), // w2: v2 = L1 = 2 - tau
    coordsToG1(s.invGammaW[0]).multiply(2n).subtract(coordsToG1(s.invGammaW[1])), // w3: w3 = L1 = 2 - tau
  ];
  const l0G1 = coordsToG1(s.invDeltaAlphaTau[1]).subtract(coordsToG1(s.invDeltaAlphaTau[0])); // w4: v4 = L2 = tau - 1

  const vk = {
    curve: "bls12-381",
    alpha: s.alphaG1,
    beta: s.betaG2,
    gamma: s.gammaG2,
    delta: s.deltaG2,
    ic: icPts.map(g1ToCoords),
  };
  const pk = {
    alphaG1: s.alphaG1,
    betaG1: s.betaG1,
    betaG2: s.betaG2,
    deltaG1: s.deltaG1,
    deltaG2: s.deltaG2,
    uG1: [g1ToCoords(L2G1), g1ToCoords(L1G1), g1ToCoords(G1.ZERO), g1ToCoords(G1.ZERO), g1ToCoords(G1.ZERO)],
    vG1: [g1ToCoords(G1.ZERO), g1ToCoords(G1.ZERO), g1ToCoords(L1G1), g1ToCoords(G1.ZERO), g1ToCoords(L2G1)],
    vG2: [g2ToCoords(G2.ZERO), g2ToCoords(G2.ZERO), g2ToCoords(L1G2), g2ToCoords(G2.ZERO), g2ToCoords(L2G2)],
    lG1: [g1ToCoords(l0G1)],
    hG1: g1ToCoords(hG1),
  };

  // End-to-end cryptographic self-test proving a valid witness satisfies the Groth16 pairing equation
  const c0 = 123456789n;
  const c1 = 987654321n;
  const w = [1n, c0, c1, mulR(c0, c1), 0n];
  const rBl = randScalar();
  const sBl = randScalar();
  const alphaPt = coordsToG1(pk.alphaG1);
  const beta1Pt = coordsToG1(pk.betaG1);
  const beta2Pt = coordsToG2(pk.betaG2);
  const gamma2Pt = coordsToG2(vk.gamma);
  const delta1Pt = coordsToG1(pk.deltaG1);
  const delta2Pt = coordsToG2(pk.deltaG2);

  let aPt = alphaPt.add(mulG1(delta1Pt, rBl));
  let b1Pt = beta1Pt.add(mulG1(delta1Pt, sBl));
  let b2Pt = beta2Pt.add(mulG2(delta2Pt, sBl));
  for (let i = 0; i < 5; i++) {
    aPt = aPt.add(mulG1(coordsToG1(pk.uG1[i], true), w[i]));
    b1Pt = b1Pt.add(mulG1(coordsToG1(pk.vG1[i], true), w[i]));
    b2Pt = b2Pt.add(mulG2(coordsToG2(pk.vG2[i], true), w[i]));
  }
  // Quotient polynomial scalar for w = [1, c0, c1, c0*c1, 0]:
  //   (L2 + c0*L1)*(c1*L1) - c0*c1*L1 = c1*(c0 - 1)*(X - 1)*(X - 2)
  const hCoeff = mulR(c1, subR(c0, 1n));
  const cPt = mulG1(aPt, sBl)
    .add(mulG1(b1Pt, rBl))
    .subtract(mulG1(delta1Pt, mulR(rBl, sBl)))
    .add(mulG1(hG1, hCoeff));

  let vkX = coordsToG1(vk.ic[0]);
  for (let i = 1; i <= 3; i++) vkX = vkX.add(mulG1(coordsToG1(vk.ic[i]), w[i]));
  const lhs = pairing(aPt, b2Pt);
  const rhs = Fp12.mul(Fp12.mul(pairing(alphaPt, beta2Pt), pairing(vkX, gamma2Pt)), pairing(cPt, delta2Pt));
  if (!Fp12.eql(lhs, rhs)) {
    throw new Error("Finalized keypair failed end-to-end Groth16 pairing self-test");
  }

  return {
    circuitId: CIRCUIT_ID,
    srsMode: "ceremony",
    contributorCount: check.roundCount,
    contributors: transcript.rounds.map((r) => ({ round: r.round, label: r.label, roundHash: r.roundHash })),
    transcriptHash: check.transcriptHash,
    generatedAt: new Date().toISOString(),
    vkDigest: computeVkDigest(vk),
    vk,
    pk,
  };
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , cmd, ...args] = process.argv;
  try {
    if (cmd === "init") {
      const out = path.resolve(getArg(args, "--out") || "round-0.json");
      const t = initTranscript();
      fs.writeFileSync(out, JSON.stringify(t, null, 2) + "\n", { mode: 0o600 });
      console.log(`Initialized MPC ceremony transcript: ${out}`);
      console.log(`genesisHash: ${t.genesisHash}`);
    } else if (cmd === "contribute") {
      const inFile = path.resolve(getArg(args, "--in") || "");
      const outFile = path.resolve(getArg(args, "--out") || "");
      const label = getArg(args, "--label") || `contributor-${Date.now()}`;
      if (!getArg(args, "--in") || !getArg(args, "--out")) {
        throw new Error("Usage: contribute --in <prev.json> --out <next.json> --label <name>");
      }
      const prev = JSON.parse(fs.readFileSync(inFile, "utf8"));
      const next = contributeTranscript(prev, label);
      fs.writeFileSync(outFile, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      console.log(`Added contribution round #${next.roundCount} (${label}) -> ${outFile}`);
      console.log(`transcriptHash: ${next.transcriptHash}`);
    } else if (cmd === "verify") {
      const inFile = path.resolve(getArg(args, "--in") || "");
      const t = JSON.parse(fs.readFileSync(inFile, "utf8"));
      const res = verifyTranscript(t);
      if (!res.ok) throw new Error(res.error);
      console.log(`OK: verified ${res.roundCount} contributor round(s). transcriptHash=${res.transcriptHash}`);
    } else if (cmd === "finalize") {
      const inFile = path.resolve(getArg(args, "--in") || "");
      const outFile = path.resolve(getArg(args, "--out") || "ftdp-groth16-ceremony-keypair.json");
      const rawMinC = getArg(args, "--min-contributors");
      let minC = 2;
      if (rawMinC !== undefined) {
        if (!/^\d+$/.test(rawMinC.trim())) {
          throw new Error(`Invalid --min-contributors "${rawMinC}" (expected positive integer)`);
        }
        minC = Number(rawMinC.trim());
        if (!Number.isSafeInteger(minC) || minC < 1) {
          throw new Error(`Invalid --min-contributors "${rawMinC}" (expected integer >= 1)`);
        }
      }
      const t = JSON.parse(fs.readFileSync(inFile, "utf8"));
      const keypair = finalizeTranscript(t, minC);
      fs.writeFileSync(outFile, JSON.stringify(keypair, null, 2) + "\n", { mode: 0o600 });
      console.log(`Finalized trapdoor-free keypair (${keypair.contributorCount} rounds) -> ${outFile}`);
      console.log(`vkDigest: ${keypair.vkDigest}`);
      console.log(`Next steps when ready to rotate live extensions:`);
      console.log(`  1. Upload ${outFile} to a private volume on Railway and set FTDP_ZK_CEREMONY_KEY_PATH + FTDP_RISC0_IMAGE_ID + FTDP_ZK_STRICT_CEREMONY=true`);
      console.log(`  2. Re-run: FTDP_ZK_CEREMONY_KEY_PATH=${outFile} node apps/passport-extension/scripts/build-zk-verifier.mjs`);
      console.log(`  3. Re-package & publish Chrome Web Store / Mozilla AMO extension updates`);
    } else {
      console.log("Usage: node node/scripts/groth16-mpc-ceremony.mjs <init|contribute|verify|finalize> ...");
      process.exit(1);
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
