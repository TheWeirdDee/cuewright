import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

export type Sql = postgres.Sql<Record<string, unknown>>;
export type TxSql = postgres.TransactionSql<Record<string, unknown>>;

export function connect(url: string, opts: { max?: number; app?: string; searchPath?: string } = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 10,
    idle_timeout: 30,
    connection: { application_name: opts.app ?? "cuewright", ...(opts.searchPath ? { search_path: opts.searchPath } : {}) },
    types: {
      // numeric(78,0) money stays exact: return as string, callers parse into bigint.
      numeric: { to: 1700, from: [1700], serialize: (v: unknown) => String(v), parse: (v: string) => v },
      bigint: { to: 20, from: [20], serialize: (v: unknown) => String(v), parse: (v: string) => BigInt(v) },
    },
    onnotice: () => undefined,
  }) as unknown as Sql;
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Applies checked-in SQL migrations in order, each in its own transaction, recording them once. */
export async function migrate(sql: Sql, log: (m: string) => void = console.log): Promise<string[]> {
  await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const text = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx`insert into schema_migrations (name) values (${f})`;
    });
    applied.push(f);
    log(`migrated ${f}`);
  }
  return applied;
}

export async function withAdvisoryLock<T>(sql: Sql, key: string, fn: (tx: TxSql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${key}))`;
    return fn(tx);
  }) as Promise<T>;
}

export { workerOutcome } from "./outcomes.ts";
export { deleteMediaRecords, mediaPastRetention, type MediaDeletion } from "./retention.ts";
