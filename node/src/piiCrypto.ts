import crypto from "crypto";
import { aes256GcmDecrypt, aes256GcmEncrypt, deriveHkdfAesKey } from "@ftdp/sdk";

export const CLIENT_WRAPPED_KEY_VERSION = "client-wrapped-v1";

export interface EncryptedPiiEnvelope {
  piiCiphertext: string;
  kmsKeyVersion: string;
}

export function isEncryptedPiiEnvelope(obj: unknown): obj is EncryptedPiiEnvelope {
  if (!obj || typeof obj !== "object") return false;
  const rec = obj as Record<string, unknown>;
  return (
    typeof rec.piiCiphertext === "string" &&
    (rec.piiCiphertext.startsWith("v1:") || rec.piiCiphertext.startsWith("v1-client:")) &&
    typeof rec.kmsKeyVersion === "string"
  );
}

export interface PiiAadBinding {
  recordId?: string;
  uidHash?: string;
}

function shannonEntropyBitsPerChar(input: string): number {
  if (!input.length) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isHighEntropyClientVaultKey(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (trimmed.length < 32 || /[\s,]/.test(trimmed)) return false;
  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 10) return false;
  return shannonEntropyBitsPerChar(trimmed) >= 3.0;
}

function deriveMasterKeyHkdf(secret: string, version: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.from("ftdp-pii-master-salt-v1", "utf8"),
      Buffer.from(`master:${version}`, "utf8"),
      32
    )
  );
}

/**
 * Per-deployment AES-256-GCM envelope encryption for FTDP PII compartments.
 * Derives an isolated 256-bit key per (masterKeyRing[kmsKeyVersion], deploymentId, kmsKeyVersion)
 * via HKDF-SHA256 and binds `deploymentId` (plus optional `recordId` and `uidHash`) as GCM AAD
 * so ciphertext cannot be replayed or swapped across records or deployments.
 *
 * Also supports optional zero-knowledge-to-operator client-wrapped vault keys (`x-ftdp-user-vault-key`,
 * derived from a user wallet signature), which the node operator CANNOT decrypt without the user's key.
 */
export class PiiEnvelopeCrypto {
  private readonly masterKey: Buffer;
  private readonly legacyMasterKey?: Buffer;
  private readonly keyRing = new Map<string, Buffer>();
  private readonly legacyKeyRing = new Map<string, Buffer>();
  private warnedLegacyDecrypt = false;
  public readonly keyVersion: string;
  public readonly isEphemeralKey: boolean;

