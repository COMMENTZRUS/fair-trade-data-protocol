/**
 * Living History App — Trustless Solana + RISC Zero + BLS12-381 Groth16 Light Verification Node (v3.13.0, MIT)
 *
 * Mathematically verifies FTDP Data Unions inside the user's browser with ZERO trust in the API server:
 * 1. Pins the RISC Zero guest `PINNED_RISC0_IMAGE_ID`, BLS12-381 Groth16 `PINNED_GROTH16_VK`,
 *    authorized Solana epoch anchor signer(s), and FTDP Solana Mainnet-Beta program IDs (`pinnedTrustAnchor.js`).
 * 2. Independently recomputes official RISC Zero v1.2 `tagged_struct` digests via WebCrypto SHA-256.
 * 3. Fails closed unless `groth16VkDigest`, fresh `timestamp`, 128-bit split-claim bounds, and the
 *    BLS12-381 Groth16 pairing proof ALL pass for every Data Union in the bundle.
 * 4. Cross-checks FTDP's live Solana Mainnet-Beta programs and SPL Memo instruction (never spoofable logs)
 *    against pinned signer pubkey(s) across 2 independent public Solana JSON-RPC endpoints.
 */

import { BLS12_381_FR_ORDER, verifyGroth16PairingProofBrowser } from "./bls12381Groth16.js";
import {
  PINNED_GROTH16_VK,
  PINNED_GROTH16_VK_DIGEST,
  PINNED_RISC0_IMAGE_ID,
  PINNED_SOLANA_MAINNET,
} from "./pinnedTrustAnchor.js";

const HEX32_RE = /^0x[0-9a-f]{64}$/i;
const ARWEAVE_TX_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;
const MAX_SPLIT_CLAIM_128 = 1n << 128n;
const ZERO32 = new Uint8Array(32);
const EPOCH_MEMO_STRICT_RE =
  /^ftdp:zk-epoch:v1\|(0x[0-9a-f]{64})\|img=(0x[0-9a-f]{32,64})\|vk=(0x[0-9a-f]{32,64})(?:\|rev=(0x[0-9a-f]{32,64}))?\|u=([0-9]+)\|pii=0(?:\|ar=([A-Za-z0-9_-]{43}))?$/i;

const PRIVATE_OR_METADATA_HOST_RE =
  /^(?:localhost|.*\.localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|0\.\d{1,3}\.\d{1,3}\.\d{1,3}|metadata\.google\.internal|metadata|.*\.local|.*\.internal|.*\.lan)$/i;

