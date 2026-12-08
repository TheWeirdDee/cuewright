import type { Sql } from "@cuewright/db";
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  keccak256,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

export type IntentStatus = "INTENT" | "SIGNED" | "BROADCAST" | "UNKNOWN" | "INCLUDED" | "CONFIRMED" | "REVERTED" | "REPLACED" | "ORPHANED";

export interface IntentRow {
  id: string;
  semantic_key: string;
  kind: string;
  job_id: string | null;
  signer: string;
  to_address: string;
  calldata: string;
  chain_nonce: bigint | null;
  signed_raw: string | null;
  tx_hash: string | null;
  status: IntentStatus;
  block_number: bigint | null;
  revert_reason: string | null;
  attempts: number;
}

export interface SubmitInput {
  semanticKey: string;
  kind: string;
  jobId?: string | null;
  to: Address;
  data: Hex;
  gas?: bigint;
}

/**
 * Durable, idempotent transaction submission. One logical effect = one semantic key = one row.
 * The signed raw transaction and its hash are persisted BEFORE broadcast, so a crash or RPC timeout
 * after broadcast is resolved by looking up that exact hash or rebroadcasting the identical bytes,
 * never by signing a second transaction with a new nonce.
 */
export class ChainWriter {
  constructor(
    private readonly sql: Sql,
    private readonly client: PublicClient,
    private readonly account: PrivateKeyAccount,
    private readonly chainId: number,
    private readonly opts: { confirmations: number; errorAbi: Abi; gasPrice?: bigint },
  ) {}

  get address(): Address {
    return this.account.address;
  }

