import type { Hex } from "viem";
import type { IntentRow } from "@cuewright/settlement";
import { Later, type Orch } from "./ctx.ts";
import { assignFromQuote } from "./dispatch.ts";
import { applyEffect, completeJob, expireJob } from "./effects.ts";
import { fundDemoSession, fundJob, returnDemoFunds } from "./funding.ts";
import { processMedia } from "./media.ts";
import { recordWorkerFeedback } from "./reputation.ts";
import { applyReview, relayRelease, settleResult } from "./settle.ts";

interface OutboxRow {
  id: string;
  kind: string;
  semantic_key: string;
  payload: Record<string, unknown>;
  attempts: number;
}

const MAX_ATTEMPTS = 12;

/** A preflight revert never reaches reconcile, so apply its effect right away. */
async function settleIntent(o: Orch, intent: IntentRow | null | undefined) {
  if (intent?.status === "REVERTED" && intent.chain_nonce === null) {
    await applyEffect(o, intent, null);
    await o.relayer.markEffectApplied(intent.id);
  }
}

/** Decoding an upload can take minutes, so it runs in its own lane and never holds up payments or assignments. */
export type Lane = "main" | "media";
const LOCK_SEC: Record<Lane, number> = { main: 120, media: 20 * 60 };

async function handle(o: Orch, row: OutboxRow): Promise<void> {
  const p = row.payload;
  switch (row.kind) {
    case "media.process":
      return processMedia(o, String(p.mediaId));
    case "job.fund":
      return settleIntent(o, await fundJob(o, { jobId: String(p.jobId), ownerSignature: p.ownerSignature as Hex, tokenSignature: p.tokenSignature as Hex }));
    case "quote.signed":
      return settleIntent(o, await assignFromQuote(o, String(p.quoteRequestId)));
    case "segment.settle":
      return settleIntent(o, await settleResult(o, String(p.resultId)));
    case "review.decided":
      return applyReview(o, String(p.resultId), p.decision === "APPROVE" ? "APPROVE" : "REJECT");
    case "job.complete":
      return completeJob(o, String(p.jobId));
    case "job.expire":
      return expireJob(o, String(p.jobId));
    case "job.feedback":
      return recordWorkerFeedback(o, String(p.jobId), o.cfg.APP_URL);
    case "job.tick":
      return;
    case "demo.fund":
      return settleIntent(o, await fundDemoSession(o, String(p.demoSessionId)));
    case "demo.return":
      return settleIntent(o, await returnDemoFunds(o, String(p.demoSessionId)));
    case "assignment.release":
      return void (await relayRelease(o, { assignmentId: String(p.assignmentId), signature: p.signature as Hex, validUntil: String(p.validUntil) }));
    default:
      throw new Error(`unknown outbox kind ${row.kind}`);
  }
}

/** Claim and run due outbox items one at a time per worker; SKIP LOCKED lets several orchestrators share the queue. */
export async function drainOutbox(o: Orch, max = 20, lane: Lane = "main"): Promise<number> {
  let n = 0;
  while (n < max) {
    const [row] = await o.sql<OutboxRow[]>`
      update outbox set locked_until = now() + make_interval(secs => ${LOCK_SEC[lane]}), attempts = attempts + 1
      where id = (select id from outbox where done_at is null and due_at <= now() and (kind = 'media.process') = ${lane === "media"} and (locked_until is null or locked_until < now())
                  order by due_at limit 1 for update skip locked)
      returning id, kind, semantic_key, payload, attempts`;
    if (!row) break;
    n++;
    try {
      await handle(o, row);
      await o.sql`update outbox set done_at = now(), locked_until = null, last_error = null where id = ${row.id}`;
    } catch (e) {
      if (e instanceof Later) {
        await o.sql`update outbox set due_at = now() + make_interval(secs => ${e.afterSec}), locked_until = null, attempts = attempts - 1 where id = ${row.id}`;
        continue;
      }
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      o.log("outbox error", { kind: row.kind, key: row.semantic_key, attempt: row.attempts, err: msg });
      if (row.attempts >= MAX_ATTEMPTS) {
        await o.sql`update outbox set done_at = now(), locked_until = null, last_error = ${`DEAD: ${msg}`} where id = ${row.id}`;
      } else {
        const backoff = Math.min(300, 2 ** row.attempts) + Math.random() * 2;
        await o.sql`update outbox set due_at = now() + make_interval(secs => ${backoff}), locked_until = null, last_error = ${msg} where id = ${row.id}`;
      }
    }
  }
  return n;
}
