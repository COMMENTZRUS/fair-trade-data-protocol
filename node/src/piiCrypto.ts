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

/**
 * Per-deployment AES-256-GCM envelope encryption for FTDP PII compartments.
 * Derives an isolated 256-bit key per (masterKey, deploymentId, kmsKeyVersion) via HKDF-SHA256
 * and binds `deploymentId` as GCM Additional Authenticated Data (AAD) so ciphertext cannot be
 * replayed or decrypted across different Deployments.
 *
 * Also supports optional zero-knowledge-to-operator client-wrapped vault keys (`x-ftdp-user-vault-key`,
 * derived from a user wallet signature), which the node operator CANNOT decrypt without the user's key.
 */
export class PiiEnvelopeCrypto {
  private readonly masterKey: Buffer;
  public readonly keyVersion: string;
  public readonly isEphemeralKey: boolean;

  constructor(masterKeyHexOrUtf8?: string, keyVersion = "kms-v1") {
    this.keyVersion = keyVersion;
    if (masterKeyHexOrUtf8 && masterKeyHexOrUtf8.length > 0) {
      this.masterKey = crypto.createHash("sha256").update(masterKeyHexOrUtf8, "utf8").digest();
      this.isEphemeralKey = false;
    } else {
      this.masterKey = crypto.randomBytes(32);
      this.isEphemeralKey = true;
    }
  }

  private deriveDeploymentKey(deploymentId: string, version: string): Buffer {
    return deriveHkdfAesKey(
      this.masterKey,
      "ftdp-pii-vault-v1",
      `${deploymentId.toLowerCase()}:${version}`
    );
  }

  private deriveClientVaultKey(deploymentId: string, clientVaultKey: string): Buffer {
    const trimmed = clientVaultKey.trim();
    if (trimmed.length < 32) {
      throw new Error("Client vault key must be at least 32 characters");
    }
    const userRoot = crypto.createHash("sha256").update(trimmed, "utf8").digest();
    return deriveHkdfAesKey(
      userRoot,
      "ftdp-client-pii-vault-v1",
      `${deploymentId.toLowerCase()}:${CLIENT_WRAPPED_KEY_VERSION}`
    );
  }

  encrypt(deploymentId: string, pii: Record<string, unknown>): EncryptedPiiEnvelope {
    const key = this.deriveDeploymentKey(deploymentId, this.keyVersion);
    const plaintext = Buffer.from(JSON.stringify(pii), "utf8");
    const { iv, authTag, ciphertext } = aes256GcmEncrypt(key, plaintext, deploymentId.toLowerCase());

    return {
      piiCiphertext: `v1:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`,
      kmsKeyVersion: this.keyVersion,
    };
  }

  encryptWithClientKey(
    deploymentId: string,
    pii: Record<string, unknown>,
    clientVaultKey: string
  ): EncryptedPiiEnvelope {
    const key = this.deriveClientVaultKey(deploymentId, clientVaultKey);
    const plaintext = Buffer.from(JSON.stringify(pii), "utf8");
    const { iv, authTag, ciphertext } = aes256GcmEncrypt(key, plaintext, deploymentId.toLowerCase());

    return {
      piiCiphertext: `v1-client:${iv.toString("hex")}:${authTag.toString("hex")}:${ciphertext.toString("hex")}`,
      kmsKeyVersion: CLIENT_WRAPPED_KEY_VERSION,
    };
  }

  decrypt(deploymentId: string, piiCiphertext: string, kmsKeyVersion = this.keyVersion): Record<string, unknown> {
    if (piiCiphertext.startsWith("v1-client:")) {
      throw new Error("Cannot decrypt client-wrapped PII envelope without user vault key");
    }
    const parts = piiCiphertext.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error("Invalid PII ciphertext envelope format");
    }
    const [, ivHex, tagHex, ctHex] = parts;
    const key = this.deriveDeploymentKey(deploymentId, kmsKeyVersion);
    const decrypted = aes256GcmDecrypt(
      key,
      {
        iv: Buffer.from(ivHex, "hex"),
        authTag: Buffer.from(tagHex, "hex"),
        ciphertext: Buffer.from(ctHex, "hex"),
      },
      deploymentId.toLowerCase()
    );
    return JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;
  }

  decryptWithClientKey(
    deploymentId: string,
    piiCiphertext: string,
    clientVaultKey: string
  ): Record<string, unknown> {
    const parts = piiCiphertext.split(":");
    if (parts.length !== 4 || parts[0] !== "v1-client") {
      throw new Error("Invalid client-wrapped PII ciphertext envelope format");
    }
    const [, ivHex, tagHex, ctHex] = parts;
    const key = this.deriveClientVaultKey(deploymentId, clientVaultKey);
    const decrypted = aes256GcmDecrypt(
      key,
      {
        iv: Buffer.from(ivHex, "hex"),
        authTag: Buffer.from(tagHex, "hex"),
        ciphertext: Buffer.from(ctHex, "hex"),
      },
      deploymentId.toLowerCase()
    );
    return JSON.parse(decrypted.toString("utf8")) as Record<string, unknown>;
  }
}
