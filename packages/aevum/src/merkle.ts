import { concat, encodeAbiParameters, keccak256, type Hex } from "viem";
import type { ProviderLeaf, SegmentLeaf } from "./typedData.ts";

/** Commutative pair hash, identical to OpenZeppelin MerkleProof._hashPair. */
export const hashPair = (a: Hex, b: Hex): Hex => (BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a])));

/** Double-hashed segment leaf bound to the job policy hash (mirrors CuewrightTypes.leafHash). */
export function segmentLeafHash(l: SegmentLeaf, policyHash: Hex): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: "uint32" },
        { type: "bytes32" },
        { type: "uint64" },
        { type: "uint64" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "bytes32" },
      ],
      [l.index, l.segmentId, l.startSample, l.endSample, l.commitment, l.maxAmount, policyHash],
    ),
  );
  return keccak256(inner);
}

export function providerLeafHash(l: ProviderLeaf): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
      [l.providerOwner, l.payout, l.quoteSigner, l.resultSigner, l.termsHash, l.identityRef],
    ),
  );
  return keccak256(inner);
}

/**
 * Layered tree: pair (2k, 2k+1) with the commutative hash; an odd last node is promoted unchanged.
 * Mirrors contracts/test/Fixture.sol. Proofs verify with OpenZeppelin MerkleProof.verify.
 */
export class LayeredMerkleTree {
  readonly layers: Hex[][];

  constructor(leaves: Hex[]) {
    if (leaves.length === 0) throw new Error("Merkle tree needs at least one leaf");
    const layers: Hex[][] = [leaves.slice()];
    while (layers[layers.length - 1]!.length > 1) {
      const layer = layers[layers.length - 1]!;
      const next: Hex[] = [];
      for (let i = 0; i < layer.length; i += 2) {
        next.push(i + 1 < layer.length ? hashPair(layer[i]!, layer[i + 1]!) : layer[i]!);
      }
      layers.push(next);
    }
    this.layers = layers;
  }

  get root(): Hex {
    return this.layers[this.layers.length - 1]![0]!;
  }

  proof(index: number): Hex[] {
    const out: Hex[] = [];
    let idx = index;
    for (let d = 0; d < this.layers.length - 1; d++) {
      const layer = this.layers[d]!;
      const sib = idx ^ 1;
      if (sib < layer.length) out.push(layer[sib]!);
      idx = Math.floor(idx / 2);
    }
    return out;
  }

  static verify(proof: Hex[], root: Hex, leaf: Hex): boolean {
    return proof.reduce((acc, p) => hashPair(acc, p), leaf).toLowerCase() === root.toLowerCase();
  }
}
