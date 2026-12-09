/**
 * Self-hosted x402 facilitator for Aevum Testnet (x402 v2, scheme "exact", EIP-3009 asset transfer).
 *
 * QDay has not published a facilitator URL or address for Aevum, so Cuewright runs this one. It follows
 * specs/x402-specification-v2.md and specs/schemes/exact/scheme_exact_evm.md of x402-foundation/x402:
 * POST /verify and POST /settle take {x402Version, paymentPayload, paymentRequirements}; GET /supported lists kinds.
 *
 * Settlement calls tUSD8.transferWithAuthorization from the facilitator's own key, which pays the gas. Anyone holding
 * a signed authorization could submit it, but the token only ever moves the signed value from `from` to the signed
 * `to`, so a relayed authorization cannot redirect funds. The facilitator only settles payments to recipients on its
 * allowlist (Cuewright's preview provider), so it cannot be used as a free gas relay for unrelated transfers.
 */
import { createWalletClient, getAddress, http, isAddress, parseSignature, recoverTypedDataAddress, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AEVUM_CHAIN_ID, TUSD8_ADDRESS, TUSD8_EIP712, aevumChain, erc20Abi, transferWithAuthorizationTypes } from "@cuewright/aevum";

export const X402_VERSION = 2;
export const NETWORK = `eip155:${AEVUM_CHAIN_ID}` as const;

export interface PaymentRequirements {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
  serviceName?: string;
}

export interface ExactEvmPayload {
  signature: Hex;
  authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: Hex };
}

export interface PaymentPayload {
  x402Version: number;
  resource?: ResourceInfo;
  accepted: PaymentRequirements;
  payload: ExactEvmPayload;
  extensions?: Record<string, unknown>;
}

export interface VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  invalidMessage?: string;
  payer?: string;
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

/** The requirement this server offers for tUSD8 on Aevum. */
export function exactRequirements(amountAtomic: bigint, payTo: string, maxTimeoutSeconds: number): PaymentRequirements {
  return {
    scheme: "exact",
    network: NETWORK,
    amount: amountAtomic.toString(),
    asset: getAddress(TUSD8_ADDRESS),
    payTo: getAddress(payTo),
    maxTimeoutSeconds,
    extra: { assetTransferMethod: "eip3009", name: TUSD8_EIP712.name, version: TUSD8_EIP712.version },
  };
}

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0] ?? "";
const invalid = (invalidReason: string, invalidMessage: string, payer?: string): VerifyResponse => ({ isValid: false, invalidReason, invalidMessage, payer });
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const UINT = /^\d{1,78}$/;

