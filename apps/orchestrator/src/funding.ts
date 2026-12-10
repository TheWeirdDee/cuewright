import { encodeFunctionData, getAddress, keccak256, parseSignature, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { erc20Abi, jobSettlementAbi, TUSD8_EIP712, transferWithAuthorizationTypes, type JobMandate } from "@cuewright/aevum";
import type { IntentRow } from "@cuewright/settlement";
import { formatTusd8 } from "@cuewright/shared";
import { decrypt, emit, requeue, type Orch } from "./ctx.ts";

export const mandateFromJson = (j: Record<string, unknown>): JobMandate => ({
  jobId: j.jobId as Hex,
  owner: getAddress(j.owner as string),
  agent: getAddress(j.agent as string),
  verifier: getAddress(j.verifier as string),
  manifestRoot: j.manifestRoot as Hex,
  providerRoot: j.providerRoot as Hex,
  policyHash: j.policyHash as Hex,
  cap: BigInt(j.cap as string),
  maxSegment: BigInt(j.maxSegment as string),
  segmentCount: Number(j.segmentCount),
  maxAttempts: Number(j.maxAttempts),
  jobDeadline: BigInt(j.jobDeadline as string),
  sessionExpiry: BigInt(j.sessionExpiry as string),
  fundingNonce: j.fundingNonce as Hex,
  mandateExpiry: BigInt(j.mandateExpiry as string),
});

const vrs = (sig: Hex) => {
  const p = parseSignature(sig);
  return { v: Number(p.v ?? BigInt(27 + (p.yParity ?? 0))), r: p.r, s: p.s };
};

/** Relay gasless funding: the settlement contract is the EIP-3009 payee, so only it can consume the authorisation. */
export async function fundJob(o: Orch, p: { jobId: string; ownerSignature: Hex; tokenSignature: Hex }): Promise<IntentRow | null> {
  const [job] = await o.sql<{ id: string; status: string; chain_job_id: string; mandate_json: Record<string, unknown> }[]>`
    select id, status, chain_job_id, mandate_json from jobs where id = ${p.jobId}`;
  if (!job || job.status !== "FUNDING_PENDING") return null;
  const m = mandateFromJson(job.mandate_json);
  const t = vrs(p.tokenSignature);
  const data = encodeFunctionData({
    abi: jobSettlementAbi,
    functionName: "fundWithAuthorization",
    args: [m, p.ownerSignature, { validAfter: 0n, validBefore: m.mandateExpiry, v: t.v, r: t.r, s: t.s }],
  });
  return o.relayer.submit({ semanticKey: `fund:${job.chain_job_id}`, kind: "fund", jobId: job.id, to: o.settlement, data });
}

async function tokenBalance(o: Orch, who: Hex): Promise<bigint> {
  return (await o.chain.readContract({ address: getAddress(o.cfg.TUSD8_ADDRESS), abi: erc20Abi, functionName: "balanceOf", args: [who] })) as bigint;
}

/** Sign an EIP-3009 transferWithAuthorization with a deterministic nonce, so a retry reuses the same authorisation. */
async function transferAuth(o: Orch, signer: ReturnType<typeof privateKeyToAccount>, to: Hex, value: bigint, nonceSeed: string) {
  const nonce = keccak256(toHex(nonceSeed));
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const sig = await signer.signTypedData({
    domain: { ...TUSD8_EIP712, chainId: o.cfg.AEVUM_CHAIN_ID, verifyingContract: getAddress(o.cfg.TUSD8_ADDRESS) },
    types: transferWithAuthorizationTypes,
    primaryType: "TransferWithAuthorization",
    message: { from: signer.address, to: getAddress(to), value, validAfter: 0n, validBefore, nonce },
  });
  const { v, r, s } = vrs(sig);
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "transferWithAuthorization",
    args: [signer.address, getAddress(to), value, 0n, validBefore, nonce, v, r, s],
  });
}

