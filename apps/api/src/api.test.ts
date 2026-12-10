import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, parseAbiItem, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { FastifyInstance } from "fastify";
import { TUSD8_ADDRESS, appDomain, cuewrightTypes, resultCommitment, textDigest } from "@cuewright/aevum";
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
    expect(textDigest(canonicalJson(policy))).toBe("0x4c8eb18d04caaa062183384a470de4060bf10107982e8257d3f6136051228769");
  });
  it("states the thresholds the verifier applies", () => {
    expect(policyFor("standard", 120)).toMatchObject({ version: "cuewright.policy.v2", acceptMaxWer: 0.25, rejectMinWer: 0.75, maxCharsPerSec: 35 });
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
  let cfgInput: () => Record<string, unknown>;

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
      getBalance: async () => 10n ** 18n,
      simulateContract: async () => ({}),
      getTransaction: async () => null,
    } as unknown as PublicClient;
    cfgInput = () => ({
      APP_ENV: "test", APP_URL: "http://localhost:3000", ALLOWED_ORIGINS: "http://localhost:3000", DATABASE_URL: TEST_DATABASE_URL, STORAGE_DIR: dir, SAMPLES_DIR: dir,
      SESSION_SECRET: "s".repeat(32), API_KEY_PEPPER: "p".repeat(32), ENCRYPTION_KEY: "0".repeat(64), SETTLEMENT_ADDRESS: hex(20), PROVIDER_REGISTRY_ADDRESS: hex(20),
      DEPLOY_BLOCK: "1", DEPLOY_COMMIT: "abcdef0", AGENT_ADDRESS: hex(20), VERIFIER_ADDRESS: hex(20), AEVUM_RPC_URL: "http://127.0.0.1:1",
      X402_ENABLED: "true", PREVIEW_PROVIDER_ADDRESS: payTo, X402_FACILITATOR_PRIVATE_KEY: generatePrivateKey(),
    });
    const cfg = configSchema.parse(cfgInput());
    ({ app, ctx } = await buildApp(cfg, { sql, chain }));
    await app.ready();
  }, 60_000);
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

  it("two deliveries racing for one attempt: one wins, and the file kept is the one committed to", async () => {
    const worker = privateKeyToAccount(generatePrivateKey());
    const j = await seedJob(sql);
    const provider = j.providers[0]!.id;
    const { token } = await issueApiKey(ctx, { providerId: provider }, "p", ["provider:quote", "provider:work"]);
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: provider, state: "CLAIMED", deadlineInSec: 600 });
    await sql`update assignments set result_signer_snapshot = ${worker.address.toLowerCase()} where id = ${a.assignmentId}`;
    await sql`update segments set active_nonce = 1, state = 'PROCESSING' where id = ${j.segments[0]!}`;
    const [row] = await sql<{ lease_id: string; quote_digest: string; chain_deadline: bigint; segment_id: string; clip_sha256: string }[]>`
      select a.lease_id, a.quote_digest, a.chain_deadline, s.segment_id, s.clip_sha256 from assignments a join segments s on s.id = a.segment_id where a.id = ${a.assignmentId}`;
    const deliver = async (text: string) => {
      const words = [{ startMs: 0, endMs: 500, text, confidence: 0.9 }];
      const bytes = Buffer.from(JSON.stringify({
        schemaVersion: 1, jobId: j.chainJobId, segmentIndex: 0, segmentId: row!.segment_id, attemptNonce: "1", clipSha256: row!.clip_sha256, language: "en", words,
        cues: [{ startMs: 0, endMs: 500, text }], model: { id: "base", revision: "r1", computeType: "int8" }, workerTimings: { inferenceMs: 1, audioMs: 1 },
      }));
      const resultSha256 = `0x${createHash("sha256").update(bytes).digest("hex")}` as Hex;
      const resultSalt = hex(32) as Hex;
      const commitment = resultCommitment(resultSalt, resultSha256, j.chainJobId as Hex, 0, 1n);
      const signature = await worker.signTypedData({
        domain: appDomain(44005, getAddress(ctx.cfg.SETTLEMENT_ADDRESS)), types: { ProviderResult: cuewrightTypes.ProviderResult }, primaryType: "ProviderResult",
        message: { jobId: j.chainJobId as Hex, segmentIndex: 0, segmentId: row!.segment_id as Hex, attemptNonce: 1n, quoteDigest: row!.quote_digest as Hex, resultCommitment: commitment, resultValidUntil: BigInt(row!.chain_deadline) },
      });
      return app.inject({ method: "POST", url: `/v1/provider/assignments/${a.assignmentId}/result`, headers: { authorization: `Bearer ${token}` },
        payload: { leaseId: row!.lease_id, attemptNonce: "1", resultBase64: bytes.toString("base64"), resultSha256, resultSalt, resultCommitment: commitment, resultValidUntil: row!.chain_deadline.toString(), signature } });
    };
    const codes = (await Promise.all(["one", "two", "three", "four"].map(deliver))).map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    expect(codes.slice(1)).toEqual([409, 409, 409]);
    const saved = await sql<{ object_key: string; result_sha256: string }[]>`select object_key, result_sha256 from results where assignment_id = ${a.assignmentId}`;
    expect(saved).toHaveLength(1);
    expect(`0x${createHash("sha256").update(await ctx.storage.get(saved[0]!.object_key)).digest("hex")}`).toBe(saved[0]!.result_sha256);
    expect(await readdir(ctx.storage.path(`results/${a.assignmentId}`))).toHaveLength(1);
  });

  describe("demo", () => {
    const start = (cookie = "", csrf = "", i = Math.floor(Math.random() * 250)) =>
      app.inject({ method: "POST", url: "/v1/demo/sessions", payload: {}, remoteAddress: `10.8.${i}.${Math.floor(Math.random() * 250)}`, ...(cookie ? { headers: { cookie, "x-csrf-token": csrf } } : {}) });
    it("parallel starts can't exceed the limit, and a retry resumes the same wallet", async () => {
      await sql`update demo_sessions set status = 'CLOSED'`;
      const all = await Promise.all(Array.from({ length: 8 }, (_, i) => start("", "", i)));
      const ok = all.filter((r) => r.statusCode === 201);
      expect(ok).toHaveLength(ctx.cfg.DEMO_MAX_CONCURRENT);
      expect(all.filter((r) => r.statusCode === 429)).toHaveLength(8 - ctx.cfg.DEMO_MAX_CONCURRENT);
      const again = await start(String(ok[0]!.headers["set-cookie"]).split(";")[0], ok[0]!.json().data.csrf);
      expect(again.json().data).toMatchObject({ sessionId: ok[0]!.json().data.sessionId, resumed: true });
    });
    it("is never called ready while a service it needs is down, and says what is wrong", async () => {
      await sql`delete from service_heartbeats`;
      const d = (await app.inject({ method: "GET", url: "/v1/demo/status" })).json().data;
      expect(d.ready).toBe(false);
      expect(d.reason).toMatch(/\w/);
      expect(d.checks.verifier.ok).toBe(false);
      await sql`insert into service_heartbeats (name) values ('verifier') on conflict (name) do update set seen_at = now()`;
      expect((await app.inject({ method: "GET", url: "/v1/demo/status" })).json().data.checks.verifier.ok).toBe(true);
    });
  });

  describe("rate limits", () => {
    const secret = "a".repeat(64);
    /** How many of 25 calls to a 20-per-minute route got through. */
    const passed = async (call: (i: number) => { url: string; headers: Record<string, string> }) => {
      const limited = (await buildApp(configSchema.parse({ ...cfgInput(), SITE_PROXY_SECRET: secret }), { sql, chain: ctx.chain })).app;
      let n = 0;
      for (let i = 0; i < 25; i++) if ((await limited.inject({ method: "POST", remoteAddress: "10.9.9.9", payload: {}, ...call(i) })).statusCode !== 429) n++;
      await limited.close();
      return n;
    };
    const url = "/v1/auth/challenge";
    it("a direct caller can't escape by inventing addresses", async () => {
      expect(await passed((i) => ({ url, headers: { "x-forwarded-for": `1.2.3.${i}, 9.9.9.9`, "x-vercel-forwarded-for": `1.2.3.${i}` } }))).toBe(20);
    });
    it("a guessed secret is not believed", async () => {
      const r = await app.inject({ method: "GET", url: `/_site/${"b".repeat(64)}/v1/health` });
      expect(r.statusCode).toBe(404);
    });
    it("visitors of the website are counted one by one", async () => {
      expect(await passed((i) => ({ url: `/_site/${secret}${url}`, headers: { "x-vercel-forwarded-for": `1.2.3.${i}` } }))).toBe(25);
      expect(await passed(() => ({ url: `/_site/${secret}${url}`, headers: { "x-vercel-forwarded-for": "1.2.3.4" } }))).toBe(20);
    });
  });

  it("a rejected section is handed back by its worker at once, and only once", async () => {
    const worker = privateKeyToAccount(generatePrivateKey());
    const j = await seedJob(sql);
    const provider = j.providers[0]!.id;
    const { token } = await issueApiKey(ctx, { providerId: provider }, "p", ["provider:quote", "provider:work"]);
    const call = (url: string, payload: object) => app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload });
    const releasable = async () => (await call("/v1/provider/workers/w9/heartbeat", { modelDigest: "m", hardware: "h", softwareVersion: "1", capacity: 1 })).json().data.releasable;
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: provider, state: "DELIVERED", deadlineInSec: 600 });
    await sql`update assignments set result_signer_snapshot = ${worker.address.toLowerCase()} where id = ${a.assignmentId}`;
    const release = async () => {
      const [r] = await sql<{ quote_digest: string; chain_deadline: bigint }[]>`select quote_digest, chain_deadline from assignments where id = ${a.assignmentId}`;
      const message = { jobId: j.chainJobId as Hex, segmentIndex: 0, attemptNonce: 1n, quoteDigest: r!.quote_digest as Hex, validUntil: BigInt(r!.chain_deadline) };
      const signature = await worker.signTypedData({ domain: appDomain(44005, getAddress(ctx.cfg.SETTLEMENT_ADDRESS)), types: { Release: cuewrightTypes.Release }, primaryType: "Release", message });
      return call(`/v1/provider/assignments/${a.assignmentId}/release`, { signature, validUntil: message.validUntil.toString() });
    };
    // A delivered result may still be paid, so it can't be handed back.
    expect(await releasable()).toEqual([]);
    expect((await release()).statusCode).toBe(409);
    await sql`update assignments set state = 'REJECTED', failure_code = 'ACCEPTED_TOO_LATE' where id = ${a.assignmentId}`;
    expect(await releasable()).toEqual([]);
    await sql`update assignments set failure_code = 'OWNER_REJECTED' where id = ${a.assignmentId}`;
    expect(await releasable()).toMatchObject([{ assignmentId: a.assignmentId, message: { jobId: j.chainJobId, segmentIndex: 0, attemptNonce: "1" } }]);
    expect((await release()).statusCode).toBe(200);
    expect(await releasable()).toEqual([]);
    expect((await release()).statusCode).toBe(409);
    expect(await sql`select 1 from outbox where semantic_key = ${`release:${a.assignmentId}`}`).toHaveLength(1);
    const [row] = await sql`select state from assignments where id = ${a.assignmentId}`;
    expect(row!.state).toBe("RELEASE_PENDING");
    // Aevum refused the hand-back: the worker doesn't keep trying.
    await sql`update assignments set state = 'REJECTED', failure_code = 'RELEASE_REVERTED' where id = ${a.assignmentId}`;
    expect(await releasable()).toEqual([]);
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

  it("arms the demo interruption at claim time after the first payment, once only", async () => {
    const j = await seedJob(sql, { isDemo: true, segments: 3 });
    const provider = j.providers[0]!.id;
    await sql`update providers set slug = ${`drill-${crypto.randomUUID()}`} where slug = 'cuewright-a'`;
    await sql`update providers set slug = 'cuewright-a' where id = ${provider}`;
    await sql`update jobs set stall_scenario = '{"providerSlug":"cuewright-a","afterPaid":1}'::jsonb where id = ${j.jobId}`;
    await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: provider, state: 'ACCEPTED' });
    const next = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[1]!, providerId: provider });
    const { token } = await issueApiKey(ctx, { providerId: provider }, "drill", ["provider:work"]);
    const call = (url: string, payload?: object) => app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
    await call('/v1/provider/workers/drill/heartbeat', { modelDigest: 'm', hardware: 'h', softwareVersion: '1', capacity: 1 });
    const claim = await call('/v1/provider/workers/drill/claim');
    expect(claim.statusCode).toBe(200);
    expect(claim.json().data).toMatchObject({ assignmentId: next.assignmentId, interrupt: true });
    expect(await sql`select seq from job_events where job_id = ${j.jobId} and type = 'demo.interrupt'`).toHaveLength(1);
    await sql`update assignments set state = 'EXPIRED' where id = ${next.assignmentId}`;
    await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[2]!, providerId: provider });
    expect((await call('/v1/provider/workers/drill/claim')).json().data.interrupt).toBe(false);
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
