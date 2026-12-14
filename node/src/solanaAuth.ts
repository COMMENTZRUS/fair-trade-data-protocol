import crypto from "crypto";
import { decodeBase58, encodeBase58 } from "@ftdp/sdk";

export { decodeBase58, encodeBase58 };

// Standard ASN.1 DER SubjectPublicKeyInfo prefix for raw 32-byte Ed25519 public keys
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Verifies a Solana Ed25519 off-chain message signature (Phantom / Solflare `signMessage`).
 * Accepts signatures encoded as base64, hex (128 chars), or base58 (64 bytes).
 */
export function verifySolanaEd25519Signature(
  publicKeyBase58: string,
  message: string,
  signature: string
): boolean {
  try {
    const pubBytes = decodeBase58(publicKeyBase58);
    if (pubBytes.length !== 32) return false;

    let sigBytes: Buffer;
    if (/^[0-9a-fA-F]{128}$/.test(signature)) {
      sigBytes = Buffer.from(signature, "hex");
    } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(signature) && Buffer.from(signature, "base64").length === 64) {
      sigBytes = Buffer.from(signature, "base64");
    } else {
      sigBytes = decodeBase58(signature);
    }
    if (sigBytes.length !== 64) return false;

    const keyObj = crypto.createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pubBytes]),
      format: "der",
      type: "spki",
    });
    return crypto.verify(null, Buffer.from(message, "utf8"), keyObj, sigBytes);
  } catch {
    return false;
  }
}