  /** Returns the existing intent for the semantic key, or creates, signs and broadcasts a new one. */
  async submit(input: SubmitInput): Promise<IntentRow> {
    const existing = await this.get(input.semanticKey);
    if (existing) return existing;

    // Preflight: a call that would revert is recorded as REVERTED without spending gas.
    const signer = this.account.address.toLowerCase();
    let gas = input.gas;
    try {
      const est = await this.client.estimateGas({ account: this.account.address, to: input.to, data: input.data });
      gas = gas ?? (est * 13n) / 10n + 10_000n;
    } catch (e) {
      const reason = this.decodeRevert(e);
      const [row] = await this.sql<IntentRow[]>`
        insert into tx_intents (semantic_key, kind, job_id, signer, to_address, calldata, payload_hash, status, revert_reason, attempts)
        values (${input.semanticKey}, ${input.kind}, ${input.jobId ?? null}, ${signer}, ${input.to.toLowerCase()}, ${input.data},
                ${keccak256(input.data)}, 'REVERTED', ${`preflight: ${reason}`}, 1)
        on conflict (semantic_key) do nothing returning *`;
      return row ?? (await this.get(input.semanticKey))!;
    }

    // Serialise nonces per signer across processes with an advisory lock held for the signing step.
    const intent = await this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${"nonce:" + signer}))`;
      const again = await tx<IntentRow[]>`select * from tx_intents where semantic_key = ${input.semanticKey}`;
      if (again[0]) return again[0];
      const pending = BigInt(await this.client.getTransactionCount({ address: this.account.address, blockTag: "pending" }));
      const max = (await tx<{ max: bigint | null }[]>`select max(chain_nonce) as max from tx_intents where signer = ${signer} and chain_nonce is not null`)[0]?.max ?? null;
      const nonce = max !== null && max + 1n > pending ? max + 1n : pending;
      const gasPrice = this.opts.gasPrice ?? (await this.client.getGasPrice());
      const raw = await this.account.signTransaction({
        chainId: this.chainId,
        type: "legacy",
        to: input.to,
        data: input.data,
        nonce: Number(nonce),
        gas: gas!,
        gasPrice,
        value: 0n,
      });
      const hash = keccak256(raw);
      const [row] = await tx<IntentRow[]>`
        insert into tx_intents (semantic_key, kind, job_id, signer, to_address, calldata, payload_hash, chain_nonce, signed_raw, tx_hash, status)
        values (${input.semanticKey}, ${input.kind}, ${input.jobId ?? null}, ${signer}, ${input.to.toLowerCase()}, ${input.data},
                ${keccak256(input.data)}, ${nonce.toString()}, ${raw}, ${hash}, 'SIGNED')
        returning *`;
      return row!;
    });
    if (intent.status === "SIGNED") await this.broadcast(intent);
    return (await this.get(input.semanticKey))!;
  }

  /**
   * Forget a preflight-only revert so the same semantic action can be tried again later (for example an
   * expiry attempted a few seconds before the chain clock passed the deadline). Only rows that were never
   * signed are removed, so no broadcast transaction can be lost or duplicated.
   */
  async forgetPreflightRevert(semanticKey: string): Promise<boolean> {
    const rows = await this.sql`delete from tx_intents where semantic_key = ${semanticKey} and status = 'REVERTED' and chain_nonce is null and signed_raw is null returning id`;
    return rows.length > 0;
  }

  async get(semanticKey: string): Promise<IntentRow | undefined> {
    const rows = await this.sql<IntentRow[]>`select * from tx_intents where semantic_key = ${semanticKey}`;
    return rows[0];
  }

  private async broadcast(intent: IntentRow): Promise<void> {
    try {
      await this.client.request({ method: "eth_sendRawTransaction", params: [intent.signed_raw as Hex] });
      await this.sql`update tx_intents set status = 'BROADCAST', attempts = attempts + 1, updated_at = now() where id = ${intent.id} and status in ('SIGNED', 'UNKNOWN')`;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // "already known": these exact bytes are in the pool, which is a successful broadcast.
      // "nonce too low" and other errors: the outcome is unknown; resolve by hash during reconcile, never re-sign.
      const known = /already known|already imported|known transaction/i.test(msg);
      await this.sql`update tx_intents set status = ${known ? "BROADCAST" : "UNKNOWN"}, attempts = attempts + 1,
          last_error = ${known ? null : msg.slice(0, 500)}, updated_at = now()
        where id = ${intent.id} and status in ('SIGNED', 'BROADCAST', 'UNKNOWN')`;
    }
  }

  /** Advance every non-final intent of this signer: confirm, detect reverts, rebroadcast identical raw bytes. */
  async reconcile(onFinal?: (row: IntentRow, receipt: TransactionReceipt | null) => Promise<void>): Promise<void> {
    const signer = this.account.address.toLowerCase();
    const rows = await this.sql<IntentRow[]>`
      select * from tx_intents where signer = ${signer} and status in ('SIGNED', 'BROADCAST', 'UNKNOWN', 'INCLUDED') order by chain_nonce`;
    if (!rows.length) return;
    const head = await this.client.getBlockNumber();
    for (const row of rows) {
      const receipt = await this.client.getTransactionReceipt({ hash: row.tx_hash as Hex }).catch(() => null);
      if (!receipt) {
        const ageMs = Date.now() - new Date((row as IntentRow & { updated_at?: Date }).updated_at ?? 0).getTime();
        if (row.status === "SIGNED" || row.status === "UNKNOWN" || (ageMs > 30_000 && row.attempts < 20)) await this.broadcast(row);
        continue;
      }
      const depth = head - receipt.blockNumber;
      if (receipt.status === "reverted") {
        const reason = await this.replayRevert(row, receipt.blockNumber);
        await this.sql`update tx_intents set status = 'REVERTED', block_number = ${receipt.blockNumber.toString()}, block_hash = ${receipt.blockHash},
          gas_used = ${receipt.gasUsed.toString()}, revert_reason = ${reason}, updated_at = now() where id = ${row.id}`;
        await onFinal?.({ ...row, status: "REVERTED", revert_reason: reason }, receipt);
      } else if (depth >= BigInt(this.opts.confirmations)) {
        // Re-check the block is still canonical before declaring confirmation.
        const block = await this.client.getBlock({ blockNumber: receipt.blockNumber });
        if (block.hash !== receipt.blockHash) {
          await this.sql`update tx_intents set status = 'UNKNOWN', updated_at = now() where id = ${row.id}`;
          continue;
        }
        await this.sql`update tx_intents set status = 'CONFIRMED', block_number = ${receipt.blockNumber.toString()}, block_hash = ${receipt.blockHash},
          gas_used = ${receipt.gasUsed.toString()}, last_error = null, updated_at = now() where id = ${row.id}`;
        await onFinal?.({ ...row, status: "CONFIRMED", block_number: receipt.blockNumber }, receipt);
      } else if (row.status !== "INCLUDED") {
        await this.sql`update tx_intents set status = 'INCLUDED', block_number = ${receipt.blockNumber.toString()}, block_hash = ${receipt.blockHash}, updated_at = now() where id = ${row.id}`;
      }
    }
  }

  private async replayRevert(row: IntentRow, blockNumber: bigint): Promise<string> {
    try {
      await this.client.call({ account: this.account.address, to: row.to_address as Address, data: row.calldata as Hex, blockNumber });
      return "reverted (no reason on replay)";
    } catch (e) {
      return this.decodeRevert(e);
    }
  }

  decodeRevert(e: unknown): string {
    if (e instanceof BaseError) {
      const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
      if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return revert.data.errorName;
      const data = findRevertData(e);
      if (data) {
        try {
          return decodeErrorResult({ abi: this.opts.errorAbi, data }).errorName;
        } catch {
          return `revert data ${data.slice(0, 10)}`;
        }
      }
      return e.shortMessage;
    }
    return e instanceof Error ? e.message : String(e);
  }
}

function findRevertData(e: unknown): Hex | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 8 && cur; i++) {
    const c = cur as { data?: unknown; cause?: unknown };
    if (typeof c.data === "string" && c.data.startsWith("0x") && c.data.length >= 10) return c.data as Hex;
    if (c.data && typeof (c.data as { data?: unknown }).data === "string") return (c.data as { data: Hex }).data;
    cur = c.cause;
  }
  return undefined;
}
