import type { Address, Hex } from "viem";

/** Application domain. Token authorisations use the token's own domain (TUSD8_EIP712), never this one. */
export const appDomain = (chainId: number, verifyingContract: Address) =>
  ({ name: "Cuewright", version: "1", chainId, verifyingContract }) as const;

/** Field order is normative and mirrors contracts/src/CuewrightTypes.sol. */
export const cuewrightTypes = {
  JobMandate: [
    { name: "jobId", type: "bytes32" },
    { name: "owner", type: "address" },
    { name: "agent", type: "address" },
    { name: "verifier", type: "address" },
    { name: "manifestRoot", type: "bytes32" },
    { name: "providerRoot", type: "bytes32" },
    { name: "policyHash", type: "bytes32" },
    { name: "cap", type: "uint256" },
    { name: "maxSegment", type: "uint256" },
    { name: "segmentCount", type: "uint32" },
    { name: "maxAttempts", type: "uint16" },
    { name: "jobDeadline", type: "uint64" },
    { name: "sessionExpiry", type: "uint64" },
    { name: "fundingNonce", type: "bytes32" },
    { name: "mandateExpiry", type: "uint64" },
  ],
  ProviderQuote: [
    { name: "jobId", type: "bytes32" },
    { name: "segmentIndex", type: "uint32" },
    { name: "segmentId", type: "bytes32" },
    { name: "attemptNonce", type: "uint64" },
    { name: "providerOwner", type: "address" },
    { name: "payout", type: "address" },
    { name: "resultSigner", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "modelDigest", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
    { name: "assignmentDeadline", type: "uint64" },
    { name: "quoteExpiry", type: "uint64" },
  ],
  ProviderResult: [
    { name: "jobId", type: "bytes32" },
    { name: "segmentIndex", type: "uint32" },
    { name: "segmentId", type: "bytes32" },
    { name: "attemptNonce", type: "uint64" },
    { name: "quoteDigest", type: "bytes32" },
    { name: "resultCommitment", type: "bytes32" },
    { name: "resultValidUntil", type: "uint64" },
  ],
  Acceptance: [
    { name: "jobId", type: "bytes32" },
    { name: "segmentIndex", type: "uint32" },
    { name: "segmentId", type: "bytes32" },
    { name: "attemptNonce", type: "uint64" },
    { name: "quoteDigest", type: "bytes32" },
    { name: "resultCommitment", type: "bytes32" },
    { name: "policyHash", type: "bytes32" },
    { name: "amount", type: "uint256" },
    { name: "payout", type: "address" },
    { name: "sessionEpoch", type: "uint64" },
    { name: "validUntil", type: "uint64" },
  ],
  Release: [
    { name: "jobId", type: "bytes32" },
    { name: "segmentIndex", type: "uint32" },
    { name: "attemptNonce", type: "uint64" },
    { name: "quoteDigest", type: "bytes32" },
    { name: "validUntil", type: "uint64" },
  ],
  AmendBudget: [
    { name: "jobId", type: "bytes32" },
    { name: "owner", type: "address" },
    { name: "oldFunded", type: "uint256" },
    { name: "additional", type: "uint256" },
    { name: "newSessionExpiry", type: "uint64" },
    { name: "newAgent", type: "address" },
    { name: "newVerifier", type: "address" },
    { name: "expectedEpoch", type: "uint64" },
    { name: "amendNonce", type: "bytes32" },
    { name: "validUntil", type: "uint64" },
  ],
} as const;

export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export const transferWithAuthorizationTypes = {
  TransferWithAuthorization: receiveWithAuthorizationTypes.ReceiveWithAuthorization,
} as const;

export const permitTypes = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

export interface JobMandate {
  jobId: Hex;
  owner: Address;
  agent: Address;
  verifier: Address;
  manifestRoot: Hex;
  providerRoot: Hex;
  policyHash: Hex;
  cap: bigint;
  maxSegment: bigint;
  segmentCount: number;
  maxAttempts: number;
  jobDeadline: bigint;
  sessionExpiry: bigint;
  fundingNonce: Hex;
  mandateExpiry: bigint;
}

export interface ProviderQuote {
  jobId: Hex;
  segmentIndex: number;
  segmentId: Hex;
  attemptNonce: bigint;
  providerOwner: Address;
  payout: Address;
  resultSigner: Address;
  amount: bigint;
  modelDigest: Hex;
  termsHash: Hex;
  assignmentDeadline: bigint;
  quoteExpiry: bigint;
}

export interface ProviderResult {
  jobId: Hex;
  segmentIndex: number;
  segmentId: Hex;
  attemptNonce: bigint;
  quoteDigest: Hex;
  resultCommitment: Hex;
  resultValidUntil: bigint;
}

export interface Acceptance {
  jobId: Hex;
  segmentIndex: number;
  segmentId: Hex;
  attemptNonce: bigint;
  quoteDigest: Hex;
  resultCommitment: Hex;
  policyHash: Hex;
  amount: bigint;
  payout: Address;
  sessionEpoch: bigint;
  validUntil: bigint;
}

export interface Release {
  jobId: Hex;
  segmentIndex: number;
  attemptNonce: bigint;
  quoteDigest: Hex;
  validUntil: bigint;
}

export interface SegmentLeaf {
  index: number;
  segmentId: Hex;
  startSample: bigint;
  endSample: bigint;
  commitment: Hex;
  maxAmount: bigint;
}

export interface ProviderLeaf {
  providerOwner: Address;
  payout: Address;
  quoteSigner: Address;
  resultSigner: Address;
  termsHash: Hex;
  identityRef: Hex;
}
