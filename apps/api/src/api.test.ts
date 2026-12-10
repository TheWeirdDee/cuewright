import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, parseAbiItem, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { FastifyInstance } from "fastify";
import { TUSD8_ADDRESS, textDigest } from "@cuewright/aevum";
import type { Sql } from "@cuewright/db";
import { hex, seedAssignment, seedJob, seedResult, TEST_DATABASE_URL, testDb } from "@cuewright/db/testing";
import { canonicalJson } from "@cuewright/shared";
import { signExactPayment, type PaymentRequired } from "@cuewright/sdk";
import { issueApiKey } from "./auth.ts";
import { configSchema } from "./config.ts";
import type { Ctx } from "./context.ts";
import { hmacHex } from "./crypto.ts";
import { deserializeMandate, policyFor, refreshMandate } from "./jobs.ts";
import { buildApp } from "./main.ts";
import { queueFunding } from "./routes/buyer.ts";
import { exactRequirements } from "./x402/facilitator.ts";

describe("acceptance policy", () => {
  it("hashes the same way the Python verifier does (workers/tests/test_verifier.py holds the same vector)", () => {
    const policy = policyFor("standard", 120);
    expect(textDigest(canonicalJson(policy))).toBe("0x2809f7543ea74a00487167fa83cb70f5c8d22a981e70a6a4e792ea165b481178");
  });
  it("states the thresholds the verifier applies", () => {
    expect(policyFor("standard", 120)).toMatchObject({ version: "cuewright.policy.v2", acceptMaxWer: 0.35, rejectMinWer: 0.75, maxCharsPerSec: 35 });
  });
});

describe("proxy setting", () => {
  it("accepts true, false or a hop count and nothing else", () => {
    const parse = (v: string) => configSchema.shape.TRUST_PROXY.safeParse(v);
    expect(parse("true").data).toBe(true);
    expect(parse("2").data).toBe(2);
    expect(parse("yes").success).toBe(false);
  });
});

const payTo = getAddress(hex(20));
const AUTH_USED = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

