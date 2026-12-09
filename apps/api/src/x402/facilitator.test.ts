import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { chooseRequirement, signExactPayment, type PaymentRequired } from "@cuewright/sdk";
import { Facilitator, NETWORK, exactRequirements, type PaymentPayload } from "./facilitator.ts";

const payTo = privateKeyToAccount(generatePrivateKey()).address;
const buyer = privateKeyToAccount(generatePrivateKey());

/** A chain stub: the buyer holds `balance`, nonces in `used` are spent, simulation succeeds unless told otherwise. */
function chain(balance = 1_000_000n, used = new Set<string>(), simulateFails = false): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) =>
      functionName === "balanceOf" ? balance : used.has(String(args[1]).toLowerCase()),
    simulateContract: async () => {
      if (simulateFails) throw new Error("execution reverted: FiatTokenV2: invalid signature");
      return { request: {} };
    },
  } as unknown as PublicClient;
}

const facilitator = (c = chain()) => new Facilitator(c, "http://127.0.0.1:1", generatePrivateKey(), [payTo]);
const req = exactRequirements(10_000n, payTo, 300);
const required: PaymentRequired = { x402Version: 2, resource: { url: "https://x/resource" }, accepts: [req as never] };
const pay = (r = req) => signExactPayment(buyer, required, r as never) as Promise<PaymentPayload>;

describe("self-hosted x402 facilitator: verify", () => {
  it("accepts an exact EIP-3009 payment for the stated amount and recipient", async () => {
    const v = await facilitator().verify(2, await pay(), req);
    expect(v).toEqual({ isValid: true, payer: buyer.address });
  });

  it("advertises exact on eip155:44005", () => {
    expect(facilitator().supported().kinds).toEqual([expect.objectContaining({ x402Version: 2, scheme: "exact", network: NETWORK })]);
  });

  it("rejects a payment signed to another recipient", async () => {
    const p = await pay({ ...req, payTo: buyer.address });
    p.accepted = req; // claims to answer the real requirement
    expect((await facilitator().verify(2, p, req)).invalidReason).toBe("invalid_exact_evm_payload_recipient_mismatch");
  });

  it("rejects an amount other than the requirement", async () => {
    const p = await pay({ ...req, amount: "9999" });
    p.accepted = req;
    expect((await facilitator().verify(2, p, req)).invalidReason).toBe("invalid_exact_evm_payload_authorization_value_mismatch");
  });

  it("rejects a tampered authorization (signature no longer recovers to from)", async () => {
    const p = await pay();
    p.payload.authorization.validBefore = String(Number(p.payload.authorization.validBefore) + 1);
    expect((await facilitator().verify(2, p, req)).invalidReason).toBe("invalid_exact_evm_payload_signature");
  });

  it("rejects an expired authorization", async () => {
    const p = await pay({ ...req, maxTimeoutSeconds: 1 });
    p.accepted = req;
    expect((await facilitator().verify(2, p, req)).invalidReason).toBe("invalid_exact_evm_payload_authorization_valid_before");
  });

  it("rejects another network, scheme or version", async () => {
    const p = await pay();
    expect((await facilitator().verify(2, p, { ...req, network: "eip155:8453" })).invalidReason).toBe("invalid_network");
    expect((await facilitator().verify(2, p, { ...req, scheme: "upto" })).invalidReason).toBe("unsupported_scheme");
    expect((await facilitator().verify(1, p, req)).invalidReason).toBe("invalid_x402_version");
  });

  it("rejects insufficient balance and a used nonce", async () => {
    const p = await pay();
    expect((await facilitator(chain(9_999n)).verify(2, p, req)).invalidReason).toBe("insufficient_funds");
    expect((await facilitator(chain(1_000_000n, new Set([p.payload.authorization.nonce.toLowerCase()]))).verify(2, p, req)).invalidReason).toBe("invalid_transaction_state");
  });

  it("rejects when the token would revert", async () => {
    expect((await facilitator(chain(1_000_000n, new Set(), true)).verify(2, await pay(), req)).invalidReason).toBe("invalid_transaction_state");
  });

  it("refuses to settle to a recipient outside its allowlist", async () => {
    const other = exactRequirements(10_000n, buyer.address, 300);
    const s = await facilitator().settle(2, await pay(other), other);
    expect(s).toMatchObject({ success: false, errorReason: "invalid_payment_requirements", transaction: "" });
  });
});

describe("SDK payer policy", () => {
  it("refuses a price above the payer's ceiling or an unknown asset", () => {
    expect(() => chooseRequirement(required, { networks: [NETWORK], assets: [req.asset], maxAmountAtomic: 9_999n })).toThrow(/above/);
    expect(() => chooseRequirement(required, { networks: [NETWORK], assets: [payTo], maxAmountAtomic: 1_000_000n })).toThrow(/No payment option/);
    expect(chooseRequirement(required, { networks: [NETWORK], assets: [req.asset], maxAmountAtomic: 10_000n }).amount).toBe("10000");
  });
});
