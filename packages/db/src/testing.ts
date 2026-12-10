import { randomBytes } from "node:crypto";
import { connect, migrate, type Sql } from "./index.ts";

/**
 * Test-only helpers. Database tests run when TEST_DATABASE_URL points at a Postgres the tests may write to, and are
 * skipped otherwise. Each test file gets its own freshly migrated schema, dropped afterwards.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "";

export async function testDb(): Promise<{ sql: Sql; drop: () => Promise<void> }> {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const admin = connect(TEST_DATABASE_URL, { max: 1 });
  // Shared by every schema; created once in public so parallel test files don't race for it.
  await admin.unsafe("select pg_advisory_lock(44005)");
  await admin.unsafe("create extension if not exists pgcrypto schema public");
  await admin.unsafe("select pg_advisory_unlock(44005)");
  await admin.unsafe(`create schema ${schema}`);
  const sql = connect(TEST_DATABASE_URL, { max: 4, searchPath: `${schema},public` });
  await migrate(sql, () => undefined);
  return {
    sql,
    drop: async () => {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`drop schema ${schema} cascade`);
      await admin.end({ timeout: 5 });
    },
  };
}

export const hex = (bytes: number) => `0x${randomBytes(bytes).toString("hex")}`;

export interface SeedOptions {
  status?: string;
  segments?: number;
  isDemo?: boolean;
  providers?: number;
  deadlineInSec?: number;
  mandate?: Record<string, unknown>;
  policy?: Record<string, unknown>;
  wallet?: string;
}

/** A user, workspace, recording, two online workers and one job with its sections. */
export async function seedJob(sql: Sql, opts: SeedOptions = {}) {
  const wallet = (opts.wallet ?? hex(20)).toLowerCase();
  const [user] = await sql<{ id: string }[]>`insert into users (wallet_address, chain_id, kind) values (${wallet}, 44005, ${opts.isDemo ? "demo" : "wallet"})
    on conflict (chain_id, wallet_address) do update set status = 'active' returning id`;
  const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('Test') returning id`;
  await sql`insert into memberships (workspace_id, user_id, role) values (${ws!.id}, ${user!.id}, 'OWNER')`;
  const [media] = await sql<{ id: string }[]>`
    insert into media (workspace_id, owner_user_id, file_name, object_key, sha256, size_bytes, duration_ms, rights_ack_at, status, retention_at)
    values (${ws!.id}, ${user!.id}, 'talk.wav', 'media/x/original', 'x', 1000, 40000, now(), 'READY', now() + interval '7 days') returning id`;
  const providers: { id: string; slug: string }[] = [];
  for (let i = 0; i < (opts.providers ?? 2); i++) {
    const slug = `w${hex(4).slice(2)}`;
    const [p] = await sql<{ id: string }[]>`
      insert into providers (slug, display_name, operator_note, owner_wallet, payout_wallet, quote_signer, result_signer, terms_hash, terms_text, capability_json,
        price_atomic_per_min, min_atomic, languages, model_id, model_revision, last_heartbeat_at)
      values (${slug}, ${`Worker ${i + 1}`}, 'test', ${hex(20)}, ${hex(20)}, ${hex(20)}, ${hex(20)}, ${hex(32)}, 'terms', '{}', '60000', '1000', '{en}', 'base', 'r1', now()) returning id`;
    providers.push({ id: p!.id, slug });
  }
  const [session] = opts.isDemo
    ? await sql<{ id: string }[]>`insert into demo_sessions (user_id, workspace_id, wallet_address, wallet_key_enc, cap_atomic, client_fingerprint, status, expires_at)
        values (${user!.id}, ${ws!.id}, ${wallet}, 'x', '100000', 'f', 'RUNNING', now() + interval '30 minutes') returning id`
    : [undefined];
  const chainJobId = hex(32);
  const deadline = new Date(Date.now() + (opts.deadlineInSec ?? 3600) * 1000);
  const [job] = await sql<{ id: string }[]>`
    insert into jobs (workspace_id, owner_user_id, media_id, demo_session_id, title, chain_id, settlement_address, chain_job_id, owner_wallet, agent_wallet, verifier_wallet,
      cap_atomic, max_segment_atomic, deadline_at, session_expiry_at, policy_hash, policy_json, provider_ids, provider_leaves, funding_nonce, mandate_json, status)
    values (${ws!.id}, ${user!.id}, ${media!.id}, ${session?.id ?? null}, 'talk.wav', 44005, ${hex(20)}, ${chainJobId}, ${wallet}, ${hex(20)}, ${hex(20)},
      '100000', '30000', ${deadline}, ${new Date(deadline.getTime() - 300_000)}, ${hex(32)}, ${sql.json((opts.policy ?? { version: "cuewright.policy.v2" }) as never)},
      ${providers.map((p) => p.id)}, '[]', ${hex(32)}, ${sql.json((opts.mandate ?? {}) as never)}, ${opts.status ?? "ACTIVE"}) returning id`;
  const segments: string[] = [];
  for (let i = 0; i < (opts.segments ?? 2); i++) {
    const [s] = await sql<{ id: string }[]>`
      insert into segments (job_id, idx, core_start_sample, core_end_sample, context_start_sample, context_end_sample, duration_ms, clip_key, clip_sha256, salt,
        audio_commitment, segment_id, max_atomic)
      values (${job!.id}, ${i}, ${i * 320000}, ${(i + 1) * 320000}, ${i * 320000}, ${(i + 1) * 320000}, 20000, 'media/x/clip.wav', ${hex(32)}, ${hex(32)}, ${hex(32)}, ${hex(32)}, '30000')
      returning id`;
    segments.push(s!.id);
  }
  return { userId: user!.id, workspaceId: ws!.id, mediaId: media!.id, jobId: job!.id, chainJobId, providers, segments, wallet, demoSessionId: session?.id ?? null };
}

/** An assignment (and the quote behind it) for one section. */
export async function seedAssignment(sql: Sql, j: { jobId: string; segmentId: string; providerId: string; nonce?: number; state?: string; deadlineInSec?: number }) {
  const nonce = j.nonce ?? 1;
  const now = Math.floor(Date.now() / 1000);
  const [q] = await sql<{ id: string }[]>`
    insert into quote_requests (job_id, segment_id, provider_id, attempt_nonce, amount_atomic, assignment_deadline, quote_expiry, typed_message, state)
    values (${j.jobId}, ${j.segmentId}, ${j.providerId}, ${nonce}, '20000', ${now + 120}, ${now + 60}, '{}', 'SIGNED') returning id`;
  const [a] = await sql<{ id: string }[]>`
    insert into assignments (job_id, segment_id, attempt_nonce, provider_id, quote_request_id, quote_digest, amount_atomic, payout_wallet_snapshot, result_signer_snapshot,
      chain_deadline, state, lease_id)
    values (${j.jobId}, ${j.segmentId}, ${nonce}, ${j.providerId}, ${q!.id}, ${hex(32)}, '20000', ${hex(20)}, ${hex(20)}, ${now + (j.deadlineInSec ?? 120)}, ${j.state ?? "ACTIVE"}, gen_random_uuid())
    returning id`;
  return { assignmentId: a!.id, quoteId: q!.id, nonce };
}

export async function seedResult(sql: Sql, assignmentId: string, state = "RECEIVED") {
  const [r] = await sql<{ id: string }[]>`
    insert into results (assignment_id, result_sha256, result_salt, result_commitment, signature, result_valid_until, object_key, model_id, model_revision, language, worker_timings, state)
    values (${assignmentId}, ${hex(32)}, ${hex(32)}, ${hex(32)}, '0x', 9999999999, ${`results/${assignmentId}.json`}, 'base', 'r1', 'en', '{}', ${state}) returning id`;
  return r!.id;
}
