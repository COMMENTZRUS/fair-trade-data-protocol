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
  if (parts.iv.length !== 12) {
    throw new Error("AES-256-GCM IV must be exactly 12 bytes");
  }
  if (parts.authTag.length !== 16) {
    throw new Error("AES-256-GCM authTag must be exactly 16 bytes");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, parts.iv, { authTagLength: 16 });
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
  const key = parseHexBytes(keyHex, 32, "AES-256-GCM keyHex");
  const iv = parseHexBytes(envelope.ivHex, 12, "Encrypted envelope ivHex");
  const authTag = parseHexBytes(envelope.authTagHex, 16, "Encrypted envelope authTagHex");
  const cleanCipherHex = String(envelope.ciphertextHex || "").trim().replace(/^0x/i, "");
  if (cleanCipherHex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(cleanCipherHex)) {
    throw new Error("Encrypted envelope ciphertextHex must be valid even-length hex");
  }
  const decrypted = aes256GcmDecrypt(
    key,
    {
      iv,
      authTag,
      ciphertext: Buffer.from(cleanCipherHex, "hex"),
    },
    expectedContext
  );
  return JSON.parse(decrypted.toString("utf8")) as T;
}

// ==================== ZERO-OPERATOR X25519 SEALED-ENVELOPE KEY WRAPPING ====================
// Allows a publisher or user to encrypt private datasets / memory vaults client-side and
// wrap ONLY the 32-byte AES-256-GCM DEK to each approved recipient's X25519 public key.
// Relay / storage nodes only ever hold ciphertext — replacing Lit Protocol for private sharing
// with zero external committees, zero extra tokens, and zero per-request fees.

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

export interface X25519KeyPair {
  publicKeyHex: string;
  privateKeyHex: string;
}

export interface WrappedDekEnvelope {
  version: "ftdp-x25519-wrap-v1";
  algorithm: "x25519-hkdf-sha256-aes256gcm";
  ephemeralPublicKeyHex: string;
  ivHex: string;
  authTagHex: string;
  wrappedKeyHex: string;
}

export interface SealedMultiRecipientEnvelope {
  version: "ftdp-sealed-v1";
  context: string;
  ciphertextEnvelope: EncryptedDatasetEnvelope;
  /** recipientId => X25519-wrapped 32-byte DEK */
  wrappedKeys: Record<string, WrappedDekEnvelope>;
}

function parseHexBytes(raw: string, expectedLen: number, label: string): Buffer {
  const cleaned = String(raw || "").trim().replace(/^0x/i, "");
  if (cleaned.length !== expectedLen * 2 || !/^[0-9a-f]+$/i.test(cleaned)) {
    throw new Error(`${label} must be exactly ${expectedLen} bytes (${expectedLen * 2} hex chars)`);
  }
  return Buffer.from(cleaned, "hex");
}

function importX25519PublicKey(publicKeyHex: string): crypto.KeyObject {
  const raw = parseHexBytes(publicKeyHex, 32, "X25519 publicKeyHex");
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

function importX25519PrivateKey(privateKeyHex: string): crypto.KeyObject {
  const raw = parseHexBytes(privateKeyHex, 32, "X25519 privateKeyHex");
  return crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
    format: "der",
    type: "pkcs8",
  });
}

/**
 * Generates an X25519 keypair as raw 32-byte hex strings for sealed-envelope sharing.
 */
export function generateX25519KeyPair(): X25519KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  return {
    publicKeyHex: spki.subarray(spki.length - 32).toString("hex"),
    privateKeyHex: pkcs8.subarray(pkcs8.length - 32).toString("hex"),
  };
}

/**
 * Derives the raw 32-byte X25519 public key hex from a raw 32-byte X25519 private key hex.
 */
export function deriveX25519PublicKeyHex(privateKeyHex: string): string {
  const priv = importX25519PrivateKey(privateKeyHex);
  const spki = crypto.createPublicKey(priv).export({ format: "der", type: "spki" });
  return spki.subarray(spki.length - 32).toString("hex");
}

/**
 * Wraps a 32-byte symmetric DEK for a single recipient X25519 public key using ephemeral DH
 * + HKDF-SHA256 (binding ephemeral pubkey, recipient pubkey, and `context`) + AES-256-GCM.
 */
export function wrapDekForRecipient(
  dekHex: string,
  recipientPublicKeyHex: string,
  context: string
): WrappedDekEnvelope {
  const dek = parseHexBytes(dekHex, 32, "dekHex");
  const recipientPub = importX25519PublicKey(recipientPublicKeyHex);
  const recipientPubHex = parseHexBytes(recipientPublicKeyHex, 32, "X25519 publicKeyHex").toString("hex");

  const eph = generateX25519KeyPair();
  const ephPriv = importX25519PrivateKey(eph.privateKeyHex);
  const shared = crypto.diffieHellman({ privateKey: ephPriv, publicKey: recipientPub });
  const kek = deriveHkdfAesKey(
    shared,
    "ftdp-x25519-wrap-v1",
    `${eph.publicKeyHex}:${recipientPubHex}:${context}`
  );
  const { iv, authTag, ciphertext } = aes256GcmEncrypt(kek, dek, context);

  return {
    version: "ftdp-x25519-wrap-v1",
    algorithm: "x25519-hkdf-sha256-aes256gcm",
    ephemeralPublicKeyHex: eph.publicKeyHex,
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    wrappedKeyHex: ciphertext.toString("hex"),
  };
}

