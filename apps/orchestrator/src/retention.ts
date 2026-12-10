import { rm } from "node:fs/promises";
import { deleteMediaRecords, mediaPastRetention } from "@cuewright/db";
import { storagePath, type Orch } from "./ctx.ts";

/** Delete recordings, and everything derived from them, once their retention date has passed. */
export async function sweepRetention(o: Orch): Promise<number> {
  let n = 0;
  for (const id of await mediaPastRetention(o.sql)) {
    const d = await deleteMediaRecords(o.sql, id, "retention");
    if (d.status !== "deleted") continue;
    for (const k of d.keys) await rm(storagePath(o.cfg, k), { recursive: true, force: true });
    n++;
  }
  if (n) o.log("retention: deleted recordings", { count: n });
  return n;
}
