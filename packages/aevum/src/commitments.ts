import { encodeAbiParameters, keccak256, type Hex } from "viem";

/** segmentId = keccak256(abi.encode(jobId, index, startSample, endSample, saltedAudioCommitment)). */
export function segmentId(jobId: Hex, index: number, startSample: bigint, endSample: bigint, audioCommitment: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint32" }, { type: "uint64" }, { type: "uint64" }, { type: "bytes32" }],
      [jobId, index, startSample, endSample, audioCommitment],
    ),
  );
}

/** Salted clip commitment: keccak256(abi.encode(salt, sha256(clipBytes), startSample, endSample)). */
export function audioCommitment(salt: Hex, clipSha256: Hex, startSample: bigint, endSample: bigint): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }, { type: "uint64" }], [salt, clipSha256, startSample, endSample]),
  );
}

/** Result commitment: keccak256(abi.encode(resultSalt, canonicalResultSha256, jobId, index, nonce)). */
export function resultCommitment(resultSalt: Hex, resultSha256: Hex, jobId: Hex, index: number, nonce: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint32" }, { type: "uint64" }],
      [resultSalt, resultSha256, jobId, index, nonce],
    ),
  );
}

/** Stable 32-byte digest of a policy or terms document (keccak of its canonical text). */
export const textDigest = (canonicalText: string): Hex => keccak256(new TextEncoder().encode(canonicalText));
