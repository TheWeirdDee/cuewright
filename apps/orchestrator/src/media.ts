import { spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Orch } from "./ctx.ts";
import { storagePath } from "./ctx.ts";

const MESSAGES: Record<string, string> = {
  NO_AUDIO: "We couldn't read an audio track from this file. Choose a supported recording.",
  UNREADABLE: "We couldn't read an audio track from this file. Choose a supported recording.",
  NO_SPEECH: "No speech was detected. Listen to the recording and choose another file or confirm a silent segment review.",
  TOO_LONG: "This recording is longer than 2 hours. Choose a shorter recording.",
  TOO_SHORT: "This recording is too short to subtitle.",
  TOO_MANY_SEGMENTS: "This recording would need too many segments. Choose a shorter recording.",
};

/** Run the media worker (PyAV decode, VAD, cut planning) as a subprocess with fixed arguments. */
export async function processMedia(o: Orch, mediaId: string): Promise<void> {
  const [m] = await o.sql<{ id: string; object_key: string; status: string }[]>`select id, object_key, status from media where id = ${mediaId}`;
  if (!m || m.status !== "VERIFYING") return;
  const input = storagePath(o.cfg, m.object_key);
  const outDir = dirname(input);
  const { code, stdout, stderr } = await run(o.cfg.PYTHON_BIN, ["-m", "cuewright_workers.media", input, outDir], o.cfg.WORKERS_DIR, 15 * 60_000);
  let out: { error?: { code: string; message: string }; durationMs?: number; info?: Record<string, unknown>; segments?: unknown[] } = {};
  try {
    out = JSON.parse(stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    out = {};
  }
  if (code !== 0 || !out.segments) {
    const reason = out.error ? (MESSAGES[out.error.code] ?? out.error.message) : "We couldn't read an audio track from this file. Choose a supported recording.";
    o.log("media rejected", { mediaId, code, err: out.error?.code ?? stderr.slice(-300) });
    await o.sql`update media set status = 'REJECTED', reject_reason = ${reason}, updated_at = now() where id = ${mediaId} and status = 'VERIFYING'`;
    // A rejected upload can't be used for anything, so its bytes aren't kept.
    await rm(outDir, { recursive: true, force: true });
    return;
  }
  await writeFile(`${outDir}/manifest.json`, JSON.stringify(out));
  const info = (out.info ?? {}) as { codec?: string; track?: number };
  const kept = await o.sql`update media set status = 'READY', duration_ms = ${out.durationMs!}, codec = ${info.codec ?? null}, sample_rate = 16000,
      audio_track = ${info.track ?? 0}, waveform_key = ${`media/${mediaId}/waveform.json`}, updated_at = now()
    where id = ${mediaId} and status = 'VERIFYING' returning id`;
  // Deleted by its owner while it was being read: don't leave the decoded copy behind.
  if (!kept.length) await rm(outDir, { recursive: true, force: true });
}

export function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, PYTHONPATH: cwd, PYTHONUNBUFFERED: "1" }, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString("utf8")).slice(-4000)));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e) });
    });
  });
}
