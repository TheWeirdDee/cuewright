import { defineChain, getAddress, type Chain } from "viem";

/** Verified by read-only probes (see `make doctor`): chain 44005, tUSD8 6 decimals, EIP-712 version "2". */
export const AEVUM_CHAIN_ID = 44005;
export const AEVUM_RPC_URL = "https://rpc-test.qday.info";
export const AEVUM_EXPLORER_URL = "https://explorer-test.qday.info";
export const TUSD8_ADDRESS = getAddress("0x456569838f1d43009A91ebA4263147Afd7233483");
export const TUSD8_DOMAIN_SEPARATOR = "0x7838e6c46f8f9874236c9747d9896552a03d22c7c3e701b198879de2cb658022" as const;
export const TUSD8_EIP712 = { name: "tUSD8", version: "2" } as const;
/** Canonical ERC-4337 v0.7 EntryPoint; code present on Aevum (deployed by the standard CREATE2 deployer). */
export const ENTRYPOINT_V07 = getAddress("0x0000000071727De22E5E9d8BAf0edAc6f37da032");
export const MAX_LOG_RANGE = 1000n;
/** Factory for Cuewright's ScopedAccount (ERC-4337 v0.7 account with scoped session keys), bound to tUSD8 and JobSettlement. */
export const SCOPED_ACCOUNT_FACTORY_ADDRESS = getAddress("0x2C81CC43c49fc8C150E82f015408b5bf4d019D68");
/** Self-deployed ERC-8004 reference registries (contracts/deployments/aevum-testnet.json), not a QDay service. */
export const IDENTITY_REGISTRY_ADDRESS = getAddress("0xD0Ec886B9C1B55577f9306647110C3b2fc371192");
export const REPUTATION_REGISTRY_ADDRESS = getAddress("0x2d039ce8f0c528118876780423Bb56FA43101c47");
/** CAIP-10 style registry reference used in ERC-8004 registration files. */
export const IDENTITY_REGISTRY_REF = `eip155:44005:${IDENTITY_REGISTRY_ADDRESS}`;

export function aevumChain(rpcUrl: string = AEVUM_RPC_URL): Chain {
  return defineChain({
    id: AEVUM_CHAIN_ID,
    name: "Aevum Testnet",
    nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: { default: { name: "Aevum Blockscout", url: AEVUM_EXPLORER_URL } },
    contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
    testnet: true,
  });
}

export const explorerTx = (hash: string, base: string = AEVUM_EXPLORER_URL) => `${base}/tx/${hash}`;
export const explorerAddress = (addr: string, base: string = AEVUM_EXPLORER_URL) => `${base}/address/${addr}`;
