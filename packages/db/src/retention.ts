import type { Sql } from "./index.ts";

/** Job states in which the recording is still needed: money is moving or work is under way. */
const IN_USE = ["SIGNING", "FUNDING_PENDING", "FUNDED", "ACTIVE", "PAUSED", "REVIEW_REQUIRED"];

export interface MediaDeletion {
  status: "missing" | "in_use" | "deleted" | "already_deleted";
  jobs: string[];
  /** Storage keys the caller must remove. */
  keys: string[];
}

/**
 * Remove a recording and everything derived from it from the database, and return the storage keys the caller must
 * then remove. Used by the owner's delete controls and by the retention sweep, so both delete exactly the same things.
 * A plan that was never funded is discarded with it; a job that still needs the recording blocks deletion.
 * On-chain receipts are untouched: they hold amounts, addresses and hashes, never audio or text.
 */
export async function deleteMediaRecords(sql: Sql, mediaId: string, by: "owner" | "retention"): Promise<MediaDeletion> {
  return (await sql.begin(async (tx) => {
    const [m] = await tx<{ status: string }[]>`select status from media where id = ${mediaId} for update`;
    if (!m) return { status: "missing", jobs: [], keys: [] };
    const jobs = await tx<{ id: string; status: string }[]>`select id, status from jobs where media_id = ${mediaId} for update`;
    const ids = jobs.map((j) => j.id);
    if (jobs.some((j) => IN_USE.includes(j.status))) return { status: "in_use", jobs: ids, keys: [] };
    const objects = await tx<{ object_key: string }[]>`
      select r.object_key from results r join assignments a on a.id = r.assignment_id where a.job_id = any(${ids}::uuid[])
      union select 'results/' || id::text from assignments where job_id = any(${ids}::uuid[])
      union select object_key from artifacts where job_id = any(${ids}::uuid[])`;
    const keys = [`media/${mediaId}`, ...objects.map((o) => o.object_key), ...ids.map((id) => `jobs/${id}`)];
    if (m.status === "DELETED") return { status: "already_deleted", jobs: ids, keys };

    await tx`update media set status = 'DELETED', file_name = 'deleted-recording', waveform_key = null, updated_at = now() where id = ${mediaId}`;
    await tx`update jobs set status = 'CANCELLED', close_reason = 'discarded', version = version + 1
      where media_id = ${mediaId} and status in ('DRAFT', 'QUOTING', 'QUOTED')`;
    await tx`update jobs set title = 'Deleted recording' where media_id = ${mediaId}`;
    await tx`delete from revisions where job_id = any(${ids}::uuid[])`;
    await tx`delete from artifacts where job_id = any(${ids}::uuid[])`;
    const message =
      (by === "owner" ? "You deleted" : "The retention period ended, so Cuewright deleted") +
      " the recording, its section clips, every transcript and the subtitle files. On-chain receipts remain; they hold amounts, addresses and hashes only.";
    for (const id of ids) {
      await tx`insert into job_events (job_id, type, actor, message) values (${id}, 'job.data_deleted', ${by === "owner" ? "owner" : "system"}, ${message})`;
    }
    return { status: "deleted", jobs: ids, keys };
  })) as MediaDeletion;
}

/**
 * Recordings past their retention date that can be deleted now. Demo recordings (a public licensed sample) and the
 * recordings behind evidence runs are kept.
 */
export async function mediaPastRetention(sql: Sql, limit = 20): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select m.id from media m where m.retention_at < now() and m.status <> 'DELETED'
      and not exists (select 1 from jobs j where j.media_id = m.id and (j.demo_session_id is not null or j.status = any(${IN_USE})
        or exists (select 1 from evidence_runs e where e.job_id = j.id)))
    order by m.retention_at limit ${limit}`;
  return rows.map((r) => r.id);
}
