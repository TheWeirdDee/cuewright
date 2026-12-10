import { createDecipheriv } from "node:crypto";
import { join, normalize, sep } from "node:path";
import type { Sql } from "@cuewright/db";
import type { ChainWriter } from "@cuewright/settlement";
import { formatTimeRange } from "@cuewright/shared";
import type { Address, PublicClient } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import type { Config } from "./config.ts";

export interface Orch {
  cfg: Config;
  sql: Sql;
  chain: PublicClient;
  /** Relays permissionless calls: funding, expiry, close, demo transfers. */
  relayer: ChainWriter;
  /** The job's delegated agent: assign and settle. */
  agent: ChainWriter;
  /** Demo pool signer (signs token authorisations only; never sends transactions). */
  pool: PrivateKeyAccount | null;
  settlement: Address;
  log: (msg: string, data?: Record<string, unknown>) => void;
}

/** Re-queue an outbox item later without counting it as a failure. */
export class Later extends Error {
  constructor(readonly afterSec: number, reason = "not ready") {
    super(reason);
  }
}

export function storagePath(cfg: Config, key: string): string {
  if (!/^[a-z0-9][a-z0-9/_.-]*$/i.test(key) || key.includes("..")) throw new Error("Invalid object key");
  const p = normalize(join(cfg.STORAGE_DIR, key));
  if (!p.startsWith(normalize(cfg.STORAGE_DIR) + sep)) throw new Error("Invalid object key");
  return p;
}

/** Same format as apps/api/src/crypto.ts: "v1:<iv hex>:<tag hex>:<ciphertext hex>", AES-256-GCM. */
export function decrypt(keyHex: string, payload: string): string {
  const [v, iv, tag, ct] = payload.split(":");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Bad ciphertext");
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(iv, "hex"));
  d.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([d.update(Buffer.from(ct, "hex")), d.final()]).toString("utf8");
}

export const rangeOf = (s: { core_start_sample: bigint | string; core_end_sample: bigint | string }) =>
  formatTimeRange(Number(s.core_start_sample) / 16, Number(s.core_end_sample) / 16);

export async function emit(
  o: Orch,
  jobId: string,
  type: string,
  message: string,
  extra: { segmentIdx?: number; nonce?: bigint | string; txHash?: string | null; data?: Record<string, unknown>; actor?: string } = {},
) {
  await o.sql`insert into job_events (job_id, type, segment_idx, attempt_nonce, actor, message, data, tx_hash)
    values (${jobId}, ${type}, ${extra.segmentIdx ?? null}, ${extra.nonce !== undefined ? extra.nonce.toString() : null}, ${extra.actor ?? "agent"},
      ${message}, ${o.sql.json((extra.data ?? {}) as never)}, ${extra.txHash ?? null})`;
}

export async function enqueue(o: Orch, kind: string, key: string, payload: Record<string, unknown>, delaySec = 0) {
  await o.sql`insert into outbox (kind, semantic_key, payload, due_at) values (${kind}, ${key}, ${o.sql.json(payload as never)}, now() + make_interval(secs => ${delaySec}))
    on conflict (semantic_key) do nothing`;
}

/**
 * Like enqueue, but brings back an item that already finished (or gave up) more than a minute ago. For work that must
 * eventually happen while its condition holds, such as closing a job whose sections are all paid.
 */
export async function requeue(o: Orch, kind: string, key: string, payload: Record<string, unknown>) {
  await o.sql`insert into outbox (kind, semantic_key, payload) values (${kind}, ${key}, ${o.sql.json(payload as never)})
    on conflict (semantic_key) do update set done_at = null, due_at = now(), attempts = 0, locked_until = null, last_error = null
    where outbox.done_at is not null and outbox.done_at < now() - interval '60 seconds'`;
}
