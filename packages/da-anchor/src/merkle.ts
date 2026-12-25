import crypto from "crypto";
import { isHex32, isValidArweaveTxId, isValidSolanaSignature } from "./encoding";

const LEAF_DOMAIN_PREFIX = Buffer.from([0x00]);
const NODE_DOMAIN_PREFIX = Buffer.from([0x01]);
const EMPTY_TREE_ROOT = crypto.createHash("sha256").digest();

/**
 * RFC-6962 domain-separated leaf hash: `SHA-256(0x00 || payload)`.
 */
export function rfc6962LeafHash(payload: Buffer | Uint8Array | string): Buffer {
  const bytes = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  return crypto.createHash("sha256").update(LEAF_DOMAIN_PREFIX).update(bytes).digest();
}

function canonicalJsonStringify(value: unknown, seen = new WeakSet<object>()): string | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "bigint") {
    throw new TypeError("Do not know how to serialize a BigInt");
  }
  if (typeof value !== "object") {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.toJSON === "function") {
    return canonicalJsonStringify((obj.toJSON as () => unknown)(), seen);
  }
  if (seen.has(obj)) {
    throw new TypeError("Converting circular structure to JSON");
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const items = obj.map((item) => canonicalJsonStringify(item, seen) ?? "null");
      return `[${items.join(",")}]`;
    }
    const keys = Object.keys(obj).sort();
    const pairs: string[] = [];
    for (const key of keys) {
      const serialized = canonicalJsonStringify(obj[key], seen);
      if (serialized !== undefined) {
        pairs.push(`${JSON.stringify(key)}:${serialized}`);
      }
    }
    return `{${pairs.join(",")}}`;
  } finally {
    seen.delete(obj);
  }
}

export function rfc6962LeafHashJson(value: unknown): Buffer {
  const canonical = canonicalJsonStringify(value);
  if (canonical === undefined) {
    throw new TypeError("Cannot compute RFC-6962 leaf hash for non-JSON value");
  }
  return rfc6962LeafHash(canonical);
}

/**
 * RFC-6962 domain-separated internal node hash: `SHA-256(0x01 || left || right)`.
 */
export function rfc6962NodeHash(left: Buffer, right: Buffer): Buffer {
  return crypto.createHash("sha256").update(NODE_DOMAIN_PREFIX).update(left).update(right).digest();
}

/**
 * Largest power of two strictly less than `n` (RFC-6962 Section 2.1 split point, BigInt-safe).
 */
function largestPowerOf2LessThanBigInt(n: bigint): bigint {
  return 1n << BigInt((n - 1n).toString(2).length - 1);
}

function largestPowerOf2LessThan(n: number): number {
  return Number(largestPowerOf2LessThanBigInt(BigInt(n)));
}

function mth(leaves: Buffer[]): Buffer {
  const n = leaves.length;
  if (n === 0) return Buffer.from(EMPTY_TREE_ROOT);
  if (n === 1) return Buffer.from(leaves[0]);
  const k = largestPowerOf2LessThan(n);
  return rfc6962NodeHash(mth(leaves.slice(0, k)), mth(leaves.slice(k)));
}

function rfc6962AuditPath(leaves: Buffer[], leafIndex: number): Buffer[] {
  const n = leaves.length;
  if (n <= 1) return [];
  const k = largestPowerOf2LessThan(n);
  if (leafIndex < k) {
    return [...rfc6962AuditPath(leaves.slice(0, k), leafIndex), mth(leaves.slice(k))];
  }
  return [...rfc6962AuditPath(leaves.slice(k), leafIndex - k), mth(leaves.slice(0, k))];
}

function expectedAuditPathLength(leafIndex: number, leafCount: number): number {
  let n = BigInt(leafCount);
  let m = BigInt(leafIndex);
  let len = 0;
  while (n > 1n) {
    const k = largestPowerOf2LessThanBigInt(n);
    len += 1;
    if (m < k) {
      n = k;
    } else {
      m -= k;
      n -= k;
    }
  }
  return len;
}

export interface Rfc6962MerkleTree {
  root: Buffer;
  rootHex: string;
  leafCount: number;
  leaves: Buffer[];
  /** Retained for backward-compatible callers; level 0 holds the original leaves. */
  layers: Buffer[][];
}

/**
 * Builds an RFC-6962 Section 2.1 Merkle tree (splitting at the largest power of 2 < n —
 * never duplicating odd trailing leaves, eliminating CVE-2012-2459 aliasing).
 */
export function buildRfc6962MerkleTree(leaves: Buffer[]): Rfc6962MerkleTree {
  if (leaves.length === 0) {
    throw new Error("Cannot build Merkle tree with zero leaves");
  }
  const copied = leaves.map((l) => {
    if (l.length !== 32) {
      throw new Error(`Merkle leaf digest must be 32 bytes (got ${l.length})`);
    }
    return Buffer.from(l);
  });
  const root = mth(copied);
  // Build standard promotion layers (odd trailing node is promoted unchanged, NOT duplicated)
  const layers: Buffer[][] = [copied.map((l) => Buffer.from(l))];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      if (i + 1 < prev.length) {
        next.push(rfc6962NodeHash(prev[i], prev[i + 1]));
      } else {
        next.push(Buffer.from(prev[i]));
      }
    }
    layers.push(next);
  }
  return { root, rootHex: root.toString("hex"), leafCount: copied.length, leaves: copied, layers };
}

