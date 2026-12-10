import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { absoluteWords, buildCues, toSrt, toTxt, toVtt, validateCues, type Word } from "@cuewright/captions";
import { storagePath, type Orch } from "./ctx.ts";

/**
 * Assemble subtitles from accepted, settled results only. Partial assemblies (after expiry or cancellation)
 * are labelled partial and list the missing ranges; no text is invented for missing speech.
 */
export async function assemble(o: Orch, jobId: string, partial: boolean): Promise<{ cues: number; problems: number } | null> {
  const existing = await o.sql`select 1 from artifacts where job_id = ${jobId} and origin = 'original' and type = ${partial ? "PARTIAL_SRT" : "SRT"}`;
  if (existing.length) return null;
  const segs = await o.sql<{ idx: number; state: string; core_start_sample: bigint; core_end_sample: bigint; context_start_sample: bigint }[]>`
    select idx, state, core_start_sample, core_end_sample, context_start_sample from segments where job_id = ${jobId} order by idx`;
  const accepted = await o.sql<{ idx: number; object_key: string; result_sha256: string }[]>`
    select s.idx, r.object_key, r.result_sha256 from results r join assignments a on a.id = r.assignment_id join segments s on s.id = a.segment_id
    where a.job_id = ${jobId} and a.state = 'ACCEPTED' and s.state = 'SETTLED' order by s.idx`;
  const [media] = await o.sql<{ duration_ms: number; file_name: string }[]>`select m.duration_ms, m.file_name from jobs j join media m on m.id = j.media_id where j.id = ${jobId}`;
  const lastIdx = segs.length - 1;
  const inputs = [];
  for (const a of accepted) {
    const s = segs.find((x) => x.idx === a.idx)!;
    const raw = await readFile(storagePath(o.cfg, a.object_key));
    if (`0x${createHash("sha256").update(raw).digest("hex")}` !== a.result_sha256) throw new Error(`Result for section ${a.idx + 1} differs from the one that was paid for`);
    const body = JSON.parse(raw.toString("utf8")) as { words: Word[] };
    inputs.push({
      index: a.idx,
      coreStartMs: Math.round(Number(s.core_start_sample) / 16),
      coreEndMs: Math.round(Number(s.core_end_sample) / 16),
      contextStartMs: Math.round(Number(s.context_start_sample) / 16),
      words: body.words,
      isLast: a.idx === lastIdx,
    });
  }
  const cues = buildCues(absoluteWords(inputs));
  const problems = validateCues(cues, media!.duration_ms);
  const missing = segs
    .filter((s) => s.state !== "SETTLED")
    .map((s) => ({ index: s.idx, startMs: Math.round(Number(s.core_start_sample) / 16), endMs: Math.round(Number(s.core_end_sample) / 16) }));
  const digests = accepted.map((a) => a.result_sha256);
  const base = (media!.file_name.replace(/\.[^.]+$/, "") || "subtitles").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80);
  const files: { type: string; name: string; body: string }[] = partial
    ? [
        { type: "PARTIAL_SRT", name: `${base}.partial.srt`, body: toSrt(cues) },
        { type: "PARTIAL_VTT", name: `${base}.partial.vtt`, body: toVtt(cues) },
        { type: "JSON", name: `${base}.partial.manifest.json`, body: JSON.stringify({ partial: true, missing, cues: cues.length, sourceResults: digests }, null, 2) },
      ]
    : [
        { type: "SRT", name: `${base}.srt`, body: toSrt(cues) },
        { type: "VTT", name: `${base}.vtt`, body: toVtt(cues) },
        { type: "TXT", name: `${base}.txt`, body: toTxt(cues) },
        { type: "JSON", name: `${base}.cues.json`, body: JSON.stringify({ cues, problems, sourceResults: digests }, null, 2) },
      ];
  for (const f of files) {
    const key = `jobs/${jobId}/v1/${f.name}`;
    const p = storagePath(o.cfg, key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, f.body, "utf8");
    const sha = createHash("sha256").update(f.body, "utf8").digest("hex");
    await o.sql`insert into artifacts (job_id, type, version, origin, object_key, sha256, source_result_digests)
      values (${jobId}, ${f.type}, 1, 'original', ${key}, ${sha}, ${digests}) on conflict (job_id, type, version) do nothing`;
  }
  return { cues: cues.length, problems: problems.length };
}
