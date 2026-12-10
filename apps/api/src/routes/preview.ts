/**
 * Paid caption preview over x402 (v2, exact, tUSD8 on Aevum Testnet), settled by Cuewright's self-hosted facilitator.
 *
 * Flow: POST /v1/preview/orders transcribes at most 15 s of a licensed sample with a real model and stores the result
 * before any price is asked, so a compute failure is never charged. GET .../resource answers 402 with PAYMENT-REQUIRED
 * until a PAYMENT-SIGNATURE settles; then it returns the stored preview with PAYMENT-RESPONSE. The first valid payment
 * payload is bound to the order durably (payload digest and EIP-3009 nonce are unique), so repeating the same request
 * returns the same preview without a second charge, and a payload cannot be reused for a different order.
 * This is a separate product from caption jobs: it never touches a job's budget or the settlement contract.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { getAddress, parseAbiItem, parseEventLogs, type Hex } from "viem";
import { MAX_LOG_RANGE, TUSD8_ADDRESS } from "@cuewright/aevum";
import { AppError, canonicalJson, formatTusd8 } from "@cuewright/shared";
import type { Ctx } from "../context.ts";
import { loadSamples } from "./buyer.ts";
import { Facilitator, NETWORK, X402_VERSION, b64json, exactRequirements, type PaymentPayload, type SettlementResponse } from "../x402/facilitator.ts";

const MAX_TIMEOUT_SEC = 300;
const CHALLENGE_TTL_MIN = 30;
const PREVIEW_MODEL = "Systran/faster-whisper-base";
/** Previews share the core's CPU with the API, so only this many transcribe at once, apart from caption jobs. */
const PREVIEW_MAX_CONCURRENT = 1;

/** A different payment may replace one that never reached the chain only after the first can no longer be mined. */
const STUCK_AFTER_MS = (MAX_TIMEOUT_SEC + 180) * 1000;
const AUTH_USED = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

const createBody = z.object({
  sampleId: z.string().min(1).max(100),
  startMs: z.coerce.number().int().min(0).default(0),
  durationMs: z.coerce.number().int().min(1_000).max(15_000).default(15_000),
}).strict();

interface OrderRow {
  id: string;
  sample_id: string;
  request_digest: string;
  price_atomic: string;
  pay_to: string;
  network: string;
  asset: string;
  challenge_expires_at: Date;
  payload_digest: string | null;
  payer: string | null;
  auth_nonce: string | null;
  tx_hash: string | null;
  preview_object_key: string;
  preview_sha256: string;
  state: "CHALLENGED" | "SETTLING" | "PAID" | "FROZEN" | "REFUNDED";
  created_at: Date;
  updated_at: Date;
}

