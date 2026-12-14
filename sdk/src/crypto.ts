import crypto from "crypto";

export interface EncryptedDatasetEnvelope {
  version: "ftdp-enc-v1";
  algorithm: "aes-256-gcm";
  context: string;
  ivHex: string;
  authTagHex: string;
  ciphertextHex: string;
}

export interface Aes256GcmCipherParts {
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
}

/**
 * Shared HKDF-SHA256 256-bit key derivation primitive used across SDK dataset encryption
 * and `ftdp-node` per-deployment PII vault envelopes.
 */
export function deriveHkdfAesKey(
  masterKey: Buffer | string,
  salt: string,
  info: string
): Buffer {
  const ikm =
    typeof masterKey === "string"
      ? crypto.createHash("sha256").update(masterKey, "utf8").digest()
      : masterKey;
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      ikm,
      Buffer.from(salt, "utf8"),
      Buffer.from(info, "utf8"),
      32
    )
  );
}

/**
 * Low-level AES-256-GCM encrypt primitive with 12-byte random IV and UTF-8 AAD binding.
 */
export function aes256GcmEncrypt(
  key: Buffer,
  plaintext: Buffer,
  aad: string
): Aes256GcmCipherParts {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM key must be 32 bytes (64 hex chars)");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv,
    authTag: cipher.getAuthTag(),
    ciphertext,
  };
}

/**
 * Low-level AES-256-GCM decrypt primitive with strict 32-byte key check and UTF-8 AAD verification.
 */
export function aes256GcmDecrypt(
  key: Buffer,
  parts: Aes256GcmCipherParts,
  aad: string
): Buffer {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM key must be 32 bytes (64 hex chars)");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, parts.iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(parts.authTag);
  return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]);
}

/**
 * Generates a fresh 256-bit symmetric dataset key (hex string).
 */
export function generateDatasetKeyHex(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Derives a deterministic 256-bit subkey scoped to `(masterSecret, deploymentId, dataId)` via HKDF-SHA256.
 */
export function deriveScopedDatasetKeyHex(
  masterSecret: string,
  deploymentId: string,
  dataId: string
): string {
  const key = deriveHkdfAesKey(
    masterSecret,
    "ftdp-dataset-envelope-v1",
    `${deploymentId.toLowerCase()}:${dataId.toLowerCase()}`
  );
  return key.toString("hex");
}

/**
 * Client-side AES-256-GCM encryption for FTDP datasets stored on IPFS / Filecoin / DefraDB.
 * Binds `context` (e.g., `${deploymentId}:${dataId}`) as Additional Authenticated Data (AAD).
 */
export function encryptDatasetPayload(
  payload: unknown,
  keyHex: string,
  context: string
): EncryptedDatasetEnvelope {
  const key = Buffer.from(keyHex, "hex");
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const { iv, authTag, ciphertext } = aes256GcmEncrypt(key, plaintext, context);

  return {
    version: "ftdp-enc-v1",
    algorithm: "aes-256-gcm",
    context,
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    ciphertextHex: ciphertext.toString("hex"),
  };
}

/**
 * Decrypts and authenticates an FTDP client-side encrypted dataset envelope.
 */
export function decryptDatasetPayload<T = unknown>(
  envelope: EncryptedDatasetEnvelope,
  keyHex: string,
  expectedContext: string
): T {
  if (envelope.version !== "ftdp-enc-v1" || envelope.algorithm !== "aes-256-gcm") {
    throw new Error("Unsupported FTDP encryption envelope");
  }
  if (envelope.context !== expectedContext) {
    throw new Error("Context mismatch on encrypted FTDP envelope");
  }
  const key = Buffer.from(keyHex, "hex");
  const decrypted = aes256GcmDecrypt(
    key,
    {
      iv: Buffer.from(envelope.ivHex, "hex"),
      authTag: Buffer.from(envelope.authTagHex, "hex"),
      ciphertext: Buffer.from(envelope.ciphertextHex, "hex"),
    },
    expectedContext
  );
  return JSON.parse(decrypted.toString("utf8")) as T;
}
