import { AbiCoder, keccak256, solidityPackedKeccak256 } from "ethers";

export function hashConsentLeaf(uid: string, flags: bigint): string {
  const inner = keccak256(AbiCoder.defaultAbiCoder().encode(["bytes32", "uint256"], [uid, flags]));
  return keccak256(inner);
}

// Sorted-pair Merkle tree matching OpenZeppelin MerkleProof.verify
export function buildMerkleTree(leaves: string[]) {
  const hashPair = (a: string, b: string) =>
    BigInt(a) <= BigInt(b)
      ? solidityPackedKeccak256(["bytes32", "bytes32"], [a, b])
      : solidityPackedKeccak256(["bytes32", "bytes32"], [b, a]);

  const layers: string[][] = [leaves.slice()];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next: string[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      next.push(i + 1 < prev.length ? hashPair(prev[i], prev[i + 1]) : prev[i]);
    }
    layers.push(next);
  }

  const root = layers[layers.length - 1][0];
  const getProof = (index: number): string[] => {
    const proof: string[] = [];
    let idx = index;
    for (let level = 0; level < layers.length - 1; level++) {
      const layer = layers[level];
      const pairIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      if (pairIdx < layer.length) proof.push(layer[pairIdx]);
      idx = Math.floor(idx / 2);
    }
    return proof;
  };

  return { root, getProof };
}