function isPrivateIpv4Octets(a, b) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateOrMappedIpv6(rawHost) {
  const bare = String(rawHost || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!bare.includes(":")) return false;
  if (bare === "::" || bare === "::1") return true;
  if (/^fe[89ab][0-9a-f]*:/i.test(bare) || /^f[cd][0-9a-f]*:/i.test(bare) || /^64:ff9b:/i.test(bare)) {
    return true;
  }
  let addr = bare;
  const v4Match = addr.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4Match) {
    const octs = v4Match.slice(1).map((x) => Number(x));
    if (octs.some((o) => o < 0 || o > 255)) return true;
    const hi = ((octs[0] << 8) | octs[1]).toString(16);
    const lo = ((octs[2] << 8) | octs[3]).toString(16);
    addr = addr.slice(0, -v4Match[0].length) + `${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return true;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const fillCount = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return false;
  if (fillCount < 0) return true;
  const groups = (halves.length === 2 ? [...left, ...Array(fillCount).fill("0"), ...right] : left).map((g) =>
    parseInt(g, 16)
  );
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return false;
  const isAllZeroPrefix = groups.slice(0, 5).every((g) => g === 0);
  if (isAllZeroPrefix && (groups[5] === 0xffff || groups[5] === 0)) return true;
  if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) return true;
  if (groups[0] === 0x2002) {
    const a = (groups[1] >> 8) & 0xff;
    const b = groups[1] & 0xff;
    if (isPrivateIpv4Octets(a, b)) return true;
  }
  return false;
}

/**
 * Validates a custom federated `ftdp-node` URL against SSRF, embedded credentials,
 * cleartext HTTP, and private/link-local/metadata/CGNAT/IPv4-mapped IPv6 addresses.
 */
export function validateCustomNodeUrl(rawUrl, allowLocalDev = false) {
  const candidate = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!candidate) return { ok: true, origin: "", permissionPattern: "" };
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: "Invalid node URL format." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Embedded credentials in custom node URL are prohibited." };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const bareIpv6 = host.replace(/^\[|\]$/g, "");
  const isIpv6Private = isPrivateOrMappedIpv6(host);
  const isLocalHost = host === "localhost" || host === "127.0.0.1" || bareIpv6 === "::1";

  if (parsed.protocol === "http:") {
    if (!allowLocalDev || !isLocalHost) {
      return { ok: false, error: "Custom ftdp-node URL must use https://." };
    }
  } else if (parsed.protocol !== "https:") {
    return { ok: false, error: "Custom ftdp-node URL must use https://." };
  }

  if (!allowLocalDev && (PRIVATE_OR_METADATA_HOST_RE.test(host) || isIpv6Private)) {
    return { ok: false, error: "Private, loopback, and metadata addresses are prohibited for custom node URLs." };
  }

  // Match pattern without port for Chrome MV3 permissions.request compatibility
  const permissionPattern = `${parsed.protocol}//${host}/*`;
  return { ok: true, origin: parsed.origin, host: parsed.host, permissionPattern };
}

/**
 * Builds canonical verified links strictly from validated IDs (never trusts arbitrary server URLs).
 */
export function buildSafeSolscanTxUrl(txSignature) {
  const s = String(txSignature || "").trim();
  return BASE58_SIG_RE.test(s) ? `https://solscan.io/tx/${s}` : null;
}

export function buildSafeArweaveUrl(txId) {
  const s = String(txId || "").trim();
  return ARWEAVE_TX_ID_RE.test(s) ? `https://arweave.net/${s}` : null;
}

