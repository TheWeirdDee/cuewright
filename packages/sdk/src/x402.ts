/**
 * Minimal x402 v2 payer for scheme "exact" with EIP-3009 (transferWithAuthorization), as Cuewright's paid preview
 * offers it on Aevum Testnet. Headers: PAYMENT-REQUIRED (402 challenge), PAYMENT-SIGNATURE (payment),
 * PAYMENT-RESPONSE (settlement), each base64 of JSON, per x402-foundation/x402 specs/transports-v2/http.md.
 *
 * The signer only ever authorises the exact amount to the exact payTo the challenge names, valid for the challenge's
 * maxTimeoutSeconds. Check `accept` before paying: pass a `policy` to refuse unexpected networks, assets or prices.
 */
import { getAddress, toHex, type Hex, type LocalAccount } from "viem";

export interface PaymentRequirements {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: { name?: string; version?: string; assetTransferMethod?: string; [k: string]: unknown };
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: { url: string; description?: string; mimeType?: string; serviceName?: string };
  accepts: PaymentRequirements[];
  extensions?: Record<string, unknown>;
}

export interface PaymentPayload {
  x402Version: 2;
  resource?: PaymentRequired["resource"];
  accepted: PaymentRequirements;
  payload: {
    signature: Hex;
    authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: Hex };
  };
  extensions?: Record<string, unknown>;
}

export interface SettlementResponse {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  payer?: string;
  transaction: string;
  network: string;
  amount?: string;
}

export interface PayPolicy {
  /** CAIP-2 networks the payer accepts, e.g. ["eip155:44005"]. */
  networks: string[];
  /** Token contracts the payer accepts. */
  assets: string[];
  /** Highest amount, in atomic units, the payer will authorise for one request. */
  maxAmountAtomic: bigint;
}

const b64 = {
  encode: (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))),
  decode: <T>(s: string): T => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)))) as T,
};

export const decodePaymentRequired = (header: string) => b64.decode<PaymentRequired>(header);
export const decodePaymentResponse = (header: string) => b64.decode<SettlementResponse>(header);
export const encodePaymentPayload = (p: PaymentPayload) => b64.encode(p);

/** Pick the first requirement the policy allows; throw with a plain reason if none is. */
export function chooseRequirement(required: PaymentRequired, policy: PayPolicy): PaymentRequirements {
  if (required.x402Version !== 2) throw new Error(`Unsupported x402Version ${required.x402Version}`);
  const assets = policy.assets.map((a) => a.toLowerCase());
  for (const r of required.accepts) {
    if (r.scheme !== "exact") continue;
    if (!policy.networks.includes(r.network)) continue;
    if (!assets.includes(r.asset.toLowerCase())) continue;
    if (r.extra?.assetTransferMethod && r.extra.assetTransferMethod !== "eip3009") continue;
    if (BigInt(r.amount) > policy.maxAmountAtomic) throw new Error(`Price ${r.amount} is above this payer's limit of ${policy.maxAmountAtomic}`);
    return r;
  }
  throw new Error("No payment option matches this payer's policy (scheme exact, allowed network and asset).");
}

/** Sign an EIP-3009 TransferWithAuthorization for exactly what the requirement asks. */
export async function signExactPayment(account: LocalAccount, required: PaymentRequired, req: PaymentRequirements): Promise<PaymentPayload> {
  const chainId = Number(req.network.split(":")[1]);
  if (!req.extra?.name || !req.extra?.version) throw new Error("The requirement is missing the token's EIP-712 name and version.");
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: getAddress(req.payTo),
    value: req.amount,
    validAfter: String(now - 5),
    validBefore: String(now + Math.min(req.maxTimeoutSeconds, 600)),
    nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
  };
  const signature = await account.signTypedData({
    domain: { name: req.extra.name, version: req.extra.version, chainId, verifyingContract: getAddress(req.asset) },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce,
    },
  });
  return { x402Version: 2, resource: required.resource, accepted: req, payload: { signature, authorization }, extensions: required.extensions ?? {} };
}

export interface PaidResult<T> {
  status: number;
  body: T;
  settlement: SettlementResponse | null;
  /** The PAYMENT-SIGNATURE value used. Resend it to retrieve the same paid response without paying again. */
  paymentHeader: string | null;
}

/**
 * GET a resource; if it answers 402, pay once within `policy` and retry with PAYMENT-SIGNATURE.
 * A 202 (settlement pending) is retried with the same header, which never charges twice.
 */
export async function fetchWithPayment<T>(url: string, account: LocalAccount, policy: PayPolicy, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<PaidResult<T>> {
  const first = await fetchImpl(url, init);
  if (first.status !== 402) return { status: first.status, body: (await first.json()) as T, settlement: null, paymentHeader: null };
  const header = first.headers.get("payment-required");
  if (!header) throw new Error("402 without a PAYMENT-REQUIRED header");
  const required = decodePaymentRequired(header);
  const req = chooseRequirement(required, policy);
  const paymentHeader = encodePaymentPayload(await signExactPayment(account, required, req));
  for (let attempt = 0; attempt < 12; attempt++) {
    const res = await fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "payment-signature": paymentHeader } });
    const pr = res.headers.get("payment-response");
    const settlement = pr ? decodePaymentResponse(pr) : null;
    if (res.status === 202) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 5) * 1000));
      continue;
    }
    return { status: res.status, body: (await res.json()) as T, settlement, paymentHeader };
  }
  throw new Error("Settlement did not confirm in time. Resend the same payment header later; it will not charge twice.");
}
