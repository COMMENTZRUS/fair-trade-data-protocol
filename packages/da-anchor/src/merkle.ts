import crypto from "crypto";
import { isHex32 } from "./encoding";

const LEAF_DOMAIN_PREFIX = Buffer.from([0x00]);
const NODE_DOMAIN_PREFIX = Buffer.from([0x01]);

/**
 * RFC-6962 domain-separated leaf hash: `SHA-256(0x00 || payload)`.
 */
export function rfc6962LeafHash(payload: Buffer | Uint8Array | string): Buffer {
  const bytes = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  return crypto.createHash("sha256").update(LEAF_DOMAIN_PREFIX).update(bytes).digest();
}

export function rfc6962LeafHashJson(value: unknown): Buffer {
  return rfc6962LeafHash(JSON.stringify(value));
}

/**
 * RFC-6962 domain-separated internal node hash: `SHA-256(0x01 || left || right)`.
 */
export function rfc6962NodeHash(left: Buffer, right: Buffer): Buffer {
  return crypto.createHash("sha256").update(NODE_DOMAIN_PREFIX).update(left).update(right).digest();
}

export interface Rfc6962MerkleTree {
  root: Buffer;
  rootHex: string;
  layers: Buffer[][];
}

/**
 * Builds bottom-up RFC-6962 Merkle tree layers (odd nodes duplicate the trailing leaf/node).
 */
export function buildRfc6962MerkleTree(leaves: Buffer[]): Rfc6962MerkleTree {
  if (leaves.length === 0) {
    throw new Error("Cannot build Merkle tree with zero leaves");
  }
  const layers: Buffer[][] = [leaves.map((l) => Buffer.from(l))];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      const left = prev[i];
      const right = i + 1 < prev.length ? prev[i + 1] : prev[i];
      next.push(rfc6962NodeHash(left, right));
    }
    layers.push(next);
  }
  const root = layers[layers.length - 1][0];
  return { root, rootHex: root.toString("hex"), layers };
}

export function getRfc6962MerkleProof(layers: Buffer[][], leafIndex: number): string[] {
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || layers.length === 0 || leafIndex >= layers[0].length) {
    throw new Error("Invalid leafIndex");
  }
  const proof: string[] = [];
  let idx = leafIndex;
  for (let level = 0; level < layers.length - 1; level++) {
    const layer = layers[level];
    const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
    const sibling = siblingIdx >= 0 && siblingIdx < layer.length ? layer[siblingIdx] : layer[idx];
    proof.push(sibling.toString("hex"));
    idx = Math.floor(idx / 2);
  }
  return proof;
}

/**
 * Timing-safe RFC-6962 Merkle inclusion verification over raw 64-hex digests.
 */
export function verifyRfc6962MerkleProof(
  leafHex: string,
  leafIndex: number,
  proof: string[],
  rootHex: string
): boolean {
  if (
    !isHex32(leafHex, false) ||
    !isHex32(rootHex, false) ||
    !Number.isInteger(leafIndex) ||
    leafIndex < 0
  ) {
    return false;
  }

  let computed: Buffer = Buffer.from(leafHex, "hex");
  let idx = leafIndex;
  for (const siblingHex of proof) {
    if (typeof siblingHex !== "string" || !isHex32(siblingHex, false)) {
      return false;
    }
    const sibling = Buffer.from(siblingHex, "hex");
    computed = idx % 2 === 0 ? rfc6962NodeHash(computed, sibling) : rfc6962NodeHash(sibling, computed);
    idx = Math.floor(idx / 2);
  }

  if (idx !== 0) return false;
  const expectedRoot = Buffer.from(rootHex, "hex");
  return crypto.timingSafeEqual(computed, expectedRoot);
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