function hexToBytes(hex) {
  const clean = String(hex || "").trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(clean)) {
    throw new Error(`Invalid 32-byte hex digest: ${String(hex).slice(0, 20)}`);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes) {
  return (
    "0x" +
    Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function sha256Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

export async function sha256HexWebCrypto(text) {
  const digest = await sha256Bytes(new TextEncoder().encode(text));
  return bytesToHex(digest);
}

/**
 * Official RISC Zero `tagged_struct(tag, down, data)` implemented in native WebCrypto SHA-256:
 *   SHA-256(SHA-256(tag) || down[0] || ... || down[k-1] || data || u16_le(down.length))
 */
export async function risc0TaggedStructWebCrypto(tag, downBuffers, dataBytes = new Uint8Array(0)) {
  const tagDigest = await sha256Bytes(new TextEncoder().encode(tag));
  const lenLe = new Uint8Array(2);
  lenLe[0] = downBuffers.length & 0xff;
  lenLe[1] = (downBuffers.length >> 8) & 0xff;
  return sha256Bytes(concatBytes([tagDigest, ...downBuffers, dataBytes, lenLe]));
}

/**
 * Independently computes the official RISC Zero `risc0.ReceiptClaim`, `risc0.Output`,
 * and Groth16 circuit public inputs `[c0, c1, (c0 * c1) mod Fr.ORDER]` inside the browser.
 */
export async function computeRisc0ReceiptClaimWebCrypto(imageIdHex, journalDigestHex) {
  const imageIdBuf = hexToBytes(imageIdHex);
  const journalBuf = hexToBytes(journalDigestHex);
  const postStateBuf = await risc0TaggedStructWebCrypto("risc0.SystemState", [ZERO32], new Uint8Array(4));
  const outputBuf = await risc0TaggedStructWebCrypto("risc0.Output", [journalBuf, ZERO32]);
  const claimBuf = await risc0TaggedStructWebCrypto(
    "risc0.ReceiptClaim",
    [ZERO32, imageIdBuf, postStateBuf, outputBuf],
    new Uint8Array(8)
  );
  const c0Hex = bytesToHex(claimBuf.slice(0, 16));
  const c1Hex = bytesToHex(claimBuf.slice(16, 32));
  const c0 = BigInt(c0Hex) % BLS12_381_FR_ORDER;
  const c1 = BigInt(c1Hex) % BLS12_381_FR_ORDER;
  const claimProd = (c0 * c1) % BLS12_381_FR_ORDER;

  return {
    outputDigest: bytesToHex(outputBuf),
    claimDigest: bytesToHex(claimBuf),
    splitClaim: [c0Hex, c1Hex],
    publicInputs: [c0, c1, claimProd],
  };
}

/**
 * Computes the exact canonical SHA-256 network digest matching `computeWitnessNetworkDigest` on ftdp-node.
 */
export async function computeWitnessBundleDigest(unions) {
  const canonical = JSON.stringify(
    unions.map((u) => [
      u.unionId,
      u.schemaHash,
      u.piiFields,
      u.zeroPiiGuaranteed,
      u.signalCount,
      u.consentRoot,
      u.latestReceiptId || "",
      u.latestJournalDigest || "",
      u.zkClaim?.imageId || "",
      u.zkClaim?.claimDigest || "",
    ])
  );
  return sha256HexWebCrypto(canonical);
}

/**
 * Independently verifies a RISC Zero + BLS12-381 Groth16 witness bundle inside the user's browser
 * against the extension's hardcoded `PINNED_RISC0_IMAGE_ID` and `PINNED_GROTH16_VK`.
 */
export async function verifyWitnessBundle(bundle, options = {}) {
  const expectedImageId = (options.pinnedImageId || PINNED_RISC0_IMAGE_ID).toLowerCase();
  const expectedVk = options.pinnedVk || PINNED_GROTH16_VK;
  const expectedVkDigest = (options.pinnedVkDigest || PINNED_GROTH16_VK_DIGEST).toLowerCase();

  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.unions) || bundle.unions.length === 0) {
    return { valid: false, reason: "Empty or malformed witness bundle" };
  }
  if (typeof bundle.pinnedImageId !== "string" || !HEX32_RE.test(bundle.pinnedImageId)) {
    return { valid: false, reason: "Missing or invalid pinned RISC Zero imageId in witness bundle" };
  }
  if (bundle.pinnedImageId.toLowerCase() !== expectedImageId) {
    return {
      valid: false,
      reason: `Untrusted RISC Zero imageId: server reported ${bundle.pinnedImageId.slice(0, 14)}..., expected hardcoded ${expectedImageId.slice(0, 14)}...`,
    };
  }
  // Fail closed on missing or mismatched Groth16 Verifying Key digest (C-3)
  if (
    typeof bundle.groth16VkDigest !== "string" ||
    !HEX32_RE.test(bundle.groth16VkDigest.trim()) ||
    bundle.groth16VkDigest.trim().toLowerCase() !== expectedVkDigest
  ) {
    return {
      valid: false,
      reason: "Missing or untrusted Groth16 Verifying Key digest — does not match hardcoded extension VK",
    };
  }
  // Fail closed on missing or stale/future witness bundle timestamp (C-3)
  if (typeof bundle.timestamp !== "number" || !Number.isFinite(bundle.timestamp)) {
    return { valid: false, reason: "Missing witness bundle timestamp" };
  }
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (bundle.timestamp < nowSec - 3600 || bundle.timestamp > nowSec + 300) {
    return { valid: false, reason: "Witness bundle timestamp outside allowed freshness window" };
  }

  const pairingStart = Date.now();
  let groth16PairingVerifiedCount = 0;

  for (const u of bundle.unions) {
    if (!u || typeof u !== "object") {
      return { valid: false, reason: "Malformed union entry in witness bundle" };
    }
    if (u.piiFields !== 0 || u.zeroPiiGuaranteed !== true) {
      return {
        valid: false,
        reason: `Zero-PII invariant failed for union "${u.unionId || "unknown"}"`,
      };
    }
    if (typeof u.schemaHash !== "string" || !HEX32_RE.test(u.schemaHash)) {
      return { valid: false, reason: `Invalid schemaHash for union "${u.unionId}"` };
    }
    if (typeof u.consentRoot !== "string" || !HEX32_RE.test(u.consentRoot)) {
      return { valid: false, reason: `Invalid Consent Merkle Root for union "${u.unionId}"` };
    }

    // 1. Recompute official RISC Zero ReceiptClaim against HARDCODED expectedImageId
    const zk = u.zkClaim;
    if (!zk || typeof zk !== "object" || !HEX32_RE.test(zk.imageId) || !HEX32_RE.test(zk.journalDigest)) {
      return { valid: false, reason: `Missing RISC Zero ReceiptClaim for union "${u.unionId}"` };
    }
    if (zk.imageId.toLowerCase() !== expectedImageId) {
      return {
        valid: false,
        reason: `RISC Zero imageId mismatch for union "${u.unionId}" against hardcoded trust anchor`,
      };
    }
    const recomputed = await computeRisc0ReceiptClaimWebCrypto(expectedImageId, zk.journalDigest);
    if (
      recomputed.outputDigest.toLowerCase() !== String(zk.outputDigest || "").toLowerCase() ||
      recomputed.claimDigest.toLowerCase() !== String(zk.claimDigest || "").toLowerCase()
    ) {
      return {
        valid: false,
        reason: `RISC Zero ReceiptClaim digest mismatch for union "${u.unionId}" — possible tampering`,
      };
    }

    // 2. Fail closed unless REAL 196-byte BLS12-381 Groth16 proof is present AND passes pairing check (C-3)
    const [c0, c1, claimProd] = recomputed.publicInputs;
    if (c0 < 0n || c0 >= MAX_SPLIT_CLAIM_128 || c1 < 0n || c1 >= MAX_SPLIT_CLAIM_128) {
      return { valid: false, reason: `Split-claim digest out of 128-bit range for union "${u.unionId}"` };
    }
    if (Array.isArray(zk.groth16PublicInputs)) {
      if (zk.groth16PublicInputs.length !== 3) {
        return { valid: false, reason: `Malformed groth16PublicInputs length for union "${u.unionId}"` };
      }
      try {
        const provided = zk.groth16PublicInputs.map((v) => BigInt(v));
        if (provided[0] !== c0 || provided[1] !== c1 || provided[2] !== claimProd) {
          return { valid: false, reason: `groth16PublicInputs mismatch for union "${u.unionId}"` };
        }
      } catch {
        return { valid: false, reason: `Malformed groth16PublicInputs scalar for union "${u.unionId}"` };
      }
    }
    if (!zk.groth16Proof || typeof zk.groth16Proof !== "object") {
      return {
        valid: false,
        reason: `Union "${u.unionId}" is missing required BLS12-381 Groth16 pairing proof`,
      };
    }
    const pairing = verifyGroth16PairingProofBrowser({
      vk: expectedVk,
      proof: zk.groth16Proof,
      publicInputs: recomputed.publicInputs,
    });
    if (!pairing.valid) {
      return {
        valid: false,
        reason: `In-browser BLS12-381 Groth16 pairing FAILED for union "${u.unionId}": ${pairing.reason || "invalid proof"}`,
      };
    }
    groth16PairingVerifiedCount += 1;
  }

  const pairingLatencyMs = Math.max(1, Date.now() - pairingStart);

  const computedDigest = await computeWitnessBundleDigest(bundle.unions);
  if (
    typeof bundle.networkDigest !== "string" ||
    computedDigest.toLowerCase() !== bundle.networkDigest.toLowerCase()
  ) {
    return {
      valid: false,
      reason: "Cryptographic networkDigest mismatch — possible tampering detected",
      computedDigest,
      expectedDigest: bundle.networkDigest,
    };
  }

  const srsMode = typeof bundle.srsMode === "string" && bundle.srsMode.trim()
    ? bundle.srsMode.trim()
    : "deterministic-dev-default";
  const ceremonyVerified = srsMode === "ceremony";
  if (options.requireCeremony && !ceremonyVerified) {
    return {
      valid: false,
      ceremonyVerified: false,
      srsMode,
      reason: `Untrusted Groth16 SRS mode "${srsMode}" — ceremony-verified SRS is required`,
    };
  }

  const latestAnchor = bundle.solanaAnchor?.latestEpochAnchor || null;
  const safeArweaveId = ARWEAVE_TX_ID_RE.test(String(bundle.arweaveTxId || latestAnchor?.arweaveTxId || ""))
    ? String(bundle.arweaveTxId || latestAnchor?.arweaveTxId)
    : null;
  return {
    valid: true,
    verifiedNetworkDigest: computedDigest,
    unionsVerified: bundle.unions.length,
    groth16VerifiedCount: groth16PairingVerifiedCount,
    groth16PairingVerifiedCount,
    pairingLatencyMs,
    pinnedTrustAnchorVerified: true,
    zeroPiiVerified: true,
    schemaIntegrityVerified: true,
    risc0ClaimsVerified: true,
    srsMode,
    ceremonyVerified,
    arweaveTxId: safeArweaveId,
    arweaveUrl: buildSafeArweaveUrl(safeArweaveId),
    solanaExplorerUrl: buildSafeSolscanTxUrl(latestAnchor?.txSignature),
    consentRevocationRoot: bundle.consentRevocationRoot || latestAnchor?.consentRevocationRoot || null,
    revokedCount: typeof bundle.revokedCount === "number" ? bundle.revokedCount : 0,
  };
}

