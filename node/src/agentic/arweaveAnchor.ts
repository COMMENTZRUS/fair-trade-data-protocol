import crypto from "crypto";
import { scanForRawPii } from "./piiGuard";

export const ARDRIVE_TURBO_ENDPOINTS = [
  "https://upload.ardrive.io/v1/tx/solana",
  "https://turbo.ardrive.io/tx/solana",
] as const;

export const ARWEAVE_GATEWAY_BASE = "https://arweave.net";
export const ARWEAVE_FREE_MAX_BYTES = 95_000; // Strictly under ArDrive Turbo's 100 KB $0.00 subsidized limit

const ARWEAVE_TX_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const HEX32_RE = /^0x[0-9a-f]{64}$/i;

const EPOCH_RECEIPT_ROOT_KEYS = new Set([
  "schema",
  "version",
  "proverMode",
  "srsMode",
  "proofModel",
  "zkEngine",
  "boundlessRequired",
  "networkDigest",
  "pinnedImageId",
  "groth16VkDigest",
  "consentRevocationRoot",
  "revokedCount",
  "unionCount",
  "piiFields",
  "zeroPiiGuaranteed",
  "timestamp",
  "unions",
]);

const EPOCH_RECEIPT_UNION_KEYS = new Set([
  "unionId",
  "name",
  "consentRoot",
  "schemaHash",
  "shareWeightsRoot",
  "consentRevocationRoot",
  "revokedExcludedCount",
  "signalCount",
  "piiFields",
  "claimDigest",
  "journalDigest",
  "outputDigest",
  "imageId",
  "proofMode",
  "groth16Verified",
  "starkVerified",
]);

const REVOCATION_ARTIFACT_ROOT_KEYS = new Set([
  "schema",
  "version",
  "piiFields",
  "networkDigest",
  "consentRevocationRoot",
  "revokedCount",
  "truncated",
  "revocations",
  "timestamp",
]);

const REVOCATION_ARTIFACT_ITEM_KEYS = new Set([
  "id",
  "unionId",
  "userPubkeyHash",
  "consentHash",
  "timestampIso",
  "source",
  "ingestedAt",
]);

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      throw new Error(`arweave_pii_forbidden: disallowed key "${path}.${k}" in public Arweave artifact`);
    }
  }
}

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
 * Fail-closed privacy & size guard: strictly prevents raw user events, URLs, PII, `.toJSON()` bypasses,
 * unknown nested keys, or >95 KB blobs from ever leaving ftdp-node toward public Arweave DA.
 */
