import crypto from "crypto";
import { scanForRawPii } from "./piiGuard";

export const ARDRIVE_TURBO_ENDPOINTS = [
  "https://upload.ardrive.io/v1/tx/solana",
  "https://turbo.ardrive.io/tx/solana",
] as const;

export const ARWEAVE_GATEWAY_BASE = "https://arweave.net";
export const ARWEAVE_FREE_MAX_BYTES = 95_000; // Strictly under ArDrive Turbo's 100 KB $0.00 subsidized limit

const ALLOWED_PUBLIC_ARWEAVE_KEYS = new Set([
  "format",
  "schema",
  "version",
  "piiFields",
  "zeroPiiGuaranteed",
  "networkDigest",
  "pinnedImageId",
  "groth16VkDigest",
  "unionCount",
  "unions",
  "unionId",
  "name",
  "consentRoot",
  "schemaHash",
  "claimDigest",
  "journalDigest",
  "outputDigest",
  "imageId",
  "proofMode",
  "groth16Verified",
  "starkVerified",
  "signalCount",
  "contributorCount",
  "timestamp",
  "consentRevocationRoot",
  "revokedCount",
  "revocations",
  "id",
  "userPubkeyHash",
  "consentHash",
  "timestampIso",
  "nonce",
  "source",
  "ingestedAt",
  "proverMode",
  "zkEngine",
  "boundlessRequired",
  "shareWeightsRoot",
  "epochId",
]);

export interface Ans104Tag {
  name: string;
  value: string;
}

export type DeepHashChunk = Buffer | DeepHashChunk[];

export interface ArweaveUploadResult {
  txId: string;
  arweaveUrl: string;
  endpoint: string;
  byteLength: number;
  schema: "ftdp-union-epoch-receipt.v1" | "ftdp-consent-revocation-root.v1";
  uploadedAt: number;
}

export type ArweaveAns104Signer =
  | {
      mode: "local-keypair";
      ownerPubkeyBytes: Buffer;
      privateKey: crypto.KeyObject;
    }
  | {
      mode: "privy-server-wallet";
      ownerPubkeyBytes: Buffer;
      signMessage: (messageBytes: Buffer) => Promise<Buffer>;
    };

/**
 * Avro zigzag variable-length integer encoding for non-negative integers (BigInt-safe).
 */