describe.skipIf(!TEST_DATABASE_URL)("API", () => {
  let sql: Sql;
  let drop: () => Promise<void>;
  let dir: string;
  let app: FastifyInstance;
  let ctx: Ctx;
  /** Transfers the stub chain has mined: nonce → receipt logs. */
  const mined = new Map<string, { hash: Hex; logs: unknown[] }>();
  const spent = new Set<string>();
  let chainDown = false;

  beforeAll(async () => {
    ({ sql, drop } = await testDb());
    dir = await mkdtemp(join(tmpdir(), "cw-api-"));
    await writeFile(join(dir, "index.json"), JSON.stringify({ samples: [] }));
    const chain = {
      getBlockNumber: async () => {
        if (chainDown) throw new Error("rpc down");
        return 1000n;
      },
      getLogs: async ({ args }: { args: { nonce: string } }) => (mined.has(args.nonce) ? [{ transactionHash: mined.get(args.nonce)!.hash }] : []),
      getTransactionReceipt: async ({ hash }: { hash: string }) => {
        const m = [...mined.values()].find((x) => x.hash === hash);
        if (!m) throw new Error("not found");
        return { status: "success", logs: m.logs };
      },
      readContract: async ({ functionName, args }: { functionName: string; args: string[] }) => {
        if (chainDown) throw new Error("rpc down");
        return functionName === "balanceOf" ? 10n ** 9n : spent.has(String(args[1]).toLowerCase());
      },
      simulateContract: async () => ({}),
      getTransaction: async () => null,
    } as unknown as PublicClient;
    const cfg = configSchema.parse({
      APP_ENV: "test", APP_URL: "http://localhost:3000", ALLOWED_ORIGINS: "http://localhost:3000", DATABASE_URL: TEST_DATABASE_URL, STORAGE_DIR: dir, SAMPLES_DIR: dir,
      SESSION_SECRET: "s".repeat(32), API_KEY_PEPPER: "p".repeat(32), ENCRYPTION_KEY: "0".repeat(64), SETTLEMENT_ADDRESS: hex(20), PROVIDER_REGISTRY_ADDRESS: hex(20),
      DEPLOY_BLOCK: "1", DEPLOY_COMMIT: "abcdef0", AGENT_ADDRESS: hex(20), VERIFIER_ADDRESS: hex(20), AEVUM_RPC_URL: "http://127.0.0.1:1",
      X402_ENABLED: "true", PREVIEW_PROVIDER_ADDRESS: payTo, X402_FACILITATOR_PRIVATE_KEY: generatePrivateKey(),
    });
    ({ app, ctx } = await buildApp(cfg, { sql, chain }));
    await app.ready();
  });
  afterAll(async () => {
    await app?.close();
    await drop?.();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    chainDown = false;
  });

  /** A signed-in browser session for this user. */
  async function as(userId: string) {
    const token = hex(16).slice(2);
    await sql`insert into sessions (token_hash, user_id, csrf_token, expires_at, idle_expires_at)
      values (${hmacHex(ctx.cfg.API_KEY_PEPPER, token)}, ${userId}, 'csrf', now() + interval '1 hour', now() + interval '1 hour')`;
    let ip = 0;
    return (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown, headers: Record<string, string> = {}) =>
      app.inject({ method, url, remoteAddress: `10.0.${Math.floor(Math.random() * 250)}.${++ip}`, headers: { cookie: `cw_session=${token}`, "x-csrf-token": "csrf", ...headers }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  }
  const status = async (id: string) => (await sql<{ status: string }[]>`select status from jobs where id = ${id}`)[0]!.status;

  it("answers 404, not 500, for an id that can't exist", async () => {
    const j = await seedJob(sql);
    const r = await (await as(j.userId))("GET", "/v1/jobs/not-a-uuid");
    expect(r.statusCode).toBe(404);
  });

  it("never shows one customer's job or recording to another", async () => {
    const mine = await seedJob(sql);
    const theirs = await seedJob(sql);
    const call = await as(mine.userId);
    expect((await call("GET", `/v1/jobs/${theirs.jobId}`)).statusCode).toBe(404);
    expect((await call("POST", `/v1/jobs/${theirs.jobId}/pause`, {})).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/media/${theirs.mediaId}`)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/jobs/${theirs.jobId}/data`)).statusCode).toBe(404);
  });

  it("refuses changes without the CSRF token", async () => {
    const j = await seedJob(sql);
    const r = await (await as(j.userId))("POST", `/v1/jobs/${j.jobId}/pause`, {}, { "x-csrf-token": "wrong" });
    expect(r.statusCode).toBe(403);
    expect(await status(j.jobId)).toBe("ACTIVE");
  });

  describe("uploads", () => {
    const upload = { "content-type": "audio/wav", "x-file-name": "a.wav", "x-rights-ack": "true" };
    it("demo visitors can't upload", async () => {
      const j = await seedJob(sql, { isDemo: true });
      expect((await (await as(j.userId))("POST", "/v1/uploads", "RIFF", upload)).statusCode).toBe(403);
    });
    it("one workspace can't flood the queue", async () => {
      const j = await seedJob(sql);
      const call = await as(j.userId);
      expect((await call("POST", "/v1/uploads", "RIFF", upload)).statusCode).toBe(202);
      expect((await call("POST", "/v1/uploads", "RIFF", upload)).statusCode).toBe(202);
      expect((await call("POST", "/v1/uploads", "RIFF", upload)).statusCode).toBe(429);
    });
    it("an unused upload can be deleted, file and all", async () => {
      const j = await seedJob(sql);
      const call = await as(j.userId);
      const { mediaId } = (await call("POST", "/v1/uploads", "RIFF", upload)).json().data;
      expect(await ctx.storage.exists(`media/${mediaId}`)).toBe(true);
      expect((await call("DELETE", `/v1/media/${mediaId}`)).statusCode).toBe(200);
      expect(await ctx.storage.exists(`media/${mediaId}`)).toBe(false);
    });
  });

  describe("pause and resume", () => {
    it("pauses a job in review and returns it to review", async () => {
      const j = await seedJob(sql, { status: "REVIEW_REQUIRED" });
      await sql`update segments set state = 'REVIEW_REQUIRED' where id = ${j.segments[0]!}`;
      const call = await as(j.userId);
      expect((await call("POST", `/v1/jobs/${j.jobId}/pause`, {})).statusCode).toBe(200);
      expect(await status(j.jobId)).toBe("PAUSED");
      await call("POST", `/v1/jobs/${j.jobId}/resume`, {});
      expect(await status(j.jobId)).toBe("REVIEW_REQUIRED");
    });
    it("a revoked agent can't be resumed, and a closed job can't be paused", async () => {
      const revoked = await seedJob(sql, { status: "PAUSED" });
      await sql`update jobs set pause_reason = 'agent_revoked' where id = ${revoked.jobId}`;
      expect((await (await as(revoked.userId))("POST", `/v1/jobs/${revoked.jobId}/resume`, {})).statusCode).toBe(409);
      const done = await seedJob(sql, { status: "COMPLETE" });
      expect((await (await as(done.userId))("POST", `/v1/jobs/${done.jobId}/pause`, {})).statusCode).toBe(409);
    });
  });

  describe("funding", () => {
    const mandate = (ageSec: number) => {
      const plannedAt = Math.floor(Date.now() / 1000) - ageSec;
      return { jobId: hex(32), owner: hex(20), agent: hex(20), verifier: hex(20), manifestRoot: hex(32), providerRoot: hex(32), policyHash: hex(32), cap: "100000", maxSegment: "30000", segmentCount: 2,
        maxAttempts: 4, jobDeadline: String(plannedAt + 3600), sessionExpiry: String(plannedAt + 3300), fundingNonce: hex(32), mandateExpiry: String(plannedAt + 900) };
    };
    it("can be queued again after it failed", async () => {
      const j = await seedJob(sql, { status: "QUOTED" });
      await queueFunding(ctx, j.jobId, "0x01", "0x02");
      await sql`update outbox set done_at = now() where semantic_key = ${`job.fund:${j.jobId}`}`;
      await sql`update jobs set status = 'QUOTED' where id = ${j.jobId}`;
      await queueFunding(ctx, j.jobId, "0x03", "0x04");
      const [row] = await sql<{ payload: { ownerSignature: string }; done_at: Date | null }[]>`select payload, done_at from outbox where semantic_key = ${`job.fund:${j.jobId}`}`;
      expect(row).toMatchObject({ done_at: null, payload: { ownerSignature: "0x03" } });
      await expect(queueFunding(ctx, j.jobId, "0x05", "0x06")).rejects.toThrow(/already funded/);
    });
    it("an expired approval gets new dates and changes nothing else", async () => {
      const old = mandate(1800);
      const j = await seedJob(sql, { status: "QUOTED", mandate: old });
      await sql`update jobs set mandate_json = ${sql.json(old)} where id = ${j.jobId}`;
      const next = await refreshMandate(ctx, j.jobId, deserializeMandate(old));
      expect(Number(next.mandateExpiry)).toBeGreaterThan(Date.now() / 1000 + 800);
      expect(next.fundingNonce).not.toBe(old.fundingNonce);
      const before = deserializeMandate(old);
      for (const k of ["cap", "maxSegment", "manifestRoot", "providerRoot", "policyHash", "owner", "agent", "verifier", "segmentCount", "maxAttempts"] as const) expect(next[k]).toEqual(before[k]);
    });
    it("leaves a fresh approval, and a job being funded, alone", async () => {
      const fresh = mandate(10);
      const a = await seedJob(sql, { status: "QUOTED", mandate: fresh });
      expect((await refreshMandate(ctx, a.jobId, deserializeMandate(fresh))).fundingNonce).toBe(fresh.fundingNonce);
      const old = mandate(1800);
      const b = await seedJob(sql, { status: "FUNDING_PENDING", mandate: old });
      expect((await refreshMandate(ctx, b.jobId, deserializeMandate(old))).fundingNonce).toBe(old.fundingNonce);
    });
  });

  describe("verifier queue", () => {
    it("hands a result out again if the first verifier vanished, and not before", async () => {
      const { token } = await issueApiKey(ctx, { service: "verifier" }, "v", ["verifier"]);
      const claim = () => app.inject({ method: "POST", url: "/v1/verifier/claim", headers: { authorization: `Bearer ${token}` } });
      const j = await seedJob(sql);
      const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "DELIVERED" });
      const id = await seedResult(sql, a.assignmentId);
      expect((await claim()).json().data.resultId).toBe(id);
      expect((await claim()).statusCode).toBe(204);
      await sql`update validation_runs set started_at = now() - interval '31 seconds' where result_id = ${id}`;
      expect((await claim()).json().data.resultId).toBe(id);
      await sql`update jobs set status = 'CANCELLED' where id = ${j.jobId}`;
      await sql`update validation_runs set started_at = now() - interval '31 seconds' where result_id = ${id}`;
      expect((await claim()).statusCode).toBe(204);
      const late = await app.inject({ method: "POST", url: `/v1/verifier/results/${id}/decision`, headers: { authorization: `Bearer ${token}` }, payload: { decision: "REJECT", reason: "x", metrics: {}, structuralErrors: [] } });
      expect(late.statusCode).toBe(409);
    });
  });

  it("workers only receive work for jobs that are still open", async () => {
    const j = await seedJob(sql);
    const provider = j.providers[0]!.id;
    const { token } = await issueApiKey(ctx, { providerId: provider }, "p", ["provider:quote", "provider:work"]);
    const call = (url: string, payload?: object) => app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
    await call("/v1/provider/workers/w1/heartbeat", { modelDigest: "m", hardware: "h", softwareVersion: "1", capacity: 1 });
    await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: provider });
    await sql`update jobs set status = 'CANCELLED' where id = ${j.jobId}`;
    expect((await call("/v1/provider/workers/w1/claim")).statusCode).toBe(204);
    await sql`update jobs set status = 'ACTIVE' where id = ${j.jobId}`;
    expect((await call("/v1/provider/workers/w1/claim")).statusCode).toBe(200);
  });

  describe("paid previews (x402)", () => {
    const buyer = privateKeyToAccount(generatePrivateKey());
    const req = exactRequirements(10_000n, payTo, 300);
    async function order() {
      const id = crypto.randomUUID();
      await mkdir(join(dir, "preview"), { recursive: true });
      await writeFile(join(dir, "preview", `${id}.json`), '{"cues":[]}');
      await sql`insert into preview_orders (id, buyer_ref, sample_id, request_digest, price_atomic, pay_to, network, asset, challenge_expires_at, preview_object_key, preview_sha256)
        values (${id}, 'x402', 's', 'd', '10000', ${payTo.toLowerCase()}, 'eip155:44005', ${TUSD8_ADDRESS.toLowerCase()}, now() + interval '30 minutes', ${`preview/${id}.json`}, 'x')`;
      return id;
    }
    const required: PaymentRequired = { x402Version: 2, resource: { url: "https://x/resource" }, accepts: [req as never] };
    const payment = async () => {
      const p = await signExactPayment(buyer, required, req as never);
      return { header: Buffer.from(JSON.stringify(p)).toString("base64"), nonce: (p as { payload: { authorization: { nonce: Hex } } }).payload.authorization.nonce, digest: createHash("sha256").update(canonicalJson(p)).digest("hex") };
    };
    const mine = (nonce: Hex, to: string, value: bigint) => {
      const hash = keccak256(nonce);
      mined.set(nonce.toLowerCase(), {
        hash,
        logs: [
          { address: TUSD8_ADDRESS, topics: encodeEventTopics({ abi: [AUTH_USED], args: { authorizer: buyer.address, nonce } }), data: "0x" },
          { address: TUSD8_ADDRESS, topics: encodeEventTopics({ abi: [TRANSFER], args: { from: buyer.address, to: to as Hex } }), data: encodeAbiParameters([{ type: "uint256" }], [value]) },
        ],
      });
      spent.add(nonce.toLowerCase());
      return hash;
    };
    const get = (id: string, header?: string) => app.inject({ method: "GET", url: `/v1/preview/orders/${id}/resource`, headers: header ? { "payment-signature": header } : {} });
    const state = async (id: string) => (await sql<{ state: string; tx_hash: string | null }[]>`select state, tx_hash from preview_orders where id = ${id}`)[0]!;

    it("asks for payment first", async () => {
      const r = await get(await order());
      expect(r.statusCode).toBe(402);
      expect(r.headers["payment-required"]).toBeTruthy();
    });

    it("delivers when the payment reached the chain but the answer was lost", async () => {
      const id = await order();
      const p = await payment();
      await sql`update preview_orders set state = 'SETTLING', payload_digest = ${p.digest}, payer = ${buyer.address.toLowerCase()}, auth_nonce = ${p.nonce.toLowerCase()} where id = ${id}`;
      const hash = mine(p.nonce, payTo, 10_000n);
      expect((await get(id, p.header)).statusCode).toBe(200);
      expect(await state(id)).toEqual({ state: "PAID", tx_hash: hash });
      expect((await get(id, p.header)).statusCode).toBe(200); // and again, without a second charge
    });

    it("an authorization spent on something else buys nothing", async () => {
      const id = await order();
      const p = await payment();
      mine(p.nonce, hex(20), 10_000n);
      const r = await get(id, p.header);
      expect(r.statusCode).toBe(402);
      expect((await state(id)).state).toBe("CHALLENGED");
    });

    it("never forgets a payment it can't look up, and refuses a second one meanwhile", async () => {
      const id = await order();
      const p = await payment();
      chainDown = true;
      const r = await get(id, p.header);
      expect(r.statusCode).toBeGreaterThanOrEqual(500);
      expect((await state(id)).state).toBe("SETTLING");
      chainDown = false;
      expect((await get(id, (await payment()).header)).statusCode).toBe(409);
    });
  });
});