/** Fund a demo session's own test wallet from the demo pool with a real tUSD8 transfer. */
export async function fundDemoSession(o: Orch, sessionId: string): Promise<IntentRow | null> {
  const [s] = await o.sql<{ id: string; wallet_address: string; cap_atomic: string; status: string }[]>`
    select id, wallet_address, cap_atomic, status from demo_sessions where id = ${sessionId}`;
  if (!s || s.status !== "FUNDING") return null;
  if (!o.pool) throw new Error("Demo pool key is not configured");
  const cap = BigInt(s.cap_atomic);
  const poolBalance = await tokenBalance(o, o.pool.address);
  const existing = await o.relayer.get(`demo.fund:${s.id}`);
  if (!existing && poolBalance < cap) {
    await o.sql`update demo_sessions set status = 'FAILED' where id = ${s.id}`;
    o.log("demo pool too low", { have: poolBalance.toString(), need: cap.toString() });
    return null;
  }
  const data = existing ? (existing.calldata as Hex) : await transferAuth(o, o.pool, s.wallet_address as Hex, cap, `cuewright:demo.fund:${s.id}`);
  return o.relayer.submit({ semanticKey: `demo.fund:${s.id}`, kind: "demo.fund", to: getAddress(o.cfg.TUSD8_ADDRESS), data });
}

/** After a demo job closes, return the session wallet's refund to the pool. */
export async function returnDemoFunds(o: Orch, sessionId: string): Promise<IntentRow | null> {
  const [s] = await o.sql<{ id: string; wallet_address: string; wallet_key_enc: string; status: string }[]>`
    select id, wallet_address, wallet_key_enc, status from demo_sessions where id = ${sessionId}`;
  if (!s || !o.pool || !["RUNNING", "READY", "RETURNING"].includes(s.status)) return null;
  const existing = await o.relayer.get(`demo.return:${s.id}`);
  if (existing && existing.status !== "REVERTED") return existing;
  if (existing) await o.relayer.archiveReverted(`demo.return:${s.id}`);
  const balance = await tokenBalance(o, s.wallet_address as Hex);
  if (balance === 0n) {
    await o.sql`update demo_sessions set status = 'CLOSED' where id = ${s.id}`;
    return null;
  }
  const wallet = privateKeyToAccount(decrypt(o.cfg.ENCRYPTION_KEY, s.wallet_key_enc) as Hex);
  const data = await transferAuth(o, wallet, o.pool.address, balance, `cuewright:demo.return:${s.id}`);
  await o.sql`update demo_sessions set status = 'RETURNING' where id = ${s.id}`;
  return o.relayer.submit({ semanticKey: `demo.return:${s.id}`, kind: "demo.return", to: getAddress(o.cfg.TUSD8_ADDRESS), data });
}

export const fundedMessage = (cap: bigint) => `Job funded with ${formatTusd8(cap)}. Cuewright can now commission work within your approved limits.`;

export async function onFundFailed(o: Orch, jobId: string, chainJobId: string, reason: string | null) {
  // Free the funding key first, so the owner's next approval sends a new transaction instead of finding this one.
  await o.relayer.archiveReverted(`fund:${chainJobId}`);
  const upd = await o.sql`update jobs set status = 'QUOTED', version = version + 1 where id = ${jobId} and status = 'FUNDING_PENDING' returning id`;
  if (!upd.length) return;
  await emit(o, jobId, "job.funding_failed", `Funding didn't go through (${reason ?? "reverted"}). Nothing was spent. Approve the job again to retry.`);
}

/**
 * Return tUSD8 left in expired demo wallets: sessions funded but never run, or whose return failed the first time.
 * A session still paying for an open job is left alone until that job closes.
 */
export async function sweepDemoSessions(o: Orch): Promise<number> {
  const rows = await o.sql<{ id: string }[]>`
    select d.id from demo_sessions d where d.expires_at < now() and d.status in ('READY', 'RUNNING', 'RETURNING')
      and not exists (select 1 from jobs j where j.demo_session_id = d.id and j.status in ('FUNDING_PENDING', 'FUNDED', 'ACTIVE', 'PAUSED', 'REVIEW_REQUIRED'))
    order by d.expires_at limit 20`;
  for (const r of rows) await requeue(o, "demo.return", `demo.return:${r.id}`, { demoSessionId: r.id });
  return rows.length;
}