/**
 * Unwraps an X25519-wrapped 32-byte DEK using the recipient's X25519 private key.
 */
export function unwrapDekForRecipient(
  wrapped: WrappedDekEnvelope,
  recipientPrivateKeyHex: string,
  expectedContext: string
): string {
  if (
    !wrapped ||
    wrapped.version !== "ftdp-x25519-wrap-v1" ||
    wrapped.algorithm !== "x25519-hkdf-sha256-aes256gcm"
  ) {
    throw new Error("Unsupported wrapped DEK envelope format");
  }
  const priv = importX25519PrivateKey(recipientPrivateKeyHex);
  const recipientPubHex = deriveX25519PublicKeyHex(recipientPrivateKeyHex);
  const ephPubBytes = parseHexBytes(wrapped.ephemeralPublicKeyHex, 32, "ephemeralPublicKeyHex");
  const ephPubHex = ephPubBytes.toString("hex");
  const ephPub = importX25519PublicKey(ephPubHex);

  const shared = crypto.diffieHellman({ privateKey: priv, publicKey: ephPub });
  const kek = deriveHkdfAesKey(
    shared,
    "ftdp-x25519-wrap-v1",
    `${ephPubHex}:${recipientPubHex}:${expectedContext}`
  );
  const dek = aes256GcmDecrypt(
    kek,
    {
      iv: parseHexBytes(wrapped.ivHex, 12, "wrapped DEK ivHex"),
      authTag: parseHexBytes(wrapped.authTagHex, 16, "wrapped DEK authTagHex"),
      ciphertext: parseHexBytes(wrapped.wrappedKeyHex, 32, "wrapped DEK wrappedKeyHex"),
    },
    expectedContext
  );
  return dek.toString("hex");
}

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertSafeRecipientId(recipientId: string): string {
  const rid = String(recipientId ?? "").trim();
  if (!rid) throw new Error("Recipient ID must be non-empty");
  if (FORBIDDEN_RECORD_KEYS.has(rid)) {
    throw new Error(`Forbidden recipient ID: '${rid}'`);
  }
  return rid;
}

/**
 * Encrypts `payload` once with a fresh random 256-bit DEK and wraps that DEK for each recipient.
 * Return `dekHex` so the data owner can grant additional recipients later without re-encrypting.
 */
export function sealZeroOperatorEnvelope(
  payload: unknown,
  recipients: Array<{ recipientId: string; publicKeyHex: string }>,
  context: string
): { envelope: SealedMultiRecipientEnvelope; dekHex: string } {
  if (!context || typeof context !== "string") {
    throw new Error("Sealed envelope context is required");
  }
  const dekHex = generateDatasetKeyHex();
  const ciphertextEnvelope = encryptDatasetPayload(payload, dekHex, context);
  const wrappedKeys: Record<string, WrappedDekEnvelope> = {};
  for (const r of recipients) {
    const rid = assertSafeRecipientId(r.recipientId);
    wrappedKeys[rid] = wrapDekForRecipient(dekHex, r.publicKeyHex, context);
  }
  return {
    dekHex,
    envelope: {
      version: "ftdp-sealed-v1",
      context,
      ciphertextEnvelope,
      wrappedKeys,
    },
  };
}

/**
 * Grants a new recipient access to an existing sealed envelope by wrapping only the 32-byte DEK.
 */
export function addRecipientToSealedEnvelope(
  envelope: SealedMultiRecipientEnvelope,
  dekHex: string,
  recipientId: string,
  recipientPublicKeyHex: string
): SealedMultiRecipientEnvelope {
  if (!envelope || envelope.version !== "ftdp-sealed-v1") {
    throw new Error("Unsupported FTDP sealed envelope version");
  }
  const rid = assertSafeRecipientId(recipientId);
  return {
    ...envelope,
    wrappedKeys: {
      ...envelope.wrappedKeys,
      [rid]: wrapDekForRecipient(dekHex, recipientPublicKeyHex, envelope.context),
    },
  };
}

/**
 * Decrypts a sealed zero-operator envelope client-side using the recipient's X25519 private key.
 */
export function openZeroOperatorEnvelope<T = unknown>(
  envelope: SealedMultiRecipientEnvelope,
  recipientId: string,
  recipientPrivateKeyHex: string,
  expectedContext: string
): T {
  if (!envelope || envelope.version !== "ftdp-sealed-v1") {
    throw new Error("Unsupported FTDP sealed envelope version");
  }
  if (envelope.context !== expectedContext) {
    throw new Error("Context mismatch on sealed FTDP envelope");
  }
  const rid = assertSafeRecipientId(recipientId);
  if (!envelope.wrappedKeys || !Object.prototype.hasOwnProperty.call(envelope.wrappedKeys, rid)) {
    throw new Error(`No wrapped key found for recipient '${rid}'`);
  }
  const wrapped = envelope.wrappedKeys[rid];
  if (!wrapped) {
    throw new Error(`No wrapped key found for recipient '${rid}'`);
  }
  const dekHex = unwrapDekForRecipient(wrapped, recipientPrivateKeyHex, expectedContext);
  return decryptDatasetPayload<T>(envelope.ciphertextEnvelope, dekHex, expectedContext);
}