/**
 * Helper to execute a single read-only Solana JSON-RPC call with timeout.
 */
async function solanaRpcCall(rpcUrl, method, params, fetchImpl, timeoutMs = 6000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const json = await res.json().catch(() => null);
    if (!json || json.error) return { ok: false, error: json?.error?.message || "rpc_error" };
    return { ok: true, result: json.result };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network_error" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Extracts Memo strings strictly from SPL Memo program instructions (NEVER spoofable `meta.logMessages`).
 */
function extractMemoTextFromSolanaTx(txResult) {
  if (!txResult || typeof txResult !== "object") return [];
  if (!txResult.meta || txResult.meta.err !== null) return [];
  const memos = [];
  const checkIx = (ix) => {
    if (
      ix &&
      (ix.programId === PINNED_SOLANA_MAINNET.memoProgramId || (ix.program === "spl-memo" && !ix.programId)) &&
      typeof ix.parsed === "string"
    ) {
      memos.push(ix.parsed);
    }
  };
  const ixs = txResult.transaction?.message?.instructions;
  if (Array.isArray(ixs)) {
    for (const ix of ixs) checkIx(ix);
  }
  const inner = txResult.meta?.innerInstructions;
  if (Array.isArray(inner)) {
    for (const grp of inner) {
      if (Array.isArray(grp?.instructions)) {
        for (const ix of grp.instructions) checkIx(ix);
      }
    }
  }
  return memos;
}

function extractTxFeePayerPubkey(txResult) {
  const keys = txResult?.transaction?.message?.accountKeys;
  if (!Array.isArray(keys) || keys.length === 0) return "";
  const first = keys[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof first.pubkey === "string") {
    return first.signer === false ? "" : first.pubkey;
  }
  return "";
}

/**
 * Cross-checks FTDP's pinned Solana Mainnet-Beta programs (and optional SPL Memo epoch anchor tx)
 * directly against 2 independent public Solana JSON-RPC endpoints.
 */
export async function verifySolanaMainnetCrossCheck(bundle, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const rpcs = Array.isArray(options.rpcs) && options.rpcs.length > 0 ? options.rpcs : PINNED_SOLANA_MAINNET.rpcs;
  const expectedAdminPid = PINNED_SOLANA_MAINNET.adminUnionProgramId;
  const expectedSplPid = PINNED_SOLANA_MAINNET.splUnionProgramId;
  const expectedSplitterPda = PINNED_SOLANA_MAINNET.panoramaSplitterPda;
  const expectedLoader = PINNED_SOLANA_MAINNET.bpfUpgradeableLoader;
  const authorizedSigners = new Set(
    Array.isArray(options.authorizedAnchorSigners)
      ? options.authorizedAnchorSigners
      : PINNED_SOLANA_MAINNET.authorizedAnchorSigners || []
  );
  if (authorizedSigners.size === 0) {
    return {
      valid: false,
      hardFailure: true,
      verified: false,
      reason: "authorizedAnchorSigners allowlist cannot be empty (fail closed)",
    };
  }
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const maxAnchorAgeSec = options.maxAnchorAgeSec ?? 7 * 86400;

  // Verify the server didn't try to spoof program IDs or splitter PDA in bundle.solanaAnchor
  const anchor = bundle?.solanaAnchor;
  if (anchor && typeof anchor === "object") {
    if (anchor.adminUnionProgramId && anchor.adminUnionProgramId !== expectedAdminPid) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        reason: `Solana adminUnionProgramId mismatch: server reported ${anchor.adminUnionProgramId}`,
      };
    }
    if (anchor.splUnionProgramId && anchor.splUnionProgramId !== expectedSplPid) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        reason: `Solana splUnionProgramId mismatch: server reported ${anchor.splUnionProgramId}`,
      };
    }
    if (anchor.splitterPda && anchor.splitterPda !== expectedSplitterPda) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        reason: `Solana splitterPda mismatch: server reported ${anchor.splitterPda}`,
      };
    }
  }

  const accountsToQuery = [expectedAdminPid, expectedSplPid, expectedSplitterPda];
  const latestEpochAnchor = anchor?.latestEpochAnchor || null;

  const perRpc = await Promise.all(
    rpcs.map(async (rpcUrl) => {
      const acctRes = await solanaRpcCall(
        rpcUrl,
        "getMultipleAccounts",
        [accountsToQuery, { encoding: "base64", commitment: "finalized" }],
        fetchImpl
      );
      if (!acctRes.ok || !Array.isArray(acctRes.result?.value)) {
        return { rpcUrl, reachable: false, error: acctRes.error || acctRes.status };
      }
      const [adminAcct, splAcct, splitterAcct] = acctRes.result.value;
      const slot = Number(acctRes.result?.context?.slot || 0);

      let memoAnchorCheck = null;
      if (latestEpochAnchor && typeof latestEpochAnchor.txSignature === "string" && latestEpochAnchor.txSignature) {
        const txRes = await solanaRpcCall(
          rpcUrl,
          "getTransaction",
          [latestEpochAnchor.txSignature, { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 }],
          fetchImpl
        );
        if (txRes.ok && txRes.result) {
          memoAnchorCheck = {
            found: true,
            succeeded: Boolean(txRes.result.meta && txRes.result.meta.err === null),
            signerPubkey: extractTxFeePayerPubkey(txRes.result),
            blockTime: typeof txRes.result.blockTime === "number" ? txRes.result.blockTime : null,
            memos: extractMemoTextFromSolanaTx(txRes.result),
          };
        } else if (txRes.ok && txRes.result === null) {
          memoAnchorCheck = { found: false, succeeded: false, signerPubkey: "", blockTime: null, memos: [] };
        } else {
          memoAnchorCheck = { rpcError: true, found: false, succeeded: false, signerPubkey: "", blockTime: null, memos: [] };
        }
      }

      return {
        rpcUrl,
        reachable: true,
        slot,
        adminValid: Boolean(adminAcct && adminAcct.executable === true && adminAcct.owner === expectedLoader),
        splValid: Boolean(splAcct && splAcct.executable === true && splAcct.owner === expectedLoader),
        splitterInitialized: Boolean(splitterAcct),
        splitterOwnerValid: splitterAcct ? splitterAcct.owner === expectedAdminPid : true,
        memoAnchorCheck,
      };
    })
  );

  const healthy = perRpc.filter((r) => r.reachable);
  if (healthy.length === 0) {
    return {
      valid: true,
      hardFailure: false,
      verified: false,
      rpcsReached: 0,
      rpcsQueried: rpcs.length,
      epochMemoVerified: false,
      epochMatchesLive: false,
      status: "offline",
    };
  }

  for (const r of healthy) {
    if (!r.adminValid || !r.splValid) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        rpcsReached: healthy.length,
        reason: `Solana Mainnet-Beta program verification FAILED on ${r.rpcUrl}`,
      };
    }
    if (r.splitterInitialized && !r.splitterOwnerValid) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        rpcsReached: healthy.length,
        reason: `Solana Splitter PDA owner mismatch on ${r.rpcUrl}`,
      };
    }
  }

  // Cross-RPC consensus check when 2+ independent RPCs answered
  if (healthy.length >= 2) {
    const slots = healthy.map((r) => r.slot).filter((s) => s > 0);
    if (slots.length >= 2) {
      const drift = Math.max(...slots) - Math.min(...slots);
      if (drift > 300) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: `Solana multi-RPC slot drift too wide (${drift} slots)`,
        };
      }
    }
  }

  // Verify on-chain SPL Memo anchor strictly (program instruction + pinned signer + blockTime + full-string regex)
  let epochMemoVerified = false;
  let arweaveMemoVerified = false;
  let epochMatchesLive = false;
  if (latestEpochAnchor?.txSignature) {
    const txSig = String(latestEpochAnchor.txSignature).trim();
    if (!BASE58_SIG_RE.test(txSig)) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        rpcsReached: healthy.length,
        reason: "Advertised Solana anchor txSignature is invalid Base58",
      };
    }
    const memoChecks = healthy.map((r) => r.memoAnchorCheck).filter((mc) => mc && !mc.rpcError);
    if (memoChecks.length === 0) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        rpcsReached: healthy.length,
        reason: "Could not retrieve advertised Solana epoch anchor transaction from any reached RPC",
      };
    }

    const liveDigestLower = String(bundle.networkDigest || "").toLowerCase();
    const anchoredDigestLower = String(latestEpochAnchor.networkDigest || "").toLowerCase();
    if (!HEX32_RE.test(anchoredDigestLower)) {
      return {
        valid: false,
        hardFailure: true,
        verified: false,
        rpcsReached: healthy.length,
        reason: "Invalid anchored epoch networkDigest",
      };
    }
    epochMatchesLive = Boolean(liveDigestLower && anchoredDigestLower === liveDigestLower);
    const expectedImgFull = PINNED_RISC0_IMAGE_ID.toLowerCase();
    const expectedVkFull = PINNED_GROTH16_VK_DIGEST.toLowerCase();
    const expectedArweaveId =
      typeof latestEpochAnchor.arweaveTxId === "string" ? latestEpochAnchor.arweaveTxId.trim() : "";

    for (const mc of memoChecks) {
      if (!mc.found || !mc.succeeded) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: `Anchored Solana Memo tx ${txSig.slice(0, 12)}... not finalized on-chain`,
        };
      }
      if (authorizedSigners.size === 0 || !authorizedSigners.has(mc.signerPubkey)) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: `Solana Memo anchor signed by unauthorized wallet "${mc.signerPubkey || "unknown"}"`,
        };
      }
      if (typeof mc.blockTime !== "number" || !Number.isFinite(mc.blockTime)) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: "Solana Memo anchor missing confirmed blockTime",
        };
      }
      if (mc.blockTime > nowSec + 300 || nowSec - mc.blockTime > maxAnchorAgeSec) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: "Solana Memo anchor blockTime is stale or outside allowed freshness window",
        };
      }

      let matchedMemo = false;
      let matchedAr = false;
      for (const memoStr of mc.memos) {
        const m = memoStr.trim().match(EPOCH_MEMO_STRICT_RE);
        if (!m) continue;
        const [, memoNet, memoImg, memoVk, , , memoAr] = m;
        const netOk = memoNet.toLowerCase() === anchoredDigestLower;
        const imgOk = expectedImgFull.startsWith(memoImg.toLowerCase());
        const vkOk = expectedVkFull.startsWith(memoVk.toLowerCase());
        if (netOk && imgOk && vkOk) {
          if (expectedArweaveId) {
            if (!memoAr || memoAr !== expectedArweaveId) continue;
            matchedAr = true;
          }
          matchedMemo = true;
          break;
        }
      }

      if (!matchedMemo) {
        return {
          valid: false,
          hardFailure: true,
          verified: false,
          rpcsReached: healthy.length,
          reason: "Solana SPL Memo instruction failed strict regex / digest / imageId / VK / Arweave check",
        };
      }
      if (expectedArweaveId && matchedAr) arweaveMemoVerified = true;
      epochMemoVerified = true;
    }
  }

  const safeArId = ARWEAVE_TX_ID_RE.test(String(latestEpochAnchor?.arweaveTxId || bundle.arweaveTxId || ""))
    ? String(latestEpochAnchor?.arweaveTxId || bundle.arweaveTxId)
    : null;

  return {
    valid: true,
    hardFailure: false,
    verified: true,
    rpcsReached: healthy.length,
    rpcsQueried: rpcs.length,
    slot: Math.max(...healthy.map((r) => r.slot || 0)),
    splitterInitialized: healthy.some((r) => r.splitterInitialized),
    epochMemoVerified,
    epochMatchesLive,
    arweaveMemoVerified,
    solanaExplorerUrl: buildSafeSolscanTxUrl(latestEpochAnchor?.txSignature),
    arweaveUrl: buildSafeArweaveUrl(safeArId),
    status: healthy.length >= 2 ? "multi-rpc-consensus" : "single-rpc-verified",
  };
}

