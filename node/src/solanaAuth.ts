import crypto from "crypto";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, bigint>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, BigInt(idx)])
);

// Standard ASN.1 DER SubjectPublicKeyInfo prefix for raw 32-byte Ed25519 public keys
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function decodeBase58(input: string): Buffer {
  if (!input || typeof input !== "string") {
    throw new Error("Empty base58 string");
  }
  let num = 0n;
  for (const ch of input) {
    const digit = BASE58_MAP.get(ch);
    if (digit === undefined) {
      throw new Error(`Invalid base58 character: ${ch}`);
    }
    num = num * 58n + digit;
  }

  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === "1") leadingZeros += 1;
    else break;
  }

  let hex = num === 0n ? "" : num.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  const body = hex ? Buffer.from(hex, "hex") : Buffer.alloc(0);
  return Buffer.concat([Buffer.alloc(leadingZeros, 0), body]);
}

export function encodeBase58(buf: Buffer | Uint8Array): string {
  const bytes = Buffer.from(buf);
  let num = bytes.length ? BigInt("0x" + bytes.toString("hex")) : 0n;
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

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