export function getRfc6962MerkleProof(layers: Buffer[][], leafIndex: number): string[] {
  if (
    !Array.isArray(layers) ||
    layers.length === 0 ||
    !Array.isArray(layers[0]) ||
    !Number.isInteger(leafIndex) ||
    leafIndex < 0 ||
    leafIndex >= layers[0].length
  ) {
    throw new Error("Invalid leafIndex");
  }
  return rfc6962AuditPath(layers[0], leafIndex).map((b) => b.toString("hex"));
}

function foldRfc6962Path(leafBuf: Buffer, leafIndex: number, proof: string[], leafCount: number): Buffer | null {
  if (
    !Array.isArray(proof) ||
    !Number.isSafeInteger(leafCount) ||
    leafCount < 1 ||
    !Number.isSafeInteger(leafIndex) ||
    leafIndex < 0 ||
    leafIndex >= leafCount
  ) {
    return null;
  }
  if (proof.length !== expectedAuditPathLength(leafIndex, leafCount)) {
    return null;
  }
  for (const s of proof) {
    if (typeof s !== "string" || !isHex32(s, false)) return null;
  }

  // Reconstruct the exact RFC-6962 §2.1 split stack from root down to leaf (BigInt-safe).
  const dirs: Array<"left" | "right"> = [];
  let n = BigInt(leafCount);
  let m = BigInt(leafIndex);
  while (n > 1n) {
    const k = largestPowerOf2LessThanBigInt(n);
    if (m < k) {
      dirs.push("left");
      n = k;
    } else {
      dirs.push("right");
      m -= k;
      n -= k;
    }
  }

  let acc: Buffer = Buffer.from(leafBuf);
  for (let i = 0; i < proof.length; i++) {
    const sibling = Buffer.from(proof[i], "hex");
    const dir = dirs[dirs.length - 1 - i];
    acc = dir === "left" ? rfc6962NodeHash(acc, sibling) : rfc6962NodeHash(sibling, acc);
  }
  return acc;
}

/**
 * Timing-safe RFC-6962 Section 2.1 Merkle inclusion verification over raw 64-hex leaf digests.
 * Requires `leafCount` to bind exact audit-path depth and prevent root-as-leaf / empty-proof forgery.
 */
export function verifyRfc6962MerkleProof(
  leafHex: string,
  leafIndex: number,
  proof: string[],
  rootHex: string,
  leafCount: number
): boolean {
  if (!isHex32(leafHex, false) || !isHex32(rootHex, false)) {
    return false;
  }
  const computed = foldRfc6962Path(Buffer.from(leafHex, "hex"), leafIndex, proof, leafCount);
  if (!computed) return false;
  const expectedRoot = Buffer.from(rootHex, "hex");
  return crypto.timingSafeEqual(computed, expectedRoot);
}

/**
 * Verifies raw leaf payload bytes against an RFC-6962 root by domain-separating with `0x00 || rawLeafBytes` first.
 */
export function verifyRfc6962RawLeafProof(
  rawLeafBytes: Buffer | Uint8Array | string,
  leafIndex: number,
  proof: string[],
  rootHex: string,
  leafCount: number
): boolean {
  if (!isHex32(rootHex, false)) return false;
  const leafHash = rfc6962LeafHash(rawLeafBytes);
  const computed = foldRfc6962Path(leafHash, leafIndex, proof, leafCount);
  if (!computed) return false;
  return crypto.timingSafeEqual(computed, Buffer.from(rootHex, "hex"));
}

export interface MerkleReceipt {
  spec: "rfc6962-sha256.v1";
  rootHex: string;
  leafHex: string;
  leafIndex: number;
  leafCount: number;
  proof: string[];
  arweaveTxId?: string;
  solanaTxSignature?: string;
}

export function createMerkleReceipt(params: {
  leaves: Buffer[];
  leafIndex: number;
  arweaveTxId?: string;
  solanaTxSignature?: string;
}): MerkleReceipt {
  if (params.arweaveTxId !== undefined && !isValidArweaveTxId(params.arweaveTxId)) {
    throw new Error("Invalid arweaveTxId (expected 43-char base64url Arweave TX ID)");
  }
  if (params.solanaTxSignature !== undefined && !isValidSolanaSignature(params.solanaTxSignature)) {
    throw new Error("Invalid solanaTxSignature (expected 64-byte Base58 Solana signature)");
  }
  const tree = buildRfc6962MerkleTree(params.leaves);
  const proof = getRfc6962MerkleProof(tree.layers, params.leafIndex);
  return {
    spec: "rfc6962-sha256.v1",
    rootHex: tree.rootHex,
    leafHex: tree.layers[0][params.leafIndex].toString("hex"),
    leafIndex: params.leafIndex,
    leafCount: params.leaves.length,
    proof,
    ...(params.arweaveTxId ? { arweaveTxId: params.arweaveTxId } : {}),
    ...(params.solanaTxSignature ? { solanaTxSignature: params.solanaTxSignature } : {}),
  };
}