export class Facilitator {
  private readonly account;
  private readonly wallet;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly chain: PublicClient,
    rpcUrl: string,
    privateKey: Hex,
    private readonly settleAllowlist: string[],
  ) {
    this.account = privateKeyToAccount(privateKey);
    this.wallet = createWalletClient({ account: this.account, chain: aevumChain(rpcUrl), transport: http(rpcUrl, { timeout: 20_000, retryCount: 1 }) });
  }

  get address(): string {
    return this.account.address;
  }

  supported() {
    return {
      kinds: [{ x402Version: X402_VERSION, scheme: "exact", network: NETWORK, extra: { asset: getAddress(TUSD8_ADDRESS), assetTransferMethod: "eip3009" } }],
      extensions: [],
      signers: { "eip155:*": [this.account.address] },
    };
  }

  /** Read-only checks in the order the exact-EVM scheme lists them. Never writes chain state. */
  async verify(x402Version: unknown, p: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse> {
    if (x402Version !== X402_VERSION || p?.x402Version !== X402_VERSION) return invalid("invalid_x402_version", "Only x402Version 2 is supported.");
    if (!p?.accepted || !p.payload?.authorization || typeof p.payload.signature !== "string") return invalid("invalid_payload", "Payload is missing accepted, payload.authorization or payload.signature.");
    if (req?.scheme !== "exact" || p.accepted.scheme !== "exact") return invalid("unsupported_scheme", "Only the exact scheme is supported.");
    if (req.network !== NETWORK || p.accepted.network !== NETWORK) return invalid("invalid_network", `Only ${NETWORK} (Aevum Testnet) is supported.`);
    if (!isAddress(req.asset) || getAddress(req.asset) !== getAddress(TUSD8_ADDRESS)) return invalid("invalid_payment_requirements", "Only tUSD8 is supported.");
    const method = req.extra?.assetTransferMethod;
    if (method !== undefined && method !== "eip3009") return invalid("invalid_payment_requirements", "Only the eip3009 transfer method is supported.");
    for (const k of ["scheme", "network", "amount", "asset", "payTo"] as const) {
      if (String(p.accepted[k]).toLowerCase() !== String(req[k]).toLowerCase()) return invalid("invalid_payment_requirements", `accepted.${k} does not match the requirements.`);
    }
    const a = p.payload.authorization;
    if (!isAddress(a.from) || !isAddress(a.to) || !UINT.test(a.value) || !UINT.test(a.validAfter) || !UINT.test(a.validBefore) || !HEX32.test(a.nonce)) {
      return invalid("invalid_payload", "Authorization fields are malformed.");
    }
    const payer = getAddress(a.from);
    if (!/^0x[0-9a-fA-F]{130}$/.test(p.payload.signature)) return invalid("invalid_exact_evm_payload_signature", "Signature must be 65 bytes.", payer);
    let signer: string;
    try {
      signer = await recoverTypedDataAddress({
        domain: { name: TUSD8_EIP712.name, version: TUSD8_EIP712.version, chainId: AEVUM_CHAIN_ID, verifyingContract: getAddress(TUSD8_ADDRESS) },
        types: transferWithAuthorizationTypes,
        primaryType: "TransferWithAuthorization",
        message: { from: payer, to: getAddress(a.to), value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce },
        signature: p.payload.signature,
      });
    } catch {
      return invalid("invalid_exact_evm_payload_signature", "Signature could not be recovered.", payer);
    }
    if (getAddress(signer) !== payer) return invalid("invalid_exact_evm_payload_signature", "Signature does not recover to authorization.from.", payer);
    if (getAddress(a.to) !== getAddress(req.payTo)) return invalid("invalid_exact_evm_payload_recipient_mismatch", "authorization.to is not payTo.", payer);
    if (BigInt(a.value) !== BigInt(req.amount)) return invalid("invalid_exact_evm_payload_authorization_value_mismatch", "authorization.value is not the required amount.", payer);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (BigInt(a.validAfter) > now) return invalid("invalid_exact_evm_payload_authorization_valid_after", "Authorization is not valid yet.", payer);
    // Leave room for a block or two between verification and inclusion.
    if (BigInt(a.validBefore) < now + 6n) return invalid("invalid_exact_evm_payload_authorization_valid_before", "Authorization has expired or expires too soon.", payer);
    if (BigInt(a.validBefore) > now + BigInt(req.maxTimeoutSeconds) + 60n) return invalid("invalid_exact_evm_payload_authorization_valid_before", "Authorization is valid for longer than maxTimeoutSeconds allows.", payer);
    const token = getAddress(TUSD8_ADDRESS);
    const [balance, used] = await Promise.all([
      this.chain.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [payer] }) as Promise<bigint>,
      this.chain.readContract({ address: token, abi: erc20Abi, functionName: "authorizationState", args: [payer, a.nonce] }) as Promise<boolean>,
    ]);
    if (balance < BigInt(a.value)) return invalid("insufficient_funds", "Payer's tUSD8 balance is below the amount.", payer);
    if (used) return invalid("invalid_transaction_state", "This authorization nonce has already been used.", payer);
    try {
      await this.chain.simulateContract({ account: this.account, address: token, abi: erc20Abi, functionName: "transferWithAuthorization", args: this.args(p.payload) });
    } catch (e) {
      return invalid("invalid_transaction_state", `Simulation reverted: ${(e as Error).message.split("\n")[0]}`, payer);
    }
    return { isValid: true, payer };
  }

  /** Verifies, then submits transferWithAuthorization. One settlement at a time so the facilitator's nonces stay ordered. */
  settle(x402Version: unknown, p: PaymentPayload, req: PaymentRequirements): Promise<SettlementResponse> {
    const run = this.queue.then(() => this.settleNow(x402Version, p, req));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async settleNow(x402Version: unknown, p: PaymentPayload, req: PaymentRequirements): Promise<SettlementResponse> {
    const fail = (errorReason: string, errorMessage: string, payer?: string, transaction = ""): SettlementResponse => ({ success: false, errorReason, errorMessage, payer, transaction, network: NETWORK });
    if (!req?.payTo || !isAddress(req.payTo) || !this.settleAllowlist.includes(getAddress(req.payTo))) {
      return fail("invalid_payment_requirements", "This facilitator only settles payments to Cuewright's preview provider.");
    }
    const v = await this.verify(x402Version, p, req);
    if (!v.isValid) return fail(v.invalidReason ?? "invalid_payload", v.invalidMessage ?? "", v.payer);
    let hash: Hex;
    try {
      hash = await this.wallet.writeContract({ address: getAddress(TUSD8_ADDRESS), abi: erc20Abi, functionName: "transferWithAuthorization", args: this.args(p.payload), chain: this.wallet.chain, account: this.account });
    } catch (e) {
      return fail("unexpected_settle_error", firstLine(e), v.payer);
    }
    try {
      const r = await this.chain.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (r.status !== "success") return fail("unexpected_settle_error", "transferWithAuthorization reverted.", v.payer, hash);
    } catch {
      // Broadcast but not confirmed in time: report the hash so the caller can reconcile instead of asking to pay again.
      return fail("settlement_pending", "Submitted; confirmation not yet observed.", v.payer, hash);
    }
    return { success: true, payer: v.payer, transaction: hash, network: NETWORK, amount: p.payload.authorization.value };
  }

  private args(payload: ExactEvmPayload) {
    const a = payload.authorization;
    const sig = parseSignature(payload.signature);
    const vNum = sig.v !== undefined ? Number(sig.v) : 27 + (sig.yParity ?? 0);
    return [getAddress(a.from), getAddress(a.to), BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce, vNum, sig.r, sig.s] as const;
  }
}

export const b64json = {
  encode: (v: unknown) => Buffer.from(JSON.stringify(v), "utf8").toString("base64"),
  decode: <T>(s: string): T => JSON.parse(Buffer.from(s, "base64").toString("utf8")) as T,
};
