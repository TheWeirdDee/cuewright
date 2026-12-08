// Segment each sourced sample once with the media worker, so a demo import is instant and identical to an upload.
// Env: SAMPLES_DIR, WORKERS_DIR, PYTHON_BIN (default python). Writes SAMPLES_DIR/prepared/<id>/ and SAMPLES_DIR/index.json.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.SAMPLES_DIR!;
const workers = process.env.WORKERS_DIR!;
if (!dir || !workers) throw new Error("SAMPLES_DIR and WORKERS_DIR are required");
const ids = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "index.json").map((f) => f.replace(/\.json$/, ""));
const ready: string[] = [];
for (const id of ids) {
  const meta = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) as { fileName: string; sha256: string };
  const audio = join(dir, meta.fileName);
  const sha = createHash("sha256").update(readFileSync(audio)).digest("hex");
  if (sha !== meta.sha256) throw new Error(`${id}: audio digest does not match its metadata`);
  const out = join(dir, "prepared", id);
  mkdirSync(out, { recursive: true });
  const r = spawnSync(process.env.PYTHON_BIN ?? "python", ["-m", "cuewright_workers.media", audio, out], {
    cwd: workers,
    env: { ...process.env, PYTHONPATH: workers },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const manifest = JSON.parse(r.stdout.trim().split("\n").pop() ?? "{}");
  if (r.status !== 0 || !manifest.segments) throw new Error(`${id}: media worker failed: ${manifest.error?.message ?? r.stderr.slice(-400)}`);
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest));
  console.log(`${id}: ${manifest.segments.length} segments, ${manifest.durationMs} ms`);
  ready.push(id);
}
writeFileSync(join(dir, "index.json"), JSON.stringify({ samples: ready }, null, 2));
