import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteMediaRecords, mediaPastRetention, type Sql } from "./index.ts";
import { seedAssignment, seedJob, seedResult, TEST_DATABASE_URL, testDb } from "./testing.ts";

describe.skipIf(!TEST_DATABASE_URL)("retention and deletion", () => {
  let sql: Sql;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ sql, drop } = await testDb()));
  afterAll(() => drop?.());

  const expire = (mediaId: string) => sql`update media set retention_at = now() - interval '1 hour' where id = ${mediaId}`;

  it("deletes a closed job's recording, transcripts and subtitles and returns every file to remove", async () => {
    const j = await seedJob(sql, { status: "COMPLETE" });
    const a = await seedAssignment(sql, { jobId: j.jobId, segmentId: j.segments[0]!, providerId: j.providers[0]!.id, state: "ACCEPTED" });
    await seedResult(sql, a.assignmentId, "ACCEPTED");
    await expire(j.mediaId);
    expect(await mediaPastRetention(sql)).toContain(j.mediaId);
    const d = await deleteMediaRecords(sql, j.mediaId, "retention");
    expect(d.status).toBe("deleted");
    expect(d.keys).toEqual(expect.arrayContaining([`media/${j.mediaId}`, `results/${a.assignmentId}.json`, `jobs/${j.jobId}`]));
    expect(await mediaPastRetention(sql)).not.toContain(j.mediaId);
    const [job] = await sql`select title, status from jobs where id = ${j.jobId}`;
    expect(job).toMatchObject({ title: "Deleted recording", status: "COMPLETE" });
    expect((await deleteMediaRecords(sql, j.mediaId, "owner")).status).toBe("already_deleted");
  });

  it.each(["FUNDING_PENDING", "ACTIVE", "PAUSED", "REVIEW_REQUIRED"])("never deletes a recording a %s job still needs", async (status) => {
    const j = await seedJob(sql, { status });
    await expire(j.mediaId);
    expect(await mediaPastRetention(sql)).not.toContain(j.mediaId);
    expect((await deleteMediaRecords(sql, j.mediaId, "owner")).status).toBe("in_use");
  });

  it("discards an unfunded plan along with its recording", async () => {
    const j = await seedJob(sql, { status: "QUOTED" });
    expect((await deleteMediaRecords(sql, j.mediaId, "owner")).status).toBe("deleted");
    const [job] = await sql`select status, close_reason from jobs where id = ${j.jobId}`;
    expect(job).toMatchObject({ status: "CANCELLED", close_reason: "discarded" });
  });

  it("keeps demo recordings", async () => {
    const j = await seedJob(sql, { status: "COMPLETE", isDemo: true });
    await expire(j.mediaId);
    expect(await mediaPastRetention(sql)).not.toContain(j.mediaId);
  });
});
