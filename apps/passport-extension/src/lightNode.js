/**
 * Fair Trade Data Passport — Browser Light Verification Node (Witness Engine v1.1.0, MIT)
 *
 * Ultra-lightweight cryptographic verifier that runs on a low-frequency 10-minute alarm:
 * 1. Fetches `GET /v1/passport/witness-bundle` (Data Union Consent Merkle Roots, schema hashes, and receipts).
 * 2. Independently checks every union enforces `piiFields === 0` and `zeroPiiGuaranteed === true`.
 * 3. Independently recomputes the canonical SHA-256 `networkDigest` via WebCrypto `crypto.subtle`.
 * 4. Rejects any tampered digest or PII violation (fail-closed), or submits a lightweight
 *    integrity attestation (`POST /v1/passport/attest`) earning +25 bonus USDC share units.
 */

const HEX32_RE = /^0x[0-9a-f]{64}$/i;

export async function sha256HexWebCrypto(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `0x${hex}`;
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
    ])
  );
  return sha256HexWebCrypto(canonical);
}

/**
 * Independently verifies a witness bundle inside the user's browser before attesting.
 */
export async function verifyWitnessBundle(bundle) {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.unions) || bundle.unions.length === 0) {
    return { valid: false, reason: "Empty or malformed witness bundle" };
  }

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
      return {
        valid: false,
        reason: `Invalid schemaHash for union "${u.unionId}"`,
      };
    }
    if (typeof u.consentRoot !== "string" || !HEX32_RE.test(u.consentRoot)) {
      return {
        valid: false,
        reason: `Invalid Consent Merkle Root for union "${u.unionId}"`,
      };
    }
  }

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

  return {
    valid: true,
    verifiedNetworkDigest: computedDigest,
    unionsVerified: bundle.unions.length,
    zeroPiiVerified: true,
    schemaIntegrityVerified: true,
  };
}
