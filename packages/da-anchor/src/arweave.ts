import crypto from "crypto";
import { isValidArweaveTxId } from "./encoding";

export const ARDRIVE_TURBO_ENDPOINTS = [
  "https://upload.ardrive.io/v1/tx/solana",
  "https://turbo.ardrive.io/tx/solana",
] as const;

export const ARWEAVE_GATEWAY_BASE = "https://arweave.net";
export const ARWEAVE_FREE_MAX_BYTES = 95_000;
const MAX_ARWEAVE_FETCH_BYTES = 512_000;
const MAX_TURBO_RESPONSE_BYTES = 65_536;
const MAX_ANS104_TAGS = 128;
const MAX_ANS104_TAG_NAME_BYTES = 1024;
const MAX_ANS104_TAG_VALUE_BYTES = 3072;
const MAX_DEEP_HASH_DEPTH = 16;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function assertSafeHttpUrl(rawUrl: string, allowInsecureHttp = false, label = "URL"): string {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new Error(`Unsafe ${label} protocol "${parsed.protocol}" (https required)`);
  }
  return trimmed;
}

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

export function arweaveTxUrl(
  txId: string,
  gatewayBase = ARWEAVE_GATEWAY_BASE,
  allowInsecureHttp = false
): string {
  const cleanTx = txId.trim();
  if (!isValidArweaveTxId(cleanTx)) {
    throw new Error("Invalid Arweave txId (expected 43-char base64url)");
  }
  const safeBase = assertSafeHttpUrl(gatewayBase || ARWEAVE_GATEWAY_BASE, allowInsecureHttp, "Arweave gateway URL").replace(
    /\/+$/,
    ""
  );
  return `${safeBase}/${encodeURIComponent(cleanTx)}`;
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
 * Serializes ANS-104 tags using canonical Apache Avro binary encoding with strict byte caps.
 */
export function serializeAns104Tags(tags: Ans104Tag[]): Buffer {
  if (!tags || tags.length === 0) return Buffer.alloc(0);
  if (tags.length > MAX_ANS104_TAGS) {
    throw new Error(`ANS-104 tag count (${tags.length}) exceeds max (${MAX_ANS104_TAGS})`);
  }
  const parts: Buffer[] = [encodeZigZagVarint(tags.length)];
  for (const tag of tags) {
    if (typeof tag.name !== "string" || typeof tag.value !== "string") {
      throw new Error("ANS-104 tag name and value must be strings");
    }
    const nameBytes = Buffer.from(tag.name, "utf8");
    const valueBytes = Buffer.from(tag.value, "utf8");
    if (nameBytes.length === 0 || nameBytes.length > MAX_ANS104_TAG_NAME_BYTES) {
      throw new Error(`ANS-104 tag name byte length (${nameBytes.length}) must be 1..${MAX_ANS104_TAG_NAME_BYTES}`);
    }
    if (valueBytes.length > MAX_ANS104_TAG_VALUE_BYTES) {
      throw new Error(`ANS-104 tag value byte length (${valueBytes.length}) exceeds ${MAX_ANS104_TAG_VALUE_BYTES}`);
    }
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
 * Official Arweave ANS-104 recursive SHA-384 Deep-Hash over nested Blob/List chunks (depth-capped).
 */
export function deepHash(data: DeepHashChunk, depth = 0): Buffer {
  if (depth > MAX_DEEP_HASH_DEPTH) {
    throw new Error(`deepHash exceeded maximum nesting depth (${MAX_DEEP_HASH_DEPTH})`);
  }
  if (Array.isArray(data)) {
    const listTag = Buffer.from(`list${data.length}`, "utf8");
    let acc = sha384(listTag);
    for (const item of data) {
      acc = sha384(Buffer.concat([acc, deepHash(item, depth + 1)]));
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
  if (params.targetBytes !== undefined && params.targetBytes.length !== 32) {
    throw new Error("ANS-104 target must be 32 bytes when provided");
  }
  if (params.anchorBytes !== undefined && params.anchorBytes.length !== 32) {
    throw new Error("ANS-104 anchor must be 32 bytes when provided");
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
 * Always serializes `tags` internally so header length/bytes can never desync from `tags`.
 */
export function serializeSignedAns104DataItem(params: {
  signature64: Buffer;
  ownerPubkeyBytes: Buffer;
  tags: Ans104Tag[];
  serializedTags?: Buffer;
  dataBytes: Buffer;
  targetBytes?: Buffer;
  anchorBytes?: Buffer;
}): { rawDataItem: Buffer; txId: string } {
  if (params.signature64.length !== 64) {
    throw new Error("ANS-104 Solana Ed25519 signature must be 64 bytes");
  }
  if (params.ownerPubkeyBytes.length !== 32) {
    throw new Error("ANS-104 Solana owner pubkey must be 32 bytes");
  }
  if (params.targetBytes !== undefined && params.targetBytes.length !== 32) {
    throw new Error("ANS-104 target must be 32 bytes when provided");
  }
  if (params.anchorBytes !== undefined && params.anchorBytes.length !== 32) {
    throw new Error("ANS-104 anchor must be 32 bytes when provided");
  }
  const canonicalTags = serializeAns104Tags(params.tags);
  if (params.serializedTags !== undefined && !params.serializedTags.equals(canonicalTags)) {
    throw new Error("ANS-104 serializedTags mismatch against tags");
  }

  const sigType = Buffer.alloc(2);
  sigType.writeUInt16LE(2, 0);

  const targetField = params.targetBytes
    ? Buffer.concat([Buffer.from([0x01]), params.targetBytes])
    : Buffer.from([0x00]);
  const anchorField = params.anchorBytes
    ? Buffer.concat([Buffer.from([0x01]), params.anchorBytes])
    : Buffer.from([0x00]);

  const rawDataItem = Buffer.concat([
    sigType,
    params.signature64,
    params.ownerPubkeyBytes,
    targetField,
    anchorField,
    writeU64LE(params.tags.length),
    writeU64LE(canonicalTags.length),
    canonicalTags,
    params.dataBytes,
  ]);

  const txId = crypto.createHash("sha256").update(params.signature64).digest("base64url");
  return { rawDataItem, txId };
}

/**
 * Builds, signs, and cryptographically verifies an ANS-104 DataItem (signatureType = 2 = Solana Ed25519).
 */
export async function signAndBuildAns104DataItem(params: {
  dataBytes: Buffer;
  tags: Ans104Tag[];
  signer: Ans104Signer;
  targetBytes?: Buffer;
  anchorBytes?: Buffer;
}): Promise<{ rawDataItem: Buffer; txId: string }> {
  const tagsSnapshot = params.tags.map((t) => ({ name: String(t.name), value: String(t.value) }));
  const targetCopy = params.targetBytes ? Buffer.from(params.targetBytes) : undefined;
  const anchorCopy = params.anchorBytes ? Buffer.from(params.anchorBytes) : undefined;
  const dataCopy = Buffer.from(params.dataBytes);
  const serializedTags = serializeAns104Tags(tagsSnapshot);
  const deepHash48 = buildAns104SigningPayload({
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    serializedTags,
    dataBytes: dataCopy,
    targetBytes: targetCopy,
    anchorBytes: anchorCopy,
  });
  const signature64 =
    params.signer.mode === "local-keypair"
      ? crypto.sign(null, deepHash48, params.signer.privateKey)
      : await params.signer.signMessage(deepHash48);
  if (signature64.length !== 64) {
    throw new Error("ANS-104 signer returned invalid signature length (expected 64 bytes)");
  }
  const pubKeyObj = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, params.signer.ownerPubkeyBytes]),
    format: "der",
    type: "spki",
  });
  if (!crypto.verify(null, deepHash48, pubKeyObj, signature64)) {
    throw new Error("ANS-104 Ed25519 signature verification failed for ownerPubkeyBytes");
  }
  return serializeSignedAns104DataItem({
    signature64,
    ownerPubkeyBytes: params.signer.ownerPubkeyBytes,
    tags: tagsSnapshot,
    serializedTags,
    dataBytes: dataCopy,
    targetBytes: targetCopy,
    anchorBytes: anchorCopy,
  });
}

/**
 * Uploads a signed ANS-104 DataItem to ArDrive Turbo endpoints with strict response-ID matching,
 * redirect blocking, bounded response reads, and total DataItem size capping.
 */
export async function uploadAns104ToTurbo(params: {
  dataBytes: Buffer;
  tags: Ans104Tag[];
  signer: Ans104Signer;
  targetBytes?: Buffer;
  anchorBytes?: Buffer;
  endpoints?: readonly string[];
  gatewayBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxDataBytes?: number;
  allowInsecureHttp?: boolean;
  onWarn?: (event: Record<string, unknown>) => void;
}): Promise<TurboUploadResult | null> {
  const maxBytes = params.maxDataBytes ?? ARWEAVE_FREE_MAX_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new Error("maxDataBytes must be a finite positive number");
  }
  const { rawDataItem, txId } = await signAndBuildAns104DataItem({
    dataBytes: params.dataBytes,
    tags: params.tags,
    signer: params.signer,
    targetBytes: params.targetBytes,
    anchorBytes: params.anchorBytes,
  });
  if (rawDataItem.length > maxBytes) {
    throw new Error(
      `arweave_payload_too_large: signed DataItem (${rawDataItem.length} bytes) exceeds ${maxBytes}-byte limit`
    );
  }

  const doFetch = params.fetchImpl || fetch;
  const endpoints = params.endpoints || ARDRIVE_TURBO_ENDPOINTS;
  const timeoutMs = params.timeoutMs ?? 15_000;
  const gatewayBase = assertSafeHttpUrl(
    params.gatewayBase || ARWEAVE_GATEWAY_BASE,
    params.allowInsecureHttp,
    "Arweave gateway URL"
  );
  const warn =
    params.onWarn || ((event) => console.warn(JSON.stringify({ level: "warn", ...event })));

  const redactUrl = (rawUrl: string): string => {
    try {
      const parsed = new URL(rawUrl);
      const safePath = parsed.pathname.replace(
        /\/(api[-_]?key|apikey|key|token)\/[^/]+/gi,
        "/$1/[REDACTED]"
      );
      return `${parsed.origin}${safePath}`;
    } catch {
      return String(rawUrl || "")
        .split("?")[0]
        .split("#")[0]
        .replace(/\/(api[-_]?key|apikey|key|token)\/[^/]+/gi, "/$1/[REDACTED]");
    }
  };
  const redactText = (text: string): string =>
    String(text || "")
      .replace(/https?:\/\/[^\s"'<>]+/gi, (m) => redactUrl(m))
      .replace(/(api[-_]?key|apikey|token)=([^\s&"'<>]+)/gi, "$1=[REDACTED]");

  for (const rawEndpoint of endpoints) {
    const endpoint = assertSafeHttpUrl(rawEndpoint, params.allowInsecureHttp, "Turbo endpoint URL");
    const safeEndpoint = redactUrl(endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: new Uint8Array(rawDataItem),
        redirect: "error",
        signal: controller.signal,
      });
      const respText = await readResponseTextWithLimit(res, MAX_TURBO_RESPONSE_BYTES, controller);
      if (!res.ok) {
        warn({
          msg: "ArDrive Turbo upload returned non-OK",
          endpoint: safeEndpoint,
          status: res.status,
          detail: redactText((respText || "").slice(0, 200)),
        });
        continue;
      }
      if (!respText) {
        warn({ msg: "ArDrive Turbo returned empty or oversized 200 response", endpoint: safeEndpoint });
        continue;
      }
      let json: { id?: unknown } | null = null;
      try {
        json = JSON.parse(respText) as { id?: unknown };
      } catch {
        warn({ msg: "ArDrive Turbo returned non-JSON 200 response", endpoint: safeEndpoint });
        continue;
      }
      const returnedId = typeof json?.id === "string" ? json.id : "";
      if (!isValidArweaveTxId(returnedId) || returnedId !== txId) {
        warn({
          msg: "ArDrive Turbo response id did not match locally signed ANS-104 txId",
          endpoint: safeEndpoint,
          expectedTxId: txId,
          returnedId: returnedId.slice(0, 64),
        });
        continue;
      }
      return {
        txId,
        arweaveUrl: arweaveTxUrl(txId, gatewayBase, params.allowInsecureHttp),
        endpoint: safeEndpoint,
        byteLength: rawDataItem.length,
        dataByteLength: params.dataBytes.length,
      };
    } catch (err) {
      warn({
        msg: "ArDrive Turbo upload attempt failed",
        endpoint: safeEndpoint,
        error: redactText(err instanceof Error ? err.message : String(err)),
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
  options: {
    gatewayBase?: string;
    maxBytes?: number;
    timeoutMs?: number;
    allowInsecureHttp?: boolean;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<T | null> {
  if (!isValidArweaveTxId(txId)) return null;
  const rawMax = options.maxBytes ?? MAX_ARWEAVE_FETCH_BYTES;
  if (!Number.isFinite(rawMax) || rawMax < 1) {
    throw new Error("fetchJsonFromArweave maxBytes must be a finite number >= 1");
  }
  const safeMaxBytes = Math.floor(rawMax);
  const safeBase = assertSafeHttpUrl(
    options.gatewayBase || ARWEAVE_GATEWAY_BASE,
    options.allowInsecureHttp,
    "Arweave gateway URL"
  );
  const doFetch = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12_000);
  try {
    const res = await doFetch(arweaveTxUrl(txId, safeBase, options.allowInsecureHttp), {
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