export function encodeZigZagVarint(value: number | bigint): Buffer {
  const n = BigInt(value);
  if (n < 0n) {
    throw new Error("ANS-104 tag length cannot be negative");
  }
  let v = n << 1n; // zigzag for non-negative integers
  const out: number[] = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

/**
 * Serializes ANS-104 tags using Apache Avro binary encoding:
 *   blockCount(zigzag) + [nameLen(zigzag), nameBytes, valLen(zigzag), valBytes]... + 0x00 terminator
 */
export function serializeAns104Tags(tags: Ans104Tag[]): Buffer {
  if (!tags || tags.length === 0) return Buffer.alloc(0);
  const parts: Buffer[] = [encodeZigZagVarint(tags.length)];
  for (const tag of tags) {
    const nameBytes = Buffer.from(tag.name, "utf8");
    const valueBytes = Buffer.from(tag.value, "utf8");
    parts.push(
      encodeZigZagVarint(nameBytes.length),
      nameBytes,
      encodeZigZagVarint(valueBytes.length),
      valueBytes
    );
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

function sha384(buf: Buffer): Buffer {
  return crypto.createHash("sha384").update(buf).digest();
}

/**
 * Official Arweave ANS-104 recursive SHA-384 Deep-Hash over nested Blob/List chunks.
 */
export function deepHash(data: DeepHashChunk): Buffer {
  if (Array.isArray(data)) {
    const listTag = Buffer.from(`list${data.length}`, "utf8");
    let acc = sha384(listTag);
    for (const item of data) {
      acc = sha384(Buffer.concat([acc, deepHash(item)]));
    }
    return acc;
  }
  const blobTag = Buffer.from(`blob${data.length}`, "utf8");
  return sha384(Buffer.concat([sha384(blobTag), sha384(data)]));
}

/**
 * Computes the 48-byte ANS-104 Deep-Hash signing digest for a Solana Ed25519 DataItem (signatureType = 2).
 */
export function buildAns104SigningPayload(params: {
  ownerPubkeyBytes: Buffer;
  serializedTags: Buffer;
  dataBytes: Buffer;
  targetBytes?: Buffer;
  anchorBytes?: Buffer;
}): Buffer {
  if (params.ownerPubkeyBytes.length !== 32) {
    throw new Error("Solana ANS-104 owner public key must be 32 bytes");
  }
  return deepHash([
    Buffer.from("dataitem", "utf8"),
    Buffer.from("1", "utf8"),
    Buffer.from("2", "utf8"), // ANS-104 signatureType 2 = Solana Ed25519
    params.ownerPubkeyBytes,
    params.targetBytes || Buffer.alloc(0),
    params.anchorBytes || Buffer.alloc(0),
    params.serializedTags,
    params.dataBytes,
  ]);
}

function writeU64LE(n: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(n), 0);
  return buf;
}

/**
 * Serializes a signed ANS-104 Solana Ed25519 DataItem (`signatureType = 2`).
 */
export function serializeSignedAns104DataItem(params: {
  signature64: Buffer;
  ownerPubkeyBytes: Buffer;
  tags: Ans104Tag[];
  serializedTags: Buffer;
  dataBytes: Buffer;
}): { rawDataItem: Buffer; txId: string } {
  if (params.signature64.length !== 64) {
    throw new Error("ANS-104 Solana Ed25519 signature must be 64 bytes");
  }
  if (params.ownerPubkeyBytes.length !== 32) {
    throw new Error("ANS-104 Solana owner pubkey must be 32 bytes");
  }
  const sigType = Buffer.alloc(2);
  sigType.writeUInt16LE(2, 0);

  const rawDataItem = Buffer.concat([
    sigType,
    params.signature64,
    params.ownerPubkeyBytes,
    Buffer.from([0x00]), // target present = false
    Buffer.from([0x00]), // anchor present = false
    writeU64LE(params.tags.length),
    writeU64LE(params.serializedTags.length),
    params.serializedTags,
    params.dataBytes,
  ]);

  // Arweave DataItem ID = base64url(SHA-256(signature))
  const txId = crypto.createHash("sha256").update(params.signature64).digest("base64url");
  return { rawDataItem, txId };
}

/**
 * Fail-closed privacy & size guard: strictly prevents raw user events, URLs, PII, or >95 KB blobs
 * from ever leaving ftdp-node toward public Arweave DA.
 */
export function assertPublicZeroPiiArweavePayload(payload: Record<string, unknown>): Buffer {
  if (payload.piiFields !== 0) {
    throw new Error("arweave_pii_forbidden: public Arweave artifact must enforce piiFields === 0");
  }
  const piiHit = scanForRawPii(payload, "arweave", 0, ALLOWED_PUBLIC_ARWEAVE_KEYS);
  if (piiHit) {
    throw new Error(`arweave_pii_forbidden: ${piiHit.field} (${piiHit.reason})`);
  }
  const json = JSON.stringify(payload);
  const dataBytes = Buffer.from(json, "utf8");
  if (dataBytes.length > ARWEAVE_FREE_MAX_BYTES) {
    throw new Error(
      `arweave_payload_too_large: ${dataBytes.length} bytes exceeds ${ARWEAVE_FREE_MAX_BYTES}-byte free Turbo limit`
    );
  }
  return dataBytes;
}

/**
 * Signs and uploads a strictly public zero-PII FTDP artifact to ArDrive Turbo (Arweave permanent DA).
 * Uses subsidized <100 KB tier ($0.00, no AR tokens required). Returns `null` gracefully on error
 * so Solana anchoring is never blocked by transient DA gateway issues.
 */
export async function uploadPublicArtifactToArweave(params: {
  schema: "ftdp-union-epoch-receipt.v1" | "ftdp-consent-revocation-root.v1";
  payload: Record<string, unknown>;
  networkDigest: string;
  signer: ArweaveAns104Signer;
  nowSec: number;
  fetchImpl?: typeof fetch;
  endpoints?: readonly string[];
  timeoutMs?: number;
}): Promise<ArweaveUploadResult | null> {
  // Always enforce zero-PII & size guard (throws synchronously on PII violations!)
  const dataBytes = assertPublicZeroPiiArweavePayload(params.payload);

  const tags: Ans104Tag[] = [
    { name: "Content-Type", value: "application/json" },
    { name: "App-Name", value: "Fair-Trade-Data-Protocol" },
    { name: "FTDP-Schema", value: params.schema },
    { name: "FTDP-PII-Fields", value: "0" },
    { name: "FTDP-Network-Digest", value: params.networkDigest.toLowerCase() },
  ];
  const serializedTags = serializeAns104Tags(tags);
  const deepHash48 = buildAns104SigningPayload({
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    serializedTags,
    dataBytes,
  });

  const signature64 =
    params.signer.mode === "local-keypair"
      ? crypto.sign(null, deepHash48, params.signer.privateKey)
      : await params.signer.signMessage(deepHash48);

  const { rawDataItem, txId } = serializeSignedAns104DataItem({
    signature64,
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    tags,
    serializedTags,
    dataBytes,
  });

  const doFetch = params.fetchImpl || fetch;
  const endpoints = params.endpoints || ARDRIVE_TURBO_ENDPOINTS;
  const timeoutMs = params.timeoutMs ?? 8000;

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
        },
        body: new Uint8Array(rawDataItem),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "ArDrive Turbo upload returned non-OK",
            endpoint,
            status: res.status,
            detail: errBody.slice(0, 200),
          })
        );
        continue;
      }
      const json = (await res.json().catch(() => null)) as { id?: string } | null;
      const finalTxId = typeof json?.id === "string" && json.id.trim() ? json.id.trim() : txId;
      return {
        txId: finalTxId,
        arweaveUrl: `${ARWEAVE_GATEWAY_BASE}/${finalTxId}`,
        endpoint,
        byteLength: rawDataItem.length,
        schema: params.schema,
        uploadedAt: params.nowSec,
      };
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "ArDrive Turbo upload attempt failed",
          endpoint,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}
