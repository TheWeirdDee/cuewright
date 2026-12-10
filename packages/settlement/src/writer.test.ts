import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ExecutionRevertedError, HttpRequestError, InsufficientFundsError, TimeoutError, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Sql } from "@cuewright/db";
import { TEST_DATABASE_URL, testDb } from "@cuewright/db/testing";
import { ChainWriter, isExecutionRevert, TransientChainError, type IntentRow } from "./writer.ts";

const to = "0x00000000000000000000000000000000000000aa" as const;

describe("telling a refusal from a hiccup", () => {
  it("only a real revert counts as the contract refusing", () => {
    expect(isExecutionRevert(new ExecutionRevertedError({ message: "execution reverted: TooEarly" }))).toBe(true);
    expect(isExecutionRevert(new TimeoutError({ body: {}, url: "http://rpc" }))).toBe(false);
    expect(isExecutionRevert(new HttpRequestError({ url: "http://rpc", status: 429, details: "rate limit" }))).toBe(false);
    expect(isExecutionRevert(new InsufficientFundsError({}))).toBe(false);
    expect(isExecutionRevert(new Error("fetch failed"))).toBe(false);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("durable transactions", () => {
  let sql: Sql;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ sql, drop } = await testDb()));
  afterAll(() => drop?.());

  let estimate: () => Promise<bigint>;
  let receipt: { status: "success" | "reverted"; blockNumber: bigint; blockHash: string; gasUsed: bigint } | null;
  let sent: string[];
  let w: ChainWriter;
  beforeEach(() => {
    estimate = async () => 100_000n;
    receipt = null;
    sent = [];
    const client = {
      estimateGas: () => estimate(),
      getTransactionCount: async () => 0,
      getGasPrice: async () => 1n,
      request: async ({ params }: { params: string[] }) => void sent.push(params[0]!),
      getBlockNumber: async () => 110n,
      getBlock: async () => ({ hash: "0xb" }),
      getTransactionReceipt: async () => {
        if (!receipt) throw new Error("not found");
        return receipt;
      },
      call: async () => {
        throw new ExecutionRevertedError({ message: "execution reverted" });
      },
    } as unknown as PublicClient;
    w = new ChainWriter(sql, client, privateKeyToAccount(generatePrivateKey()), 44005, { confirmations: 2, errorAbi: [] });
  });
  const submit = (semanticKey: string) => w.submit({ semanticKey, kind: "test", to, data: "0x1234" });

  it("records nothing when the node can't be asked, so the caller can simply retry", async () => {
    estimate = async () => Promise.reject(new TimeoutError({ body: {}, url: "http://rpc" }));
    await expect(submit("t1")).rejects.toBeInstanceOf(TransientChainError);
    expect(await w.get("t1")).toBeUndefined();
    estimate = async () => 1n;
    expect((await submit("t1")).status).toBe("BROADCAST");
  });

  it("one semantic key is one transaction, however often it is submitted", async () => {
    const [a, b] = await Promise.all([submit("t2"), submit("t2")]);
    expect(a!.tx_hash).toBe(b!.tx_hash);
    expect((await submit("t2")).tx_hash).toBe(a!.tx_hash);
    expect(new Set(sent).size).toBe(1);
  });

  it("archives a revert for audit and frees its key; leaves anything else alone", async () => {
    estimate = async () => Promise.reject(new ExecutionRevertedError({ message: "execution reverted" }));
    expect((await submit("t3")).status).toBe("REVERTED");
    expect(await w.archiveReverted("t3", 60)).toBe(false); // too recent
    expect(await w.archiveReverted("t3")).toBe(true);
    estimate = async () => 1n;
    expect((await submit("t3")).status).toBe("BROADCAST");
    expect(await w.archiveReverted("t3")).toBe(false);
    const [old] = await sql`select status from tx_intents where semantic_key like 't3:void:%'`;
    expect(old).toMatchObject({ status: "REVERTED" });
  });

  it("applies a confirmed outcome exactly once, retrying if applying it fails", async () => {
    await submit("t4");
    receipt = { status: "success", blockNumber: 100n, blockHash: "0xb", gasUsed: 1n };
    let calls = 0;
    const onFinal = async (row: IntentRow) => {
      expect(row.status).toBe("CONFIRMED");
      if (++calls === 1) throw new Error("database blinked");
    };
    await w.reconcile(onFinal);
    await w.reconcile(onFinal);
    await w.reconcile(onFinal);
    expect(calls).toBe(2);
  });

  it("waits for the configured depth before calling anything confirmed", async () => {
    await submit("t5");
    receipt = { status: "success", blockNumber: 109n, blockHash: "0xb", gasUsed: 1n };
    let calls = 0;
    await w.reconcile(async () => void calls++);
    expect((await w.get("t5"))!.status).toBe("INCLUDED");
    expect(calls).toBe(0);
  });
});
