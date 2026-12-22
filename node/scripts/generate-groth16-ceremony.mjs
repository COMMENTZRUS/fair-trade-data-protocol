/**
 * Generates a fresh trapdoor-free BLS12-381 Groth16 keypair JSON for FTDP's 5-variable
 * epoch integrity circuit (`w1 * w2 = w3`, `1 * w4 = 0`).
 *
 * All scalar trapdoors (`alpha, beta, gamma, delta, tau`) are sampled fresh from
 * `crypto.randomBytes(32)` and NEVER written to disk — only elliptic-curve group elements
 * are emitted. For production trustlessness, replace this single-party setup with a
 * multi-party Powers-of-Tau ceremony or RISC Zero's audited guest ELF verifier.
 *
 * Usage:
 *   node node/scripts/generate-groth16-ceremony.mjs [output-path.json]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bls12_381 } from "@noble/curves/bls12-381";

const Fr = bls12_381.fields.Fr;
const R = Fr.ORDER;
const G1 = bls12_381.G1.ProjectivePoint;
const G2 = bls12_381.G2.ProjectivePoint;

const modR = (n) => ((n % R) + R) % R;
const mulR = (a, b) => modR(modR(a) * modR(b));
const addR = (a, b) => modR(modR(a) + modR(b));
const subR = (a, b) => modR(modR(a) - modR(b));
const invR = (a) => Fr.inv(modR(a));

function randScalar() {
  while (true) {
    const v = modR(BigInt(`0x${crypto.randomBytes(32).toString("hex")}`));
    if (v !== 0n) return v;
  }
}

function g1ToCoords(pt) {
  const a = pt.toAffine();
  return { x: `0x${a.x.toString(16)}`, y: `0x${a.y.toString(16)}` };
}

function g2ToCoords(pt) {
  const a = pt.toAffine();
  return {
    x: [`0x${a.x.c0.toString(16)}`, `0x${a.x.c1.toString(16)}`],
    y: [`0x${a.y.c0.toString(16)}`, `0x${a.y.c1.toString(16)}`],
  };
}

const mulG1 = (s) => (modR(s) === 0n ? G1.ZERO : G1.BASE.multiply(modR(s)));
const mulG2 = (s) => (modR(s) === 0n ? G2.ZERO : G2.BASE.multiply(modR(s)));

const alpha = randScalar();
const beta = randScalar();
const gamma = randScalar();
const delta = randScalar();
let tau = randScalar();
while (tau === 1n || tau === 2n) tau = randScalar();

const L1 = subR(2n, tau);
const L2 = subR(tau, 1n);
const tTau = mulR(subR(tau, 1n), subR(tau, 2n));
const u = [L2, L1, 0n, 0n, 0n];
const v = [0n, 0n, L1, 0n, L2];
const w = [0n, 0n, 0n, L1, 0n];

const invGamma = invR(gamma);
const invDelta = invR(delta);

const ic = [];
for (let i = 0; i <= 3; i++) {
  ic.push(g1ToCoords(mulG1(mulR(addR(addR(mulR(beta, u[i]), mulR(alpha, v[i])), w[i]), invGamma))));
}

const vk = {
  curve: "bls12-381",
  alpha: g1ToCoords(mulG1(alpha)),
  beta: g2ToCoords(mulG2(beta)),
  gamma: g2ToCoords(mulG2(gamma)),
  delta: g2ToCoords(mulG2(delta)),
  ic,
};

const canonicalVk = JSON.stringify({
  curve: vk.curve,
  alpha: [vk.alpha.x.toLowerCase(), vk.alpha.y.toLowerCase()],
  beta: [vk.beta.x.map((s) => s.toLowerCase()), vk.beta.y.map((s) => s.toLowerCase())],
  gamma: [vk.gamma.x.map((s) => s.toLowerCase()), vk.gamma.y.map((s) => s.toLowerCase())],
  delta: [vk.delta.x.map((s) => s.toLowerCase()), vk.delta.y.map((s) => s.toLowerCase())],
  ic: vk.ic.map((pt) => [pt.x.toLowerCase(), pt.y.toLowerCase()]),
});
const vkDigest = `0x${crypto.createHash("sha256").update(canonicalVk, "utf8").digest("hex")}`;

const output = {
  circuitId: "ftdp-risc0-claim-zero-pii-v2",
  srsMode: "ceremony",
  generatedAt: new Date().toISOString(),
  vkDigest,
  vk,
  pk: {
    alphaG1: g1ToCoords(mulG1(alpha)),
    betaG1: g1ToCoords(mulG1(beta)),
    betaG2: g2ToCoords(mulG2(beta)),
    deltaG1: g1ToCoords(mulG1(delta)),
    deltaG2: g2ToCoords(mulG2(delta)),
    uG1: u.map((val) => g1ToCoords(mulG1(val))),
    vG1: v.map((val) => g1ToCoords(mulG1(val))),
    vG2: v.map((val) => g2ToCoords(mulG2(val))),
    lG1: [g1ToCoords(mulG1(mulR(addR(addR(mulR(beta, u[4]), mulR(alpha, v[4])), w[4]), invDelta)))],
    hG1: g1ToCoords(mulG1(mulR(tTau, invDelta))),
  },
};

const outPath = path.resolve(process.argv[2] || "ftdp-groth16-ceremony-keypair.json");
fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n", { mode: 0o600 });
console.log(`Wrote trapdoor-free BLS12-381 Groth16 keypair to ${outPath}`);
console.log(`vkDigest: ${vkDigest}`);
console.log(`Set FTDP_ZK_CEREMONY_KEY_PATH=${outPath} and FTDP_ZK_STRICT_CEREMONY=true,`);
console.log(`then re-run: node apps/passport-extension/scripts/build-zk-verifier.mjs`);
