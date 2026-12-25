import {
  ARDRIVE_TURBO_ENDPOINTS,
  ARWEAVE_FREE_MAX_BYTES,
  ARWEAVE_GATEWAY_BASE,
  buildAns104SigningPayload,
  deepHash,
  encodeZigZagVarint,
  isHex32,
  serializeAns104Tags,
  serializeSignedAns104DataItem,
  uploadAns104ToTurbo,
  type Ans104Signer,
  type Ans104Tag,
  type DeepHashChunk,
} from "@ftdp/da-anchor";
import { scanForRawPii } from "./piiGuard";

export {
  ARDRIVE_TURBO_ENDPOINTS,
  ARWEAVE_FREE_MAX_BYTES,
  ARWEAVE_GATEWAY_BASE,
  buildAns104SigningPayload,
  deepHash,
  encodeZigZagVarint,
  serializeAns104Tags,
  serializeSignedAns104DataItem,
  type Ans104Tag,
  type DeepHashChunk,
};

export type ArweaveAns104Signer = Ans104Signer;

const EPOCH_RECEIPT_ROOT_KEYS = new Set([
  "schema",
  "version",
  "schedule",
  "dayKey",
  "proverMode",
  "srsMode",
  "soundness",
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
  "totalShares",
  "contributorShareCount",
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

function assertNoNestedObjects(obj: Record<string, unknown>, path: string): void {
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && typeof v === "object") {
      throw new Error(`arweave_pii_forbidden: unexpected nested object/array at "${path}.${k}"`);
    }
  }
}

export interface ArweaveUploadResult {
  txId: string;
  arweaveUrl: string;
  endpoint: string;
  byteLength: number;
  schema: "ftdp-union-epoch-receipt.v1" | "ftdp-consent-revocation-root.v1";
  uploadedAt: number;
}

/**
 * Fail-closed privacy & size guard: strictly prevents raw user events, URLs, PII, `.toJSON()` bypasses,
 * unknown nested keys, or >95 KB blobs from ever leaving ftdp-node toward public Arweave DA.
 */
export function assertPublicZeroPiiArweavePayload(
  payload: Record<string, unknown>,
  expectedSchema?: "ftdp-union-epoch-receipt.v1" | "ftdp-consent-revocation-root.v1"
): Buffer {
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
  if (expectedSchema && schema !== expectedSchema) {
    throw new Error(
      `arweave_pii_forbidden: payload schema "${String(schema || "")}" does not match expected "${expectedSchema}"`
    );
  }
  if (schema === "ftdp-union-epoch-receipt.v1") {
    assertAllowedKeys(root, EPOCH_RECEIPT_ROOT_KEYS, "arweave");
    for (const [k, v] of Object.entries(root)) {
      if (k !== "unions" && v !== null && typeof v === "object") {
        throw new Error(`arweave_pii_forbidden: unexpected nested object/array at "arweave.${k}"`);
      }
    }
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
        assertNoNestedObjects(uObj, `arweave.unions[${i}]`);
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
    for (const [k, v] of Object.entries(root)) {
      if (k !== "revocations" && v !== null && typeof v === "object") {
        throw new Error(`arweave_pii_forbidden: unexpected nested object/array at "arweave.${k}"`);
      }
    }
    if (root.revocations !== undefined) {
      if (!Array.isArray(root.revocations)) {
        throw new Error("arweave_pii_forbidden: revocations must be an array");
      }
      for (let i = 0; i < root.revocations.length; i++) {
        const r = root.revocations[i];
        if (!r || typeof r !== "object" || Array.isArray(r)) {
          throw new Error(`arweave_pii_forbidden: revocations[${i}] must be an object`);
        }
        const rObj = r as Record<string, unknown>;
        assertAllowedKeys(rObj, REVOCATION_ARTIFACT_ITEM_KEYS, `arweave.revocations[${i}]`);
        assertNoNestedObjects(rObj, `arweave.revocations[${i}]`);
        if (typeof rObj.id === "string" && /https?:\/\//i.test(rObj.id)) {
          throw new Error(`arweave_pii_forbidden: plain URL forbidden in revocations[${i}].id`);
        }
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
 * Signs and uploads a strictly public zero-PII FTDP artifact to ArDrive Turbo (Arweave permanent DA)
 * using the shared `@ftdp/da-anchor` ANS-104 uploader.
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
  if (!isHex32(params.networkDigest, true)) {
    throw new Error("arweave_pii_forbidden: networkDigest tag must be a 32-byte 0x-prefixed hex digest");
  }
  const candidate = { ...params.payload, schema: params.payload.schema ?? params.schema };
  if (candidate.schema !== params.schema) {
    throw new Error("arweave_pii_forbidden: payload schema mismatch");
  }
  // Always enforce zero-PII, expectedSchema (post-.toJSON()), & size guard synchronously before signing/upload
  const dataBytes = assertPublicZeroPiiArweavePayload(candidate, params.schema);
  const parsedRoot = JSON.parse(dataBytes.toString("utf8")) as Record<string, unknown>;
  if (
    (params.schema === "ftdp-union-epoch-receipt.v1" || parsedRoot.networkDigest !== undefined) &&
    String(parsedRoot.networkDigest || "").toLowerCase() !== params.networkDigest.toLowerCase()
  ) {
    throw new Error("arweave_pii_forbidden: payload networkDigest does not match FTDP-Network-Digest tag");
  }

  const tags: Ans104Tag[] = [
    { name: "Content-Type", value: "application/json" },
    { name: "App-Name", value: "Fair-Trade-Data-Protocol" },
    { name: "FTDP-Schema", value: params.schema },
    { name: "FTDP-PII-Fields", value: "0" },
    { name: "FTDP-Network-Digest", value: params.networkDigest.toLowerCase() },
  ];

  const uploaded = await uploadAns104ToTurbo({
    dataBytes,
    tags,
    signer: params.signer,
    endpoints: params.endpoints,
    fetchImpl: params.fetchImpl,
    timeoutMs: params.timeoutMs,
    maxDataBytes: ARWEAVE_FREE_MAX_BYTES,
  });
  if (!uploaded) return null;

  return {
    txId: uploaded.txId,
    arweaveUrl: uploaded.arweaveUrl,
    endpoint: uploaded.endpoint,
    byteLength: uploaded.byteLength,
    schema: params.schema,
    uploadedAt: params.nowSec,
  };
}