/**
 * Validates a domain's `/.well-known/ftdp-consent.json` Post-SSL manifest locally
 * so the Living History sidebar can display the calm "Verified Permission" Second Padlock.
 */
export function validateConsentManifest(raw, expectedHostname) {
  if (!raw || typeof raw !== "object") return { valid: false, reason: "invalid_manifest" };
  if (raw.schema && raw.schema !== "ftdp-consent-manifest.v1") return { valid: false, reason: "bad_schema" };
  const domain = String(raw.domain || "").trim().toLowerCase().replace(/\.+$/, "");
  const expected = String(expectedHostname || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!domain || !expected) return { valid: false, reason: "missing_domain" };
  if (domain !== expected && domain !== expected.replace(/^www\./, "") && expected !== `www.${domain}`) {
    return { valid: false, reason: "domain_mismatch" };
  }
  const policyHash = String(raw.policyHash || "").trim().toLowerCase();
  if (!HEX32_RE.test(policyHash)) return { valid: false, reason: "invalid_policy_hash" };
  const nodeUrl = String(raw.ftdpNode || raw.endpoints?.ftdpNode || "").trim();
  if (!nodeUrl.startsWith("https://")) return { valid: false, reason: "insecure_node_url" };
  return {
    valid: true,
    domain,
    policyVersion: String(raw.policyVersion || ""),
    policyHash,
    tier: String(raw.tier || "free-community"),
    subProcessorCount: Array.isArray(raw.subProcessors) ? raw.subProcessors.length : Number(raw.subProcessorCount || 0),
    padlockLabel: "Verified Permission · 1-Click Revoke",
  };
}
