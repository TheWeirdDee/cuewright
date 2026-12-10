/**
 * Buy a caption preview over x402 from a live Cuewright deployment, and check the edge cases on the real chain.
 *
 *   make x402-preview SITE=https://cuewright-six.vercel.app
 *
 * Env: SITE, TEST_BUYER_KEYSTORE + KEYSTORE_PASSWORD_FILE (or TEST_BUYER_PRIVATE_KEY), SAMPLE (optional).
 * Spends one preview price of tUSD8 (testnet) from the test-buyer role. Signatures are redacted in the output.
 */
import { createPublicClient, getAddress, http } from "viem";
import { AEVUM_RPC_URL, TUSD8_ADDRESS, aevumChain, erc20Abi, explorerTx } from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";
import {
  AEVUM_TESTNET, CuewrightClient, TUSD8, chooseRequirement, decodePaymentRequired, decodePaymentResponse, encodePaymentPayload, signExactPayment,
} from "@cuewright/sdk";

const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const buyer = loadRoleAccount("test-buyer");
const chain = createPublicClient({ chain: aevumChain(AEVUM_RPC_URL), transport: http(AEVUM_RPC_URL) });
const client = new CuewrightClient({ baseUrl: SITE });
const policy = { networks: [AEVUM_TESTNET], assets: [TUSD8], maxAmountAtomic: 50_000n };
const t0 = Date.now();
const log = (m: string, extra?: unknown) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${m}${extra === undefined ? "" : ` ${JSON.stringify(extra)}`}`);
const redact = (h: string) => `${h.slice(0, 24)}…(${h.length} chars)`;
const bal = (a: string) => chain.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [getAddress(a)] }) as Promise<bigint>;
let failures = 0;
const check = (ok: boolean, what: string) => { log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

const info = (await client.previewInfo()) as { enabled: boolean; payTo: string; price: { atomic: string; display: string }; facilitator: { kind: string; url: string; signer: string }; samples: { id: string }[] };
log("preview service", { enabled: info.enabled, price: info.price.display, payTo: info.payTo, facilitator: info.facilitator });
if (!info.enabled) throw new Error("Paid previews are not enabled on this deployment.");
const supported = await (await fetch(`${info.facilitator.url}/supported`)).json();
log("facilitator /supported", supported);

const sampleId = process.env.SAMPLE || info.samples[0]!.id;
log(`buyer ${buyer.address}; creating an order for ${sampleId} (the preview is transcribed before any price is asked)`);
const order = await client.createPreviewOrder({ sampleId, startMs: 0, durationMs: 15_000 });
log("order", { id: order.id, state: order.state, price: order.price.display, previewSha256: order.previewSha256 });

// 1. Unpaid request: a standard 402 with PAYMENT-REQUIRED.
const r402 = await fetch(order.resourceUrl);
const required = decodePaymentRequired(r402.headers.get("payment-required") ?? "");
check(r402.status === 402, `unpaid GET answers 402 (${r402.status})`);
log("PAYMENT-REQUIRED (decoded)", required);
const req = chooseRequirement(required, policy);

// 2. A payment signed to the wrong recipient is refused and moves nothing.
const before = await bal(buyer.address);
const wrong = await signExactPayment(buyer, required, { ...req, payTo: buyer.address });
const rWrong = await fetch(order.resourceUrl, { headers: { "payment-signature": encodePaymentPayload(wrong) } });
const wrongSettle = rWrong.headers.get("payment-response");
check(rWrong.status === 402 || rWrong.status === 400, `payment to the wrong recipient is refused (${rWrong.status} ${wrongSettle ? decodePaymentResponse(wrongSettle).errorReason : ""})`);

// 3. Pay once.
const providerBefore = await bal(req.payTo);
const paid = await client.buyPreview(order.id, buyer, policy);
check(paid.status === 200, `paid GET answers 200 (${paid.status})`);
log("PAYMENT-SIGNATURE sent", redact(paid.paymentHeader ?? ""));
log("PAYMENT-RESPONSE (decoded)", paid.settlement);
const tx = paid.settlement?.transaction ?? "";
if (tx) log(`settlement ${explorerTx(tx as `0x${string}`)}`);
const preview = paid.body.data.preview;
log("preview", { language: preview.language, window: preview.window, model: preview.model.id, cues: preview.cues.map((c) => c.text) });
// The public RPC can answer "latest" from an older block, so read balances at a block known to include the payment.
const paidAt = (await chain.waitForTransactionReceipt({ hash: tx as `0x${string}` })).blockNumber;
const balAt = async (a: string, block: bigint) => {
  for (let i = 0; (await chain.getBlockNumber({ cacheTime: 0 })) < block; i++) {
    if (i > 60) throw new Error(`The RPC hasn't reached block ${block}.`);
    await new Promise((res) => setTimeout(res, 1000));
  }
  return (await chain.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [getAddress(a)], blockNumber: block })) as bigint;
};
/** The balance a few blocks from now, so a second charge would have landed. */
const balLater = async (a: string) => balAt(a, (await chain.getBlockNumber({ cacheTime: 0 })) + 5n);
const after = await balAt(buyer.address, paidAt);
const providerAfter = await balAt(req.payTo, paidAt);
check(before - after === BigInt(req.amount), `buyer paid exactly ${req.amount} atomic (${before - after})`);
check(providerAfter - providerBefore === BigInt(req.amount), `payTo received exactly ${req.amount} atomic (${providerAfter - providerBefore})`);

// 4. Repeat the same request: same preview, no second charge.
const again = await client.retrievePaidPreview(order.id, paid.paymentHeader!);
check(again.status === 200 && JSON.stringify(again.body.data.preview) === JSON.stringify(preview), "repeating the same PAYMENT-SIGNATURE returns the same preview");
check((await balLater(buyer.address)) === after, "and charges nothing more");

// 5. The same payment can't be used for a different order.
const other = await client.createPreviewOrder({ sampleId, startMs: 15_000, durationMs: 5_000 });
const rReuse = await fetch(other.resourceUrl, { headers: { "payment-signature": paid.paymentHeader! } });
check(rReuse.status !== 200, `reusing the payment on another order is refused (${rReuse.status})`);
check((await balLater(buyer.address)) === after, "and charges nothing");

const final = await client.previewOrder(order.id);
log("order after payment", { state: final.state, payer: final.payer, txUrl: final.txUrl });
log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