export function assertPublicZeroPiiArweavePayload(payload: Record<string, unknown>): Buffer {
  let json: string;
  try {
    json = JSON.stringify(payload);
  } catch {
    throw new Error("arweave_pii_forbidden: payload is not safely JSON-serializable");
  }
  if (!json) {
    throw new Error("arweave_pii_forbidden: empty serialized payload");
  }
  const dataBytes = Buffer.from(json, "utf8");
  if (dataBytes.length > ARWEAVE_FREE_MAX_BYTES) {
    throw new Error(
      `arweave_payload_too_large: ${dataBytes.length} bytes exceeds ${ARWEAVE_FREE_MAX_BYTES}-byte free Turbo limit`
    );
  }

  // Re-parse serialized JSON so `.toJSON()` getters cannot inject unseen fields or PII after validation
  const plain = JSON.parse(json) as unknown;
  if (!plain || typeof plain !== "object" || Array.isArray(plain)) {
    throw new Error("arweave_pii_forbidden: public Arweave artifact must be a JSON object");
  }
  const root = plain as Record<string, unknown>;
  if (root.piiFields !== 0) {
    throw new Error("arweave_pii_forbidden: public Arweave artifact must enforce piiFields === 0");
  }

  const schema = root.schema;
  if (schema === "ftdp-union-epoch-receipt.v1") {
    assertAllowedKeys(root, EPOCH_RECEIPT_ROOT_KEYS, "arweave");
    if (root.unions !== undefined) {
      if (!Array.isArray(root.unions)) {
        throw new Error("arweave_pii_forbidden: unions must be an array");
      }
      for (let i = 0; i < root.unions.length; i++) {
        const u = root.unions[i];
        if (!u || typeof u !== "object" || Array.isArray(u)) {
          throw new Error(`arweave_pii_forbidden: unions[${i}] must be an object`);
        }
        const uObj = u as Record<string, unknown>;
        assertAllowedKeys(uObj, EPOCH_RECEIPT_UNION_KEYS, `arweave.unions[${i}]`);
        if (uObj.piiFields !== 0) {
          throw new Error(`arweave_pii_forbidden: unions[${i}].piiFields must equal 0`);
        }
      }
    }
    const piiHit = scanForRawPii(root, "arweave", 0, new Set([...EPOCH_RECEIPT_ROOT_KEYS, ...EPOCH_RECEIPT_UNION_KEYS]));
    if (piiHit) {
      throw new Error(`arweave_pii_forbidden: ${piiHit.field} (${piiHit.reason})`);
    }
  } else if (schema === "ftdp-consent-revocation-root.v1") {
    assertAllowedKeys(root, REVOCATION_ARTIFACT_ROOT_KEYS, "arweave");
    if (root.revocations !== undefined) {
      if (!Array.isArray(root.revocations)) {
        throw new Error("arweave_pii_forbidden: revocations must be an array");
      }
      for (let i = 0; i < root.revocations.length; i++) {
        const r = root.revocations[i];
        if (!r || typeof r !== "object" || Array.isArray(r)) {
          throw new Error(`arweave_pii_forbidden: revocations[${i}] must be an object`);
        }
        assertAllowedKeys(r as Record<string, unknown>, REVOCATION_ARTIFACT_ITEM_KEYS, `arweave.revocations[${i}]`);
      }
    }
    const piiHit = scanForRawPii(
      root,
      "arweave",
      0,
      new Set([...REVOCATION_ARTIFACT_ROOT_KEYS, ...REVOCATION_ARTIFACT_ITEM_KEYS])
    );
    if (piiHit) {
      throw new Error(`arweave_pii_forbidden: ${piiHit.field} (${piiHit.reason})`);
    }
  } else {
    const piiHit = scanForRawPii(root, "arweave", 0);
    if (piiHit) {
      throw new Error(`arweave_pii_forbidden: ${piiHit.field} (${piiHit.reason})`);
    }
    throw new Error(`arweave_pii_forbidden: unsupported or missing public Arweave schema "${String(schema || "")}"`);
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
  if (!HEX32_RE.test(params.networkDigest.trim())) {
    throw new Error("arweave_pii_forbidden: networkDigest tag must be a 32-byte 0x-prefixed hex digest");
  }
  // Ensure schema tag matches payload schema before validating
  const candidate = { ...params.payload, schema: params.payload.schema ?? params.schema };
  if (candidate.schema !== params.schema) {
    throw new Error("arweave_pii_forbidden: payload schema mismatch");
  }
  // Always enforce zero-PII & size guard (throws synchronously on PII violations!)
  const dataBytes = assertPublicZeroPiiArweavePayload(candidate);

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
  const timeoutMs = params.timeoutMs ?? 15_000;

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
      let json: { id?: unknown } | null = null;
      try {
        json = (await res.json()) as { id?: unknown };
      } catch {
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "ArDrive Turbo returned non-JSON 200 response",
            endpoint,
          })
        );
        continue;
      }
      const returnedId = typeof json?.id === "string" ? json.id.trim() : "";
      if (!ARWEAVE_TX_ID_RE.test(returnedId) || returnedId !== txId) {
        console.warn(
          JSON.stringify({
            level: "warn",
            msg: "ArDrive Turbo response id did not match locally signed ANS-104 txId",
            endpoint,
            expectedTxId: txId,
            returnedId: returnedId.slice(0, 64),
          })
        );
        continue;
      }
      return {
        txId,
        arweaveUrl: `${ARWEAVE_GATEWAY_BASE}/${txId}`,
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
