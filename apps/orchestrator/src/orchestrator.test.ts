import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ExecutionRevertedError, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Sql } from "@cuewright/db";
import { hex, seedAssignment, seedJob, TEST_DATABASE_URL, testDb } from "@cuewright/db/testing";
import { ChainWriter, type IntentRow } from "@cuewright/settlement";
import type { Config } from "./config.ts";
import type { Orch } from "./ctx.ts";
import { applyEffect, completeJob } from "./effects.ts";
import { fundJob, sweepDemoSessions } from "./funding.ts";
import { finalizeJob } from "./lifecycle.ts";
import { drainOutbox } from "./outbox.ts";
import { followOwnerActions } from "./owner.ts";
import { applyReview } from "./settle.ts";

describe.skipIf(!TEST_DATABASE_URL)("orchestrator", () => {
  let sql: Sql;
  let drop: () => Promise<void>;
  let dir: string;
  let o: Orch;
  /** What JobSettlement.getJob answers. 1 = open, 3 = closed. */
  let chainState: number;
  let reverts: boolean;

  beforeAll(async () => {
    ({ sql, drop } = await testDb());
    dir = await mkdtemp(join(tmpdir(), "cw-test-"));
  });
  afterAll(async () => {
    await drop?.();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    chainState = 1;
    reverts = false;
    await sql`delete from outbox`;
    const chain = {
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "getJob" ? { state: chainState, paid: 20_000n, refunded: 80_000n, funded: 100_000n, reserved: 0n, settledCount: 1, segmentCount: 2, epoch: 1n } : 0n,
      estimateGas: async () => {
        if (reverts) throw new ExecutionRevertedError({ message: "execution reverted" });
        return 1n;
      },
      getTransactionCount: async () => 0,
      getGasPrice: async () => 1n,
      request: async () => undefined,
    } as unknown as PublicClient;
    const writer = () => new ChainWriter(sql, chain, privateKeyToAccount(generatePrivateKey()), 44005, { confirmations: 2, errorAbi: [] });
    o = { cfg: { STORAGE_DIR: dir } as Config, sql, chain, relayer: writer(), agent: writer(), pool: null, settlement: hex(20) as `0x${string}`, log: () => undefined };
  });

  const intent = (key: string, status: "CONFIRMED" | "REVERTED") => ({ id: "00000000-0000-0000-0000-000000000000", semantic_key: key, status, revert_reason: "Nope", tx_hash: hex(32) }) as unknown as IntentRow;
  const jobRow = async (id: string) => (await sql<{ id: string; status: string; chain_job_id: string; close_reason: string | null }[]>`select id, status, chain_job_id, close_reason from jobs where id = ${id}`)[0]!;
  const events = async (id: string) => (await sql<{ type: string }[]>`select type from job_events where job_id = ${id}`).map((e) => e.type);
  const closedOnChain = (cj: string, reason: string) =>
    sql`insert into chain_jobs (chain_job_id, owner, state, epoch, close_reason, close_tx, updated_block) values (${cj}, ${hex(20)}, 'CLOSED', 1, ${reason}, ${hex(32)}, 1)`;

  it("frees a worker's capacity when the owner cancels mid-section", async () => {
    const j = await seedJob(sql);
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "CLAIMED" });
    chainState = 3;
    await closedOnChain(j.chainJobId, "1");
    expect(await followOwnerActions(o, await jobRow(j.jobId))).toBe(true);
    expect(await jobRow(j.jobId)).toMatchObject({ status: "CANCELLED" });
    const [row] = await sql`select state from assignments where id = ${a.assignmentId}`;
    expect(row!.state).toBe("EXPIRED");
    expect(await events(j.jobId)).toContain("job.cancelled");
  });

  it("finishes a job anyone else expired on chain", async () => {
    const j = await seedJob(sql);
    chainState = 3;
    await closedOnChain(j.chainJobId, "2");
    await followOwnerActions(o, await jobRow(j.jobId));
    expect((await jobRow(j.jobId)).status).toBe("EXPIRED");
  });

  it("waits for every payment to be recorded before calling a job complete", async () => {
    const j = await seedJob(sql);
    chainState = 3;
    await closedOnChain(j.chainJobId, "0");
    expect(await followOwnerActions(o, await jobRow(j.jobId))).toBe(false);
    expect((await jobRow(j.jobId)).status).toBe("ACTIVE");
  });

  it("never finalises a job that is still open on chain, and finalises only once", async () => {
    const j = await seedJob(sql);
    expect(await finalizeJob(o, j.jobId, "EXPIRED", null)).toBe(false);
    chainState = 3;
    expect(await Promise.all([finalizeJob(o, j.jobId, "EXPIRED", null), finalizeJob(o, j.jobId, "EXPIRED", null)])).toEqual(expect.arrayContaining([true, false]));
    expect((await events(j.jobId)).filter((t) => t === "job.expired")).toHaveLength(1);
  });

  it("retries a close that was refused instead of leaving the job stuck", async () => {
    const j = await seedJob(sql);
    reverts = true;
    await expect(completeJob(o, j.jobId)).rejects.toThrow(/close reverted/);
    expect(await o.relayer.get(`close:${j.chainJobId}`)).toBeUndefined();
    reverts = false;
    await completeJob(o, j.jobId);
    expect((await o.relayer.get(`close:${j.chainJobId}`))!.status).toBe("BROADCAST");
  });

  it("lets the owner fund again after a funding transaction was refused", async () => {
    const a20 = "0x00000000000000000000000000000000000000aa";
    const mandate = { jobId: hex(32), owner: a20, agent: a20, verifier: a20, manifestRoot: hex(32), providerRoot: hex(32), policyHash: hex(32), cap: "100000", maxSegment: "30000", segmentCount: 2, maxAttempts: 4, jobDeadline: "1", sessionExpiry: "1", fundingNonce: hex(32), mandateExpiry: "1" };
    const j = await seedJob(sql, { status: "FUNDING_PENDING", mandate });
    const account = privateKeyToAccount(generatePrivateKey());
    const tokenSignature = await account.signMessage({ message: "x" });
    const key = `fund:${j.chainJobId}`;
    reverts = true;
    const refused = await fundJob(o, { jobId: j.jobId, ownerSignature: "0x12", tokenSignature });
    await applyEffect(o, refused!, null);
    expect((await jobRow(j.jobId)).status).toBe("QUOTED");
    expect(await o.relayer.get(key)).toBeUndefined();
    await sql`update jobs set status = 'FUNDING_PENDING' where id = ${j.jobId}`;
    reverts = false;
    expect((await fundJob(o, { jobId: j.jobId, ownerSignature: "0x12", tokenSignature }))!.status).toBe("BROADCAST");
  });

  it("leaves no trace of an assignment Aevum refused", async () => {
    const j = await seedJob(sql);
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "CHAIN_PENDING" });
    await sql`update segments set state = 'ASSIGN_PENDING' where id = ${j.segments[0]!}`;
    await applyEffect(o, intent(`assign:${j.chainJobId}:0:1`, "REVERTED"), null);
    expect(await sql`select 1 from assignments where id = ${a.assignmentId}`).toHaveLength(0);
    const [s] = await sql`select state from segments where id = ${j.segments[0]!}`;
    expect(s!.state).toBe("RETRY_WAIT");
    const [q] = await sql`select state from quote_requests where id = ${a.quoteId}`;
    expect(q!.state).toBe("DECLINED");
  });

  it("applying a payment twice pays and reports it once", async () => {
    const j = await seedJob(sql);
    await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "DELIVERED" });
    const paid = intent(`settle:${j.chainJobId}:0:1`, "CONFIRMED");
    await applyEffect(o, paid, null);
    await applyEffect(o, paid, null);
    expect((await events(j.jobId)).filter((t) => t === "segment.settled")).toHaveLength(1);
  });

  it("a handed-back section is free to be redone, and a refused hand-back waits for its deadline", async () => {
    const j = await seedJob(sql);
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "RELEASE_PENDING" });
    const key = `release:${j.chainJobId}:0:1`;
    const state = async () => (await sql<{ state: string }[]>`select state from assignments where id = ${a.assignmentId}`)[0]!.state;
    await applyEffect(o, intent(key, "REVERTED"), null);
    expect(await state()).toBe("REJECTED");
    await sql`update assignments set state = 'RELEASE_PENDING' where id = ${a.assignmentId}`;
    await sql`update segments set state = 'REJECTED' where id = ${j.segments[0]!}`;
    await applyEffect(o, intent(key, "CONFIRMED"), null);
    await applyEffect(o, intent(key, "CONFIRMED"), null);
    expect(await state()).toBe("RELEASED");
    expect((await sql<{ state: string }[]>`select state from segments where id = ${j.segments[0]!}`)[0]!.state).toBe("RETRY_WAIT");
    expect((await events(j.jobId)).filter((t) => t === "assignment.released")).toHaveLength(1);
  });

  it("a slow upload never holds up the main queue", async () => {
    await sql`insert into outbox (kind, semantic_key, payload, due_at) values ('media.process', 'm1', '{}', now() - interval '1 hour'), ('job.tick', 'j1', '{}', now())`;
    expect(await drainOutbox(o, 10)).toBe(1);
    const rows = await sql<{ semantic_key: string }[]>`select semantic_key from outbox where done_at is null`;
    expect(rows.map((r) => r.semantic_key)).toEqual(["m1"]);
  });

  it("returns test funds from expired demo sessions, but not while their job is open", async () => {
    const open = await seedJob(sql, { isDemo: true });
    const done = await seedJob(sql, { isDemo: true, status: "COMPLETE" });
    await sql`update demo_sessions set expires_at = now() - interval '1 minute'`;
    await sweepDemoSessions(o);
    const keys = (await sql<{ semantic_key: string }[]>`select semantic_key from outbox where kind = 'demo.return'`).map((r) => r.semantic_key);
    expect(keys).toEqual([`demo.return:${done.demoSessionId}`]);
    expect(keys).not.toContain(`demo.return:${open.demoSessionId}`);
  });

  it("ignores a review of a result that has moved on", async () => {
    await expect(applyReview(o, "00000000-0000-0000-0000-000000000000", "REJECT")).resolves.toBeUndefined();
  });
});
