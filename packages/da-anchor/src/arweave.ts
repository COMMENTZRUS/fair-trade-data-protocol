import crypto from "crypto";
import { isValidArweaveTxId } from "./encoding";

export const ARDRIVE_TURBO_ENDPOINTS = [
  "https://upload.ardrive.io/v1/tx/solana",
  "https://turbo.ardrive.io/tx/solana",
] as const;

export const ARWEAVE_GATEWAY_BASE = "https://arweave.net";
export const ARWEAVE_FREE_MAX_BYTES = 95_000;
const MAX_ARWEAVE_FETCH_BYTES = 512_000;

export interface Ans104Tag {
  name: string;
  value: string;
}

export type DeepHashChunk = Buffer | DeepHashChunk[];

export type Ans104Signer =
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

export interface TurboUploadResult {
  txId: string;
  arweaveUrl: string;
  endpoint: string;
  byteLength: number;
  dataByteLength: number;
}

export function arweaveTxUrl(txId: string, gatewayBase = ARWEAVE_GATEWAY_BASE): string {
  const cleanBase = gatewayBase.trim().replace(/\/+$/, "");
  return `${cleanBase}/${encodeURIComponent(txId.trim())}`;
}

/**
 * Avro zigzag variable-length integer encoding for non-negative integers (BigInt-safe).
 */
export function encodeZigZagVarint(value: number | bigint): Buffer {
  const n = BigInt(value);
  if (n < 0n) {
    throw new Error("ANS-104 tag length cannot be negative");
  }
  let v = n << 1n;
  const out: number[] = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

/**
 * Serializes ANS-104 tags using canonical Apache Avro binary encoding.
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
    Buffer.from("2", "utf8"),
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
    Buffer.from([0x00]),
    Buffer.from([0x00]),
    writeU64LE(params.tags.length),
    writeU64LE(params.serializedTags.length),
    params.serializedTags,
    params.dataBytes,
  ]);

  const txId = crypto.createHash("sha256").update(params.signature64).digest("base64url");
  return { rawDataItem, txId };
}

/**
 * Builds and signs an ANS-104 DataItem (signatureType = 2 = Solana Ed25519).
 */
export async function signAndBuildAns104DataItem(params: {
  dataBytes: Buffer;
  tags: Ans104Tag[];
  signer: Ans104Signer;
}): Promise<{ rawDataItem: Buffer; txId: string }> {
  const serializedTags = serializeAns104Tags(params.tags);
  const deepHash48 = buildAns104SigningPayload({
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    serializedTags,
    dataBytes: params.dataBytes,
  });
  const signature64 =
    params.signer.mode === "local-keypair"
      ? crypto.sign(null, deepHash48, params.signer.privateKey)
      : await params.signer.signMessage(deepHash48);
  return serializeSignedAns104DataItem({
    signature64,
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    tags: params.tags,
    serializedTags,
    dataBytes: params.dataBytes,
  });
}

/**
 * Uploads a signed ANS-104 DataItem to ArDrive Turbo endpoints with strict response-ID matching.
 * Gracefully returns `null` if all endpoints fail or return invalid responses.
 */
export async function uploadAns104ToTurbo(params: {
  dataBytes: Buffer;
  tags: Ans104Tag[];
  signer: Ans104Signer;
  endpoints?: readonly string[];
  gatewayBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxDataBytes?: number;
  onWarn?: (event: Record<string, unknown>) => void;
}): Promise<TurboUploadResult | null> {
  if (params.maxDataBytes !== undefined && params.dataBytes.length > params.maxDataBytes) {
    throw new Error(
      `arweave_payload_too_large: ${params.dataBytes.length} bytes exceeds ${params.maxDataBytes}-byte limit`
    );
  }
  const { rawDataItem, txId } = await signAndBuildAns104DataItem({
    dataBytes: params.dataBytes,
    tags: params.tags,
    signer: params.signer,
  });

  const doFetch = params.fetchImpl || fetch;
  const endpoints = params.endpoints || ARDRIVE_TURBO_ENDPOINTS;
  const timeoutMs = params.timeoutMs ?? 15_000;
  const warn =
    params.onWarn || ((event) => console.warn(JSON.stringify({ level: "warn", ...event })));

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(rawDataItem),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        warn({
          msg: "ArDrive Turbo upload returned non-OK",
          endpoint,
          status: res.status,
          detail: errBody.slice(0, 200),
        });
        continue;
      }
      let json: { id?: unknown } | null = null;
      try {
        json = (await res.json()) as { id?: unknown };
      } catch {
        warn({ msg: "ArDrive Turbo returned non-JSON 200 response", endpoint });
        continue;
      }
      const returnedId = typeof json?.id === "string" ? json.id.trim() : "";
      if (!isValidArweaveTxId(returnedId) || returnedId !== txId) {
        warn({
          msg: "ArDrive Turbo response id did not match locally signed ANS-104 txId",
          endpoint,
          expectedTxId: txId,
          returnedId: returnedId.slice(0, 64),
        });
        continue;
      }
      return {
        txId,
        arweaveUrl: arweaveTxUrl(txId, params.gatewayBase),
        endpoint,
        byteLength: rawDataItem.length,
        dataByteLength: params.dataBytes.length,
      };
    } catch (err) {
      warn({
        msg: "ArDrive Turbo upload attempt failed",
        endpoint,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
  controller?: AbortController
): Promise<string | null> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      controller?.abort();
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          controller?.abort();
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

/**
 * Fetches a JSON artifact directly from an Arweave gateway with strict ID, redirect, and streaming size bounds.
 */
export async function fetchJsonFromArweave<T = unknown>(
  txId: string,
  options: { gatewayBase?: string; maxBytes?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {}
): Promise<T | null> {
  if (!isValidArweaveTxId(txId)) return null;
  const safeMaxBytes = Math.max(1, Math.floor(options.maxBytes ?? MAX_ARWEAVE_FETCH_BYTES));
  const doFetch = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12_000);
  try {
    const res = await doFetch(arweaveTxUrl(txId, options.gatewayBase), {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readResponseTextWithLimit(res, safeMaxBytes, controller);
    if (!text) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