  constructor(masterKeyHexOrUtf8?: string, keyVersion = "kms-v1", keyRing?: Record<string, string>) {
    this.keyVersion = keyVersion;
    if (masterKeyHexOrUtf8 && masterKeyHexOrUtf8.length > 0) {
      this.masterKey = deriveMasterKeyHkdf(masterKeyHexOrUtf8, keyVersion);
      this.legacyMasterKey = crypto.createHash("sha256").update(masterKeyHexOrUtf8, "utf8").digest();
      this.isEphemeralKey = false;
    } else {
      this.masterKey = crypto.randomBytes(32);
      this.isEphemeralKey = true;
    }
    this.keyRing.set(keyVersion, this.masterKey);
    if (this.legacyMasterKey) this.legacyKeyRing.set(keyVersion, this.legacyMasterKey);

    const envRingRaw = (process.env.FTDP_PII_KEY_RING || "").trim();
    const sources: Array<Record<string, string>> = [];
    if (envRingRaw) {
      try {
        const parsed = JSON.parse(envRingRaw) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const valid: Record<string, string> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string" && v.length > 0) valid[k] = v;
          }
          sources.push(valid);
        }
      } catch {
        console.warn("[ftdp-node] Invalid FTDP_PII_KEY_RING JSON; ignoring key ring override.");
      }
    }
    if (keyRing) sources.push(keyRing);
    for (const src of sources) {
      for (const [ver, secret] of Object.entries(src)) {
        if (!ver || !secret) continue;
        this.keyRing.set(ver, deriveMasterKeyHkdf(secret, ver));
        this.legacyKeyRing.set(ver, crypto.createHash("sha256").update(secret, "utf8").digest());
      }
    }
  }

  private deriveDeploymentKey(deploymentId: string, version: string, useLegacy = false): Buffer {
    const root = useLegacy ? this.legacyKeyRing.get(version) : this.keyRing.get(version);
    if (!root) {
      throw new Error(`Unknown PII KMS key version: "${version}"`);
    }
    return deriveHkdfAesKey(
      root,
      "ftdp-pii-vault-v1",
      `${deploymentId.toLowerCase()}:${version}`
    );
  }

  private deriveClientVaultKey(deploymentId: string, clientVaultKey: string, useLegacy = false): Buffer {
    const trimmed = clientVaultKey.trim();
    if (!isHighEntropyClientVaultKey(trimmed)) {
      throw new Error(
        "Client vault key must be a high-entropy single token of at least 32 characters (256-bit random recommended)"
      );
    }
    const userRoot = useLegacy
      ? crypto.createHash("sha256").update(trimmed, "utf8").digest()
      : Buffer.from(
          crypto.hkdfSync(
            "sha256",
            Buffer.from(trimmed, "utf8"),
            Buffer.from("ftdp-client-pii-salt-v1", "utf8"),
            Buffer.from(`client:${deploymentId.toLowerCase()}`, "utf8"),
            32
          )
        );
    return deriveHkdfAesKey(
      userRoot,
      "ftdp-client-pii-vault-v1",
      `${deploymentId.toLowerCase()}:${CLIENT_WRAPPED_KEY_VERSION}`
    );
  }

  private buildAad(deploymentId: string, aadSuffix?: string, binding?: PiiAadBinding): string {
    let base = deploymentId.toLowerCase();
    if (aadSuffix) base = `${base}:${aadSuffix}`;
    if (binding?.recordId) base = `${base}:rid=${binding.recordId}`;
    if (binding?.uidHash) base = `${base}:uid=${binding.uidHash.toLowerCase()}`;
    return base;
  }

  private parseEnvelopeParts(
    piiCiphertext: string,
    expectedPrefix: "v1" | "v1-client"
  ): { iv: Buffer; authTag: Buffer; ciphertext: Buffer } {
    const parts = piiCiphertext.split(":");
    if (parts.length !== 4 || parts[0] !== expectedPrefix) {
      throw new Error(
        expectedPrefix === "v1-client"
          ? "Invalid client-wrapped PII ciphertext envelope format"
          : "Invalid PII ciphertext envelope format"
      );
    }
    const [, ivHex, tagHex, ctHex] = parts;
    if (!/^[0-9a-f]{24}$/i.test(ivHex)) {
      throw new Error("Invalid PII envelope IV length (expected 12 bytes)");
    }
    if (!/^[0-9a-f]{32}$/i.test(tagHex)) {
      throw new Error("Invalid PII envelope authTag length (expected 16 bytes)");
    }
    if (!/^(?:[0-9a-f]{2})*$/i.test(ctHex)) {
      throw new Error("Invalid PII envelope ciphertext encoding");
    }
    return {
      iv: Buffer.from(ivHex, "hex"),
      authTag: Buffer.from(tagHex, "hex"),
      ciphertext: Buffer.from(ctHex, "hex"),
    };
  }

  encrypt(
    deploymentId: string,
    pii: Record<string, unknown>,
    aadSuffix?: string,
    binding?: PiiAadBinding
  ): EncryptedPiiEnvelope {
    const key = this.deriveDeploymentKey(deploymentId, this.keyVersion);
    const plaintext = Buffer.from(JSON.stringify(pii), "utf8");
    const { iv, authTag, ciphertext } = aes256GcmEncrypt(
      key,
      plaintext,
      this.buildAad(deploymentId, aadSuffix, binding)
    );

    return {
      piiCiphertext: `v1:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`,
      kmsKeyVersion: this.keyVersion,
    };
  }

  encryptWithClientKey(
    deploymentId: string,
    pii: Record<string, unknown>,
    clientVaultKey: string,
    aadSuffix?: string,
    binding?: PiiAadBinding
  ): EncryptedPiiEnvelope {
    const key = this.deriveClientVaultKey(deploymentId, clientVaultKey);
    const plaintext = Buffer.from(JSON.stringify(pii), "utf8");
    const { iv, authTag, ciphertext } = aes256GcmEncrypt(
      key,
      plaintext,
      this.buildAad(deploymentId, aadSuffix, binding)
    );

    return {
      piiCiphertext: `v1-client:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`,
      kmsKeyVersion: CLIENT_WRAPPED_KEY_VERSION,
    };
  }

  decrypt(
    deploymentId: string,
    piiCiphertext: string,
    kmsKeyVersion = this.keyVersion,
    aadSuffix?: string,
    binding?: PiiAadBinding
  ): Record<string, unknown> {
    if (piiCiphertext.startsWith("v1-client:") || kmsKeyVersion === CLIENT_WRAPPED_KEY_VERSION) {
      throw new Error("Cannot decrypt client-wrapped PII envelope without user vault key");
    }
    if (!kmsKeyVersion || typeof kmsKeyVersion !== "string") {
      throw new Error("Missing kmsKeyVersion for PII envelope decryption");
    }
    const envelope = this.parseEnvelopeParts(piiCiphertext, "v1");
    const primaryAad = this.buildAad(deploymentId, aadSuffix, binding);
    const allowLegacyFallback = process.env.FTDP_ALLOW_LEGACY_PII_DECRYPT !== "false";
    const candidates: Array<{ useLegacyKey: boolean; aad: string; isLegacy: boolean }> = [
      { useLegacyKey: false, aad: primaryAad, isLegacy: false },
    ];
    // Backward-compatible fallback for legacy envelopes encrypted before recordId/uidHash AAD or HKDF master derivation
    if (allowLegacyFallback) {
      if (binding && (binding.recordId || binding.uidHash)) {
        candidates.push({ useLegacyKey: false, aad: this.buildAad(deploymentId, aadSuffix), isLegacy: true });
      }
      if (this.legacyKeyRing.has(kmsKeyVersion)) {
        candidates.push({ useLegacyKey: true, aad: primaryAad, isLegacy: true });
        if (binding && (binding.recordId || binding.uidHash)) {
          candidates.push({ useLegacyKey: true, aad: this.buildAad(deploymentId, aadSuffix), isLegacy: true });
        }
      }
    }
    let lastErr: unknown;
    for (const c of candidates) {
      try {
        const key = this.deriveDeploymentKey(deploymentId, kmsKeyVersion, c.useLegacyKey);
        const decrypted = aes256GcmDecrypt(key, envelope, c.aad);
        if (c.isLegacy && !this.warnedLegacyDecrypt) {
          this.warnedLegacyDecrypt = true;
          console.warn("[ftdp-node] Decrypted PII envelope using legacy key/AAD fallback; consider re-encrypting legacy vault records.");
        }
        return JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Failed to decrypt PII envelope");
  }

  decryptWithClientKey(
    deploymentId: string,
    piiCiphertext: string,
    clientVaultKey: string,
    aadSuffix?: string,
    binding?: PiiAadBinding
  ): Record<string, unknown> {
    const envelope = this.parseEnvelopeParts(piiCiphertext, "v1-client");
    const primaryAad = this.buildAad(deploymentId, aadSuffix, binding);
    const candidates: Array<{ useLegacyKey: boolean; aad: string }> = [
      { useLegacyKey: false, aad: primaryAad },
      { useLegacyKey: true, aad: primaryAad },
    ];
    if (binding && (binding.recordId || binding.uidHash)) {
      const legacyAad = this.buildAad(deploymentId, aadSuffix);
      candidates.push({ useLegacyKey: false, aad: legacyAad });
      candidates.push({ useLegacyKey: true, aad: legacyAad });
    }
    let lastErr: unknown;
    for (const c of candidates) {
      try {
        const key = this.deriveClientVaultKey(deploymentId, clientVaultKey, c.useLegacyKey);
        const decrypted = aes256GcmDecrypt(key, envelope, c.aad);
        return JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Failed to decrypt client-wrapped PII envelope");
  }
}