function runPreview(ctx: Ctx, wav: string, startMs: number, durationMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(ctx.cfg.PYTHON_BIN, ["-m", "cuewright_workers.preview", wav, String(startMs), String(durationMs)], {
      cwd: ctx.cfg.WORKERS_DIR,
      env: { ...process.env, ASR_THREADS: process.env.ASR_THREADS ?? "2" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), 120_000);
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (err = (err + c.toString("utf8")).slice(-2000)));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out) as Record<string, unknown>;
        if (code === 0 && !parsed.error) return resolve(parsed);
        reject(new AppError("VALIDATION_FAILED", String(parsed.error ?? "Preview failed.")));
      } catch {
        reject(new AppError("PROVIDER_UNAVAILABLE", "The preview transcriber did not finish. Nothing was charged; try again."));
        if (err) console.error(JSON.stringify({ msg: "preview transcriber failed", code, stderr: err.slice(-500) }));
      }
    });
  });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function registerPreviewRoutes(app: FastifyInstance, ctx: Ctx, facilitator: Facilitator | null) {
  const cfg = ctx.cfg;
  let inflight = 0;
  const resourceUrl = (id: string) => `${cfg.APP_URL.replace(/\/$/, "")}/v1/preview/orders/${id}/resource`;
  /** Orders whose payment this process is settling right now. */
  const settling = new Set<string>();

  // ---- The facilitator's own HTTP surface (x402 v2 section 7). ----
  if (facilitator) {
    app.get("/v1/x402/facilitator/supported", async () => facilitator.supported());
    app.post("/v1/x402/facilitator/verify", { config: { rateLimit: "auth" } }, async (req) => {
      const b = req.body as { x402Version?: unknown; paymentPayload?: PaymentPayload; paymentRequirements?: never };
      return facilitator.verify(b?.x402Version, b?.paymentPayload as PaymentPayload, b?.paymentRequirements as never);
    });
    app.post("/v1/x402/facilitator/settle", { config: { rateLimit: "auth" } }, async (req) => {
      const b = req.body as { x402Version?: unknown; paymentPayload?: PaymentPayload; paymentRequirements?: never };
      return facilitator.settle(b?.x402Version, b?.paymentPayload as PaymentPayload, b?.paymentRequirements as never);
    });
  }

  const enabled = () => {
    if (!cfg.X402_ENABLED || !cfg.PREVIEW_PROVIDER_ADDRESS) throw new AppError("NOT_FOUND", "Paid previews are not enabled on this deployment.");
    return getAddress(cfg.PREVIEW_PROVIDER_ADDRESS);
  };

  const view = (o: OrderRow) => ({
    id: o.id,
    state: o.state,
    sampleId: o.sample_id,
    price: { atomic: o.price_atomic, display: formatTusd8(o.price_atomic, { unit: true }) },
    payTo: o.pay_to,
    network: o.network,
    asset: o.asset,
    challengeExpiresAt: o.challenge_expires_at,
    requestDigest: o.request_digest,
    previewSha256: o.preview_sha256,
    payer: o.payer,
    txHash: o.tx_hash,
    txUrl: o.tx_hash ? `${cfg.AEVUM_EXPLORER_URL}/tx/${o.tx_hash}` : null,
    resourceUrl: resourceUrl(o.id),
    facilitator: { kind: "self-hosted x402 facilitator", url: `${cfg.APP_URL.replace(/\/$/, "")}/v1/x402/facilitator` },
    createdAt: o.created_at,
  });

  app.get("/v1/preview", async () => {
    const payTo = cfg.X402_ENABLED && cfg.PREVIEW_PROVIDER_ADDRESS ? getAddress(cfg.PREVIEW_PROVIDER_ADDRESS) : null;
    return {
      data: {
        enabled: Boolean(payTo && facilitator),
        x402Version: X402_VERSION,
        scheme: "exact",
        network: NETWORK,
        asset: getAddress(TUSD8_ADDRESS),
        payTo,
        price: { atomic: cfg.PREVIEW_PRICE_ATOMIC.toString(), display: formatTusd8(cfg.PREVIEW_PRICE_ATOMIC, { unit: true }) },
        maxClipMs: 15_000,
        facilitator: { kind: "self-hosted x402 facilitator", url: `${cfg.APP_URL.replace(/\/$/, "")}/v1/x402/facilitator`, signer: facilitator?.address ?? null },
        samples: (await loadSamples(ctx)).map((s) => ({ id: s.id, title: s.title, durationMs: s.durationMs, license: s.license })),
      },
    };
  });

  app.post("/v1/preview/orders", { config: { rateLimit: "demo" } }, async (req, reply) => {
    const payTo = enabled();
    const body = createBody.parse(req.body ?? {});
    const sample = (await loadSamples(ctx)).find((s) => s.id === body.sampleId);
    if (!sample) throw new AppError("NOT_FOUND", "No such sample.");
    if (body.startMs >= sample.durationMs) throw new AppError("VALIDATION_FAILED", "Start is past the end of the recording.");
    // Reserve a transcriber slot before anything async, so the capacity and daily checks below see every
    // request in flight (single-instance core; see README "Known constraints").
    if (inflight >= PREVIEW_MAX_CONCURRENT) throw new AppError("PROVIDER_UNAVAILABLE", "The preview transcriber is busy. Nothing was charged; try again in a few seconds.");
    inflight++;
    let created: OrderRow;
    try {
      const [cnt] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from preview_orders where created_at > now() - interval '24 hours'`;
      if ((cnt?.n ?? 0) + inflight > cfg.PREVIEW_DAILY_LIMIT) throw new AppError("RATE_LIMITED", "The daily preview allowance is used up. Try again tomorrow.");

      const durationMs = Math.min(body.durationMs, sample.durationMs - body.startMs);
      const requestDigest = sha256(canonicalJson({ sampleId: sample.id, sampleSha256: sample.sha256, startMs: body.startMs, durationMs, model: PREVIEW_MODEL }));
      const id = crypto.randomUUID();
      // The same sample, range and model always give the same preview: reuse the stored one instead of running the model again.
      const [cached] = await ctx.sql<{ preview_object_key: string; preview_sha256: string }[]>`
        select preview_object_key, preview_sha256 from preview_orders where request_digest = ${requestDigest} order by created_at desc limit 1`;
      let key: string;
      let digest: string;
      if (cached && (await ctx.storage.get(cached.preview_object_key).then(() => true, () => false))) {
        key = cached.preview_object_key;
        digest = cached.preview_sha256;
      } else {
        const result = await runPreview(ctx, join(cfg.SAMPLES_DIR, "prepared", sample.id, "normalized.wav"), body.startMs, durationMs);
        const doc = {
          kind: "cuewright.caption-preview.v1",
          sample: { id: sample.id, title: sample.title, license: sample.license, attribution: sample.attribution, sourceUrl: sample.sourceUrl },
          requestDigest,
          ...result,
        };
        const bytes = canonicalJson(doc);
        key = `preview/${id}.json`;
        await ctx.storage.put(key, bytes);
        digest = sha256(bytes);
      }
      const [o] = await ctx.sql<OrderRow[]>`
        insert into preview_orders (id, buyer_ref, sample_id, request_digest, price_atomic, pay_to, network, asset, challenge_expires_at, preview_object_key, preview_sha256)
        values (${id}, ${"x402"}, ${sample.id}, ${requestDigest}, ${cfg.PREVIEW_PRICE_ATOMIC.toString()}, ${payTo.toLowerCase()}, ${NETWORK}, ${TUSD8_ADDRESS.toLowerCase()},
                now() + make_interval(mins => ${CHALLENGE_TTL_MIN}), ${key}, ${digest})
        returning *`;
      created = o!;
    } finally {
      inflight--;
    }
    reply.code(201);
    return { data: view(created) };
  });

  app.get("/v1/preview/orders/:id", async (req) => {
    const o = await load((req.params as { id: string }).id);
    return { data: view(o) };
  });

  async function load(id: string): Promise<OrderRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("NOT_FOUND", "No such preview order.");
    const [o] = await ctx.sql<OrderRow[]>`select * from preview_orders where id = ${id}`;
    if (!o) throw new AppError("NOT_FOUND", "No such preview order.");
    return o;
  }

  const requirementsFor = (o: OrderRow) => exactRequirements(BigInt(o.price_atomic), o.pay_to, MAX_TIMEOUT_SEC);

  function challenge(reply: FastifyReply, o: OrderRow, error: string, settlement?: SettlementResponse) {
    const required = {
      x402Version: X402_VERSION,
      error,
      resource: { url: resourceUrl(o.id), description: "Caption preview (at most 15 s) of a licensed sample, prepared before payment", mimeType: "application/json", serviceName: "Cuewright preview" },
      accepts: [requirementsFor(o)],
      extensions: {},
    };
    reply.code(402).header("payment-required", b64json.encode(required));
    if (settlement) reply.header("payment-response", b64json.encode(settlement));
    return { ...required, order: view(o) };
  }

  async function deliver(reply: FastifyReply, o: OrderRow) {
    const doc = JSON.parse((await ctx.storage.get(o.preview_object_key)).toString("utf8")) as Record<string, unknown>;
    const settlement: SettlementResponse = { success: true, transaction: o.tx_hash ?? "", network: o.network, payer: o.payer ?? undefined, amount: o.price_atomic };
    reply.code(200).header("payment-response", b64json.encode(settlement));
    return { data: { order: view(o), preview: doc } };
  }

  /** Settle through the configured facilitator, or directly through this process's own. */
  async function settlePayment(payload: PaymentPayload, o: OrderRow): Promise<SettlementResponse> {
    if (!cfg.X402_FACILITATOR_URL) return facilitator!.settle(X402_VERSION, payload, requirementsFor(o));
    const res = await fetch(`${cfg.X402_FACILITATOR_URL.replace(/\/$/, "")}/settle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: X402_VERSION, paymentPayload: payload, paymentRequirements: requirementsFor(o) }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`facilitator answered ${res.status}`);
    return (await res.json()) as SettlementResponse;
  }

  /** Did this transaction spend the order's authorization AND move exactly its price from the payer to the payee? */
  async function pays(hash: Hex, o: OrderRow): Promise<boolean> {
    const r = await ctx.chain.getTransactionReceipt({ hash }).catch(() => null);
    if (r?.status !== "success") return false;
    const logs = r.logs.filter((l) => getAddress(l.address) === getAddress(TUSD8_ADDRESS));
    const used = parseEventLogs({ abi: [AUTH_USED], logs }).some((l) => getAddress(l.args.authorizer) === getAddress(o.payer!) && l.args.nonce.toLowerCase() === o.auth_nonce);
    const moved = parseEventLogs({ abi: [TRANSFER], logs }).some(
      (l) => getAddress(l.args.from) === getAddress(o.payer!) && getAddress(l.args.to) === getAddress(o.pay_to) && l.args.value === BigInt(o.price_atomic),
    );
    return used && moved;
  }

  /** Find the payment on Aevum by its authorization, whoever relayed it. A nonce spent on anything else doesn't count. */
  async function findPayment(o: OrderRow): Promise<Hex | null> {
    const head = await ctx.chain.getBlockNumber();
    const ageSec = Math.ceil((Date.now() - o.created_at.getTime()) / 1000);
    const span = BigInt(Math.min(ageSec + 120, 20_000)); // blocks are at least a second apart
    for (let to = head; to + span > head && to > 0n; to -= MAX_LOG_RANGE) {
      const from = to - MAX_LOG_RANGE + 1n > 0n ? to - MAX_LOG_RANGE + 1n : 0n;
      const logs = await ctx.chain.getLogs({ address: getAddress(TUSD8_ADDRESS), event: AUTH_USED, args: { authorizer: getAddress(o.payer!), nonce: o.auth_nonce as Hex }, fromBlock: from, toBlock: to });
      for (const l of logs) if (await pays(l.transactionHash, o)) return l.transactionHash;
    }
    return null;
  }

  const markPaid = async (o: OrderRow, tx: string) => {
    const [u] = await ctx.sql<OrderRow[]>`update preview_orders set state = 'PAID', tx_hash = ${tx}, updated_at = now() where id = ${o.id} and state = 'SETTLING' returning *`;
    return u ?? (await load(o.id));
  };
  const askAgain = async (o: OrderRow) => {
    const [u] = await ctx.sql<OrderRow[]>`
      update preview_orders set state = 'CHALLENGED', payload_digest = null, payer = null, auth_nonce = null, tx_hash = null, updated_at = now()
      where id = ${o.id} and state = 'SETTLING' returning *`;
    return u ?? (await load(o.id));
  };

  /** Settlement outcome unknown (lost response or pending): the chain decides. */
  async function reconcile(o: OrderRow): Promise<OrderRow> {
    if (o.tx_hash && (await pays(o.tx_hash as Hex, o))) return markPaid(o, o.tx_hash);
    const tx = await findPayment(o);
    if (tx) return markPaid(o, tx);
    // Not on chain. The authorization expires within MAX_TIMEOUT_SEC, so after this long it can't be mined any more.
    return Date.now() - o.updated_at.getTime() > STUCK_AFTER_MS ? askAgain(o) : o;
  }

  const pending = (reply: FastifyReply, o: OrderRow, s?: SettlementResponse) => {
    reply.code(202).header("retry-after", "5");
    if (s) reply.header("payment-response", b64json.encode(s));
    return { data: { order: view(o) }, message: "Payment submitted; waiting for confirmation. Repeat the same request." };
  };

  app.get("/v1/preview/orders/:id/resource", async (req, reply) => {
    enabled();
    if (!facilitator && !cfg.X402_FACILITATOR_URL) throw new AppError("PROVIDER_UNAVAILABLE", "The x402 facilitator is not configured.");
    let o = await load((req.params as { id: string }).id);
    const header = req.headers["payment-signature"];
    if (typeof header !== "string" || !header) {
      if (o.state === "PAID") return challenge(reply, o, "This preview is paid. Resend the PAYMENT-SIGNATURE that paid for it to retrieve it again.");
      if (o.challenge_expires_at.getTime() < Date.now()) throw new AppError("QUOTE_EXPIRED", "This preview order expired before payment. Create a new one.");
      return challenge(reply, o, "PAYMENT-SIGNATURE header is required");
    }

    let payload: PaymentPayload;
    try {
      payload = b64json.decode<PaymentPayload>(header);
      if (!payload?.payload?.authorization?.nonce || !payload.payload.authorization.from) throw new Error("shape");
    } catch {
      reply.code(400);
      return { x402Version: X402_VERSION, error: "invalid_payload", message: "PAYMENT-SIGNATURE must be base64 of an x402 v2 PaymentPayload." };
    }
    const digest = sha256(canonicalJson(payload));

    // The same request again while its payment is being settled, or the same payment as before: never a second charge.
    if (settling.has(o.id)) {
      if (o.payload_digest === digest) return pending(reply, o);
      reply.code(409);
      return { error: { code: "STATE_CONFLICT", message: "Another payment for this order is being settled." } };
    }
    if (o.state === "SETTLING") o = await reconcile(o);
    if (o.state === "PAID") {
      if (o.payload_digest === digest) return deliver(reply, o);
      return challenge(reply, o, "This preview was paid with a different payment. Resend that PAYMENT-SIGNATURE.");
    }
    if (o.state === "SETTLING") {
      if (o.payload_digest !== digest) {
        reply.code(409);
        return { error: { code: "STATE_CONFLICT", message: "Another payment for this order is being settled." } };
      }
      if (o.tx_hash || settling.has(o.id)) return pending(reply, o);
      // Submitting the same authorization again is safe: the token accepts it at most once.
      return settleOrder(reply, payload, o);
    }
    if (o.state !== "CHALLENGED") throw new AppError("STATE_CONFLICT", `Order is ${o.state}.`);
    if (o.challenge_expires_at.getTime() < Date.now()) throw new AppError("QUOTE_EXPIRED", "This preview order expired before payment. Create a new one.");

    const a = payload.payload.authorization;
    if (!/^0x[0-9a-fA-F]{40}$/.test(a.from) || !/^0x[0-9a-fA-F]{64}$/.test(a.nonce)) return challenge(reply, o, "invalid_payload");
    // Bind this payload to this order before settling, so a crash mid-settlement can be reconciled and the payload
    // can never be replayed against another order.
    let bound: OrderRow | undefined;
    try {
      [bound] = await ctx.sql<OrderRow[]>`
        update preview_orders set state = 'SETTLING', payload_digest = ${digest}, payer = ${a.from.toLowerCase()}, auth_nonce = ${a.nonce.toLowerCase()}, updated_at = now()
        where id = ${o.id} and state = 'CHALLENGED' returning *`;
    } catch {
      reply.code(409);
      return { error: { code: "STATE_CONFLICT", message: "This payment authorization was already used for another order." } };
    }
    if (!bound) {
      reply.code(409);
      return { error: { code: "STATE_CONFLICT", message: "Another payment for this order is being settled." } };
    }

    req.log.info({ order: bound.id }, "x402 preview payment received");
    return settleOrder(reply, payload, bound);
  });

  async function settleOrder(reply: FastifyReply, payload: PaymentPayload, o: OrderRow) {
    settling.add(o.id);
    try {
      let s: SettlementResponse;
      try {
        s = await settlePayment(payload, o);
      } catch {
        const r = await reconcile(o).catch(() => o);
        if (r.state === "PAID") return await deliver(reply, r);
        throw new AppError("PROVIDER_UNAVAILABLE", "We couldn't confirm this payment yet. Repeat the same request with the same PAYMENT-SIGNATURE; it can't be charged twice.");
      }
      if (s.success) return await deliver(reply, await markPaid(o, s.transaction));
      if (s.errorReason === "settlement_pending" && s.transaction) {
        const [p] = await ctx.sql<OrderRow[]>`update preview_orders set tx_hash = ${s.transaction}, updated_at = now() where id = ${o.id} and state = 'SETTLING' returning *`;
        return pending(reply, p ?? (await load(o.id)), s);
      }
      // Refused. An already-used authorization may be our own earlier submission, so look for the payment first.
      if (s.errorReason === "invalid_transaction_state" || s.errorReason === "unexpected_settle_error") {
        const tx = await findPayment(o).catch(() => undefined);
        if (tx) return await deliver(reply, await markPaid(o, tx));
        // The chain couldn't be read, or the submission failed without a transaction hash (it may still land):
        // don't ask for a second payment.
        if (tx === undefined || (s.errorReason === "unexpected_settle_error" && !s.transaction)) return pending(reply, o, s);
      }
      return challenge(reply, await askAgain(o), s.errorReason ?? "payment_failed", s);
    } finally {
      settling.delete(o.id);
    }
  }
}
