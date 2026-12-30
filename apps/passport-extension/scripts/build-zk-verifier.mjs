/**
 * Builds the browser-ready pure-JS BLS12-381 Groth16 pairing verifier (`src/bls12381Groth16.js`)
 * and emits the hardcoded cryptographic trust anchor (`src/pinnedTrustAnchor.js`) matching `ftdp-node`.
 *
 * Output is clean, readable, non-minified ESM (zero WASM, zero eval, zero new Function) for
 * transparent Chrome Web Store and Mozilla Add-ons (AMO) code review.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..", "..");
const nodeRoot = path.join(repoRoot, "node");
const portalRoot = path.join(repoRoot, "apps", "portal");

const requireFromPortal = createRequire(path.join(portalRoot, "package.json"));
const requireFromNode = createRequire(path.join(nodeRoot, "package.json"));

const esbuild = requireFromPortal("esbuild");
const { getFtdpGroth16Keypair } = requireFromNode("./dist/agentic/groth16Prover.js");
const { resolvePinnedImageId, RISC0_CLAIM_SPEC, RISC0_GROTH16_SELECTOR } = requireFromNode("./dist/agentic/risc0Verifier.js");
const { computeVerifyingKeyDigest, SOLANA_MEMO_PROGRAM_ID, SOLANA_EPOCH_MEMO_PREFIX } = requireFromNode("./dist/agentic/solanaAnchor.js");
const { getMainnetProgramsMetadata } = requireFromNode("./dist/agentic/agenticStore.js");

// 1. Emit src/pinnedTrustAnchor.js directly from compiled ftdp-node constants
const kp = getFtdpGroth16Keypair();
const vkDigest = computeVerifyingKeyDigest(kp.vk);
const pinnedImageId = resolvePinnedImageId();
const progs = getMainnetProgramsMetadata();

const trustAnchorSource = `/**
 * Hardcoded Cryptographic Trust Anchor for Living History App v3.14.0 (MIT)
 *
 * Pinned directly inside the signed browser extension so even a compromised API server
 * CANNOT forge a passing BLS12-381 Groth16 proof, substitute an untrusted verifying key,
 * swap the RISC Zero guest imageId, spoof authorized epoch anchor signers, or swap
 * FTDP's live Solana Mainnet-Beta programs.
 *
 * Generated deterministically from @ftdp/node via \`scripts/build-zk-verifier.mjs\`.
 */

export const PINNED_RISC0_CLAIM_SPEC = ${JSON.stringify(RISC0_CLAIM_SPEC)};
export const PINNED_RISC0_GROTH16_SELECTOR = ${JSON.stringify(RISC0_GROTH16_SELECTOR)};
export const PINNED_RISC0_IMAGE_ID = ${JSON.stringify(pinnedImageId)};
export const PINNED_GROTH16_CIRCUIT_ID = ${JSON.stringify(kp.circuitId)};
export const PINNED_GROTH16_VK_DIGEST = ${JSON.stringify(vkDigest)};
export const PINNED_GROTH16_SRS_MODE = ${JSON.stringify(kp.srsMode)};
export const PINNED_GROTH16_SOUNDNESS = ${JSON.stringify(kp.soundness)};
export const PINNED_GROTH16_TRANSCRIPT_HASH = ${JSON.stringify(kp.transcriptHash || null)};
export const PINNED_GROTH16_CONTRIBUTOR_COUNT = ${JSON.stringify(typeof kp.contributorCount === "number" ? kp.contributorCount : 0)};

export const PINNED_GROTH16_VK = ${JSON.stringify(kp.vk, null, 2)};

export const PINNED_SOLANA_MAINNET = {
  cluster: "mainnet-beta",
  bpfUpgradeableLoader: "BPFLoaderUpgradeab1e11111111111111111111111",
  adminUnionProgramId: ${JSON.stringify(progs.adminUnionMainnet)},
  splUnionProgramId: ${JSON.stringify(progs.splUnionMainnet)},
  panoramaSplitterPda: ${JSON.stringify(progs.panoramaSplitterPdaMainnet)},
  usdcMint: ${JSON.stringify(progs.usdcMintMainnet)},
  memoProgramId: ${JSON.stringify(SOLANA_MEMO_PROGRAM_ID)},
  memoPrefix: ${JSON.stringify(SOLANA_EPOCH_MEMO_PREFIX)},
  authorizedAnchorSigners: [
    "CxJVSqLVDwMEEaWJEH57hrLYdShBSFsYqqNJ3wfj6Uis",
  ],
  rpcs: [
    "https://api.mainnet-beta.solana.com",
    "https://api.tatum.io/v3/blockchain/node/solana-mainnet",
  ],
};

// Optional pinned Ed25519 public key(s) (64-char hex) for Quiet OfferBox catalog verification.
// ftdp-node derives its key per deployment via HKDF(epochNoiseSecret, "ftdp:retargeting-catalog:v1").
// When populated, verifyOfferCatalogSignature fails closed on any unpinned key.
// When empty, signatures are verified on-fetch (catalogPinned: false) rather than bricking OfferBox.
export const PINNED_RETARGETING_CATALOG_PUBKEYS = [
  "560655bad9f4841677a83375abefd5c8590f8096acef1d20bc7f2e07fa4e8beb",
];

