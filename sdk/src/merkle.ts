import { keccak256, toUtf8Bytes } from "ethers";

export interface ConsentLeafInput {
  uidHash: string;
  flags: bigint;
}

const MAX_UINT256 = (1n << 256n) - 1n;
const UID_HEX32_RE = /^(?:0x)?[0-9a-f]{64}$/i;

function normalizeUidHash(uidHash: string): string {
  const cleaned = String(uidHash ?? "").trim().toLowerCase();
  if (!UID_HEX32_RE.test(cleaned)) {
    throw new Error(`Invalid bytes32 uidHash in ConsentMerkleTree: ${String(uidHash)}`);
  }
  return cleaned.startsWith("0x") ? cleaned : `0x${cleaned}`;
}

/**
 * Computes the pseudonymous bytes32 uidHash for an app-local user identifier.
 */
export function hashUserId(namespace: string, userId: string): string {
  return keccak256(toUtf8Bytes(`${namespace}:${userId}`));
}

/**
 * Computes the bytes32 leaf matching AccessPermissions.sol (FTDP-L1 double-hash convention):
 * keccak256(bytes.concat(keccak256(abi.encode(uidHash, merkleFlags))))
 * Equivalent fixed-width 64-byte encoding avoids AbiCoder allocation overhead on large trees.
 */
export function computeConsentLeaf(uidHash: string, flags: bigint): string {
  const normalizedUid = normalizeUidHash(uidHash);
  if (typeof flags !== "bigint" || flags < 0n || flags > MAX_UINT256) {
    throw new Error(`Consent flags must be a uint256 bigint (0..2^256-1), got ${String(flags)}`);
  }
  const uidHex = normalizedUid.slice(2);
  const flagsHex = flags.toString(16).padStart(64, "0");
  const inner = keccak256(`0x${uidHex}${flagsHex}`);
  return keccak256(inner);
}

function hashSortedPair(a: string, b: string): string {
  const aLow = a.toLowerCase();
  const bLow = b.toLowerCase();
  const aHex = aLow.startsWith("0x") ? aLow.slice(2) : aLow;
  const bHex = bLow.startsWith("0x") ? bLow.slice(2) : bLow;
  return aHex <= bHex ? keccak256(`0x${aHex}${bHex}`) : keccak256(`0x${bHex}${aHex}`);
}

export class ConsentMerkleTree {
  public readonly entries: ConsentLeafInput[];
  public readonly leaves: string[];
  public readonly layers: string[][];
  public readonly root: string;
  private readonly uidToIndex: Map<string, number>;

  constructor(entries: ConsentLeafInput[]) {
    // Sort deterministically by lowercase ASCII uidHash so roots are reproducible across nodes/locales
    this.entries = entries
      .map((e) => ({ uidHash: normalizeUidHash(e.uidHash), flags: e.flags }))
      .sort((a, b) => (a.uidHash < b.uidHash ? -1 : a.uidHash > b.uidHash ? 1 : 0));
    this.uidToIndex = new Map<string, number>();
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (this.uidToIndex.has(entry.uidHash)) {
        throw new Error(`Duplicate uidHash in ConsentMerkleTree: ${entry.uidHash}`);
      }
      this.uidToIndex.set(entry.uidHash, i);
    }
    this.leaves = this.entries.map((e) => computeConsentLeaf(e.uidHash, e.flags));

    if (this.leaves.length === 0) {
      this.layers = [[]];
      this.root = "0x" + "00".repeat(32);
      return;
    }

    const layers: string[][] = [this.leaves.slice()];
    while (layers[layers.length - 1].length > 1) {
      const prev = layers[layers.length - 1];
      const next: string[] = [];
      for (let i = 0; i < prev.length; i += 2) {
        next.push(i + 1 < prev.length ? hashSortedPair(prev[i], prev[i + 1]) : prev[i]);
      }
      layers.push(next);
    }
    this.layers = layers;
    this.root = layers[layers.length - 1][0];
  }

  /**
   * Reconstructs a ConsentMerkleTree instance from precomputed worker-thread arrays
   * without re-hashing leaves or interior layers on the main event loop.
   */
  static fromPrebuilt(data: {
    entries: ConsentLeafInput[];
    leaves: string[];
    layers: string[][];
    root: string;
  }): ConsentMerkleTree {
    if (data.entries.length !== data.leaves.length) {
      throw new Error("Invalid prebuilt ConsentMerkleTree: entries and leaves length mismatch");
    }
    const inst = Object.create(ConsentMerkleTree.prototype) as {
      entries: ConsentLeafInput[];
      leaves: string[];
      layers: string[][];
      root: string;
      uidToIndex: Map<string, number>;
    };
    const normalizedEntries: ConsentLeafInput[] = new Array(data.entries.length);
    const idxMap = new Map<string, number>();
    for (let i = 0; i < data.entries.length; i++) {
      const normalizedUid = normalizeUidHash(data.entries[i].uidHash);
      if (idxMap.has(normalizedUid)) {
        throw new Error(`Duplicate uidHash in ConsentMerkleTree: ${normalizedUid}`);
      }
      normalizedEntries[i] = { uidHash: normalizedUid, flags: data.entries[i].flags };
      idxMap.set(normalizedUid, i);
    }
    inst.entries = normalizedEntries;
    inst.leaves = data.leaves;
    inst.layers = data.layers;
    inst.root = data.root;
    inst.uidToIndex = idxMap;
    return inst as unknown as ConsentMerkleTree;
  }

  getProof(uidHash: string): { leaf: string; flags: bigint; proof: string[] } | null {
    const idx = this.uidToIndex.get(normalizeUidHash(uidHash));
    if (idx === undefined) return null;

    const proof: string[] = [];
    let cursor = idx;
    for (let level = 0; level < this.layers.length - 1; level++) {
      const layer = this.layers[level];
      const pairIdx = cursor % 2 === 0 ? cursor + 1 : cursor - 1;
      if (pairIdx < layer.length) {
        proof.push(layer[pairIdx]);
      }
      cursor = Math.floor(cursor / 2);
    }

    return {
      leaf: this.leaves[idx],
      flags: this.entries[idx].flags,
      proof,
    };
  }

  static verify(proof: string[], root: string, uidHash: string, flags: bigint): boolean {
    let computed = computeConsentLeaf(uidHash, flags);
    for (const sibling of proof) {
      computed = hashSortedPair(computed, sibling);
    }
    return computed.toLowerCase() === root.toLowerCase();
  }
}
