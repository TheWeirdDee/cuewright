import { defineChain, type TypedDataDomain } from "viem";
import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";

export const AEVUM_RPC = process.env.NEXT_PUBLIC_AEVUM_RPC_URL ?? "https://rpc-test.qday.info";
export const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483" as const;

export const aevum = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [AEVUM_RPC] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: process.env.NEXT_PUBLIC_EXPLORER_URL ?? "https://explorer-test.qday.info" } },
  testnet: true,
});

export const wagmiConfig = createConfig({
  chains: [aevum],
  connectors: [injected()],
  transports: { [aevum.id]: http(AEVUM_RPC) },
  ssr: true,
});

type Field = { name: string; type: string };

/** The API sends typed data with decimal strings; wallets need integers as bigint for uint fields. */
export function typedMessage(types: Record<string, readonly Field[]>, primaryType: string, message: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of types[primaryType] ?? []) {
    const v = message[f.name];
    out[f.name] = /^u?int\d*$/.test(f.type) ? BigInt(v as string | number) : v;
  }
  return out;
}

export interface TypedPayload {
  domain: TypedDataDomain;
  types: Record<string, readonly Field[]>;
  primaryType: string;
  message: Record<string, unknown>;
}