// Independent federated ftdp-node / defradb.rs watchtower endpoints cross-checked by the
// Light Verification Node (no WebRTC/P2P gossip; zero user-to-user IP exposure).
// Add verified independent community replica origins here as they come online.
export const PINNED_FEDERATED_WATCHTOWER_NODES = [
  "https://ftdp-node-production.up.railway.app",
];
`;

const trustAnchorPath = path.join(extRoot, "src", "pinnedTrustAnchor.js");
fs.writeFileSync(trustAnchorPath, trustAnchorSource, "utf8");
console.log(\`Wrote \${trustAnchorPath} (VK digest: \${vkDigest}, srsMode: \${kp.srsMode})\`);

// 2. Bundle @noble/curves/bls12-381 + verifyGroth16PairingProofBrowser into clean unminified ESM
const entrySource = `
import { bls12_381 } from "@noble/curves/bls12-381";

export const BLS12_381_FR_ORDER = bls12_381.fields.Fr.ORDER;

function parseG1(coords) {
  if (!coords || typeof coords.x !== "string" || typeof coords.y !== "string") {
    throw new Error("Malformed G1 affine coordinates");
  }
  const pt = bls12_381.G1.ProjectivePoint.fromAffine({
    x: BigInt(coords.x),
    y: BigInt(coords.y),
  });
  pt.assertValidity();
  if (pt.equals(bls12_381.G1.ProjectivePoint.ZERO)) {
    throw new Error("G1 point at infinity (ZERO) is rejected");
  }
  return pt;
}

function parseG2(coords) {
  if (
    !coords ||
    !Array.isArray(coords.x) ||
    coords.x.length !== 2 ||
    !Array.isArray(coords.y) ||
    coords.y.length !== 2
  ) {
    throw new Error("Malformed G2 affine coordinates");
  }
  const pt = bls12_381.G2.ProjectivePoint.fromAffine({
    x: { c0: BigInt(coords.x[0]), c1: BigInt(coords.x[1]) },
    y: { c0: BigInt(coords.y[0]), c1: BigInt(coords.y[1]) },
  });
  pt.assertValidity();
  if (pt.equals(bls12_381.G2.ProjectivePoint.ZERO)) {
    throw new Error("G2 point at infinity (ZERO) is rejected");
  }
  return pt;
}

/**
 * Verifies a 196-byte BLS12-381 Groth16 SNARK proof natively inside Chrome, Brave, or Firefox:
 *   e(A, B) == e(alpha, beta) * e(vk_x, gamma) * e(C, delta)
 * where vk_x = IC[0] + sum(publicInputs[i] * IC[i + 1]).
 */
export function verifyGroth16PairingProofBrowser({ vk, proof, publicInputs }) {
  if (!vk || !proof || !Array.isArray(publicInputs)) {
    return { valid: false, reason: "Missing vk, proof, or publicInputs" };
  }
  if (!Array.isArray(vk.ic) || vk.ic.length !== publicInputs.length + 1) {
    return {
      valid: false,
      reason: \`VK IC length (\${vk.ic?.length ?? 0}) must equal publicInputs.length + 1 (\${publicInputs.length + 1})\`,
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

    let vkX = parseG1(vk.ic[0]);
    for (let i = 0; i < publicInputs.length; i++) {
      const scalar = typeof publicInputs[i] === "bigint" ? publicInputs[i] : BigInt(publicInputs[i]);
      if (scalar < 0n || scalar >= BLS12_381_FR_ORDER) {
        return {
          valid: false,
          reason: \`Public input[\${i}] out of BLS12-381 scalar field range [0, r)\`,
        };
      }
      if (scalar !== 0n) {
        vkX = vkX.add(parseG1(vk.ic[i + 1]).multiply(scalar));
      }
    }

    const lhs = bls12_381.pairing(pA, pB);
    const eAlphaBeta = bls12_381.pairing(alpha, beta);
    const eVkXGamma = bls12_381.pairing(vkX, gamma);
    const eCDelta = bls12_381.pairing(pC, delta);
    const rhs = bls12_381.fields.Fp12.mul(bls12_381.fields.Fp12.mul(eAlphaBeta, eVkXGamma), eCDelta);

    const ok = bls12_381.fields.Fp12.eql(lhs, rhs);
    return ok ? { valid: true } : { valid: false, reason: "BLS12-381 Groth16 pairing equation failed" };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "Groth16 verification error",
    };
  }
}
`;

const outPath = path.join(extRoot, "src", "bls12381Groth16.js");
await esbuild.build({
  stdin: {
    contents: entrySource,
    resolveDir: nodeRoot,
    sourcefile: "bls12381Groth16-entry.js",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120", "firefox140"],
  minify: false,
  treeShaking: true,
  legalComments: "none",
  outfile: outPath,
  banner: {
    js: "// Bundled pure-JS BLS12-381 Groth16 pairing verifier (@noble/curves MIT, unminified for store review).",
  },
});

let builtCode = fs.readFileSync(outPath, "utf8");
// Strip esbuild relative source-path comments so zero local workstation paths ship in store ZIPs
builtCode = builtCode
  .split(/\r?\n/)
  .filter((line) => !/^\s*\/\/\s*(?:\.\.\/|node_modules\/|[A-Za-z]:\\|\/Users\/|\/home\/)/.test(line))
  .join("\n");
fs.writeFileSync(outPath, builtCode, "utf8");

const hasEval = /\beval\s*\(|new\s+Function\s*\(/i.test(builtCode);
const hasLocalPath = /\.gemini|C:\\Users|\/Users\/|\.\.\/\.\.\//i.test(builtCode);
console.log(
  `Built ${outPath} (${Buffer.byteLength(builtCode, "utf8")} bytes, eval/Function: ${hasEval ? "FOUND!" : "CLEAN"}, localPaths: ${hasLocalPath ? "FOUND!" : "CLEAN"})`
);
if (hasEval) {
  throw new Error("Bundled verifier must not contain eval() or new Function()");
}
if (hasLocalPath) {
  throw new Error("Bundled verifier must not contain local workstation paths");
}
