/**
 * Fund and run a real caption job from an ERC-4337 smart account with a scoped session key, on Aevum Testnet.
 *
 *   make aa-session SITE=https://cuewright-six.vercel.app
 *
 * Roles (Aevum Testnet only, test tokens only):
 *   test-buyer  owns the ScopedAccount (EOA). Signs in, grants and revokes the session key, tops up the account.
 *   bundler     Cuewright's self-hosted bundler key: deploys the account through the factory, prepays its gas in the
 *               EntryPoint, and submits handleOps to the canonical v0.7 EntryPoint. QDay runs no bundler on Aevum.
 *   session     a fresh key generated for this run, held in memory only. It may approve tUSD8 to JobSettlement up to
 *               its limit and call fundWithAllowance/revoke/cancel, until it expires or is revoked. Nothing else.
 *
 * Steps: create account → grant session → draft a job owned by the account → session UserOp approves and funds it →
 * Cuewright runs the job → show an out-of-scope UserOp refused → owner revokes → the same key is refused.
 * Env: SITE, TEST_BUYER_KEYSTORE, BUNDLER_KEYSTORE, KEYSTORE_PASSWORD_FILE, BUDGET (tUSD8, default 0.12), SALT (default 1).
 */
import {
  concat, createPublicClient, createWalletClient, encodeFunctionData, formatEther, getAddress, http, parseEther, toHex, pad, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AEVUM_RPC_URL, ENTRYPOINT_V07, SCOPED_ACCOUNT_FACTORY_ADDRESS, TUSD8_ADDRESS, aevumChain, erc20Abi, explorerTx, jobSettlementAbi,
  scopedAccountAbi, scopedAccountFactoryAbi,
} from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";

const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const BUDGET = BigInt(Math.round(Number(process.env.BUDGET || "0.12") * 1e6));
const SALT = BigInt(process.env.SALT || "1");
const chain = aevumChain(AEVUM_RPC_URL);
const pub = createPublicClient({ chain, transport: http(AEVUM_RPC_URL, { timeout: 30_000 }) });
const owner = loadRoleAccount("test-buyer");
const bundler = loadRoleAccount("bundler");
const session = privateKeyToAccount(generatePrivateKey());
const ownerW = createWalletClient({ account: owner, chain, transport: http(AEVUM_RPC_URL) });
const bundlerW = createWalletClient({ account: bundler, chain, transport: http(AEVUM_RPC_URL) });
const t0 = Date.now();
const log = (m: string, x?: unknown) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${m}${x === undefined ? "" : ` ${typeof x === "string" ? x : JSON.stringify(x)}`}`);
const GAS = { gasPrice: 1_000_000_000n } as const;

const entryPointAbi = [
  { type: "function", name: "getNonce", stateMutability: "view", inputs: [{ name: "sender", type: "address" }, { name: "key", type: "uint192" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "depositTo", stateMutability: "payable", inputs: [{ name: "a", type: "address" }], outputs: [] },
  {
    type: "function", name: "getUserOpHash", stateMutability: "view", outputs: [{ type: "bytes32" }],
    inputs: [{ name: "op", type: "tuple", components: [
      { name: "sender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "initCode", type: "bytes" }, { name: "callData", type: "bytes" },
      { name: "accountGasLimits", type: "bytes32" }, { name: "preVerificationGas", type: "uint256" }, { name: "gasFees", type: "bytes32" },
      { name: "paymasterAndData", type: "bytes" }, { name: "signature", type: "bytes" }] }],
  },
  {
    type: "function", name: "handleOps", stateMutability: "nonpayable", outputs: [],
    inputs: [{ name: "ops", type: "tuple[]", components: [
      { name: "sender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "initCode", type: "bytes" }, { name: "callData", type: "bytes" },
      { name: "accountGasLimits", type: "bytes32" }, { name: "preVerificationGas", type: "uint256" }, { name: "gasFees", type: "bytes32" },
      { name: "paymasterAndData", type: "bytes" }, { name: "signature", type: "bytes" }] }, { name: "beneficiary", type: "address" }],
  },
  { type: "event", name: "UserOperationEvent", inputs: [
    { name: "userOpHash", type: "bytes32", indexed: true }, { name: "sender", type: "address", indexed: true }, { name: "paymaster", type: "address", indexed: true },
    { name: "nonce", type: "uint256", indexed: false }, { name: "success", type: "bool", indexed: false }, { name: "actualGasCost", type: "uint256", indexed: false },
    { name: "actualGasUsed", type: "uint256", indexed: false }] },
  { type: "error", name: "FailedOp", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }] },
  { type: "error", name: "FailedOpWithRevert", inputs: [{ name: "opIndex", type: "uint256" }, { name: "reason", type: "string" }, { name: "inner", type: "bytes" }] },
] as const;

// ---------------------------------------------------------------- HTTP session as the owner (SIWE)
let cookie = "";
let csrf = "";
async function http_<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", origin: SITE };
  if (cookie) headers.cookie = cookie;
  if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
  if (method === "POST" && path === "/v1/jobs") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${SITE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0]!;
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error?.message ?? ""}`);
  return json.data as T;
}

// ---------------------------------------------------------------- UserOps
type UserOp = { sender: Address; nonce: bigint; initCode: Hex; callData: Hex; accountGasLimits: Hex; preVerificationGas: bigint; gasFees: Hex; paymasterAndData: Hex; signature: Hex };
const packed = (hi: bigint, lo: bigint) => pad(toHex((hi << 128n) | lo), { size: 32 });

async function sessionOp(account: Address, calls: { target: Address; value: bigint; data: Hex }[], key = session): Promise<UserOp> {
  const op: UserOp = {
    sender: account,
    nonce: (await pub.readContract({ address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "getNonce", args: [account, 0n] })) as bigint,
    initCode: "0x",
    callData: encodeFunctionData({ abi: scopedAccountAbi, functionName: "executeBatch", args: [calls] }),
    accountGasLimits: packed(200_000n, 700_000n), // verificationGasLimit | callGasLimit
    preVerificationGas: 60_000n,
    gasFees: packed(1_000_000_000n, 1_000_000_000n), // maxPriorityFeePerGas | maxFeePerGas
    paymasterAndData: "0x",
    signature: "0x",
  };
  const hash = (await pub.readContract({ address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "getUserOpHash", args: [op] })) as Hex;
  op.signature = concat([key.address, await key.signMessage({ message: { raw: hash } })]);
  return op;
}

/** Self-hosted bundler: simulate handleOps, then submit it from the bundler key. Returns the tx hash, or the refusal. */
async function bundle(op: UserOp): Promise<{ tx?: Hex; refused?: string }> {
  try {
    await pub.simulateContract({ account: bundler, address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "handleOps", args: [[op], bundler.address] });
  } catch (e) {
    const msg = (e as Error).message;
    return { refused: msg.match(/(AA\d\d[^"\n]*)/)?.[1] ?? msg.split("\n").find((l) => /reverted|error/i.test(l)) ?? msg.split("\n")[0] };
  }
  const tx = await bundlerW.writeContract({ address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "handleOps", args: [[op], bundler.address], gas: 1_500_000n, ...GAS });
  const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 });
  if (r.status !== "success") throw new Error(`handleOps reverted: ${tx}`);
  return { tx };
}

const balance = (a: Address) => pub.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [a] }) as Promise<bigint>;
async function send(w: typeof ownerW, req: Parameters<typeof ownerW.writeContract>[0]) {
  const tx = await w.writeContract({ ...req, ...GAS } as Parameters<typeof ownerW.writeContract>[0]);
  await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000 });
  return tx;
}

// ================================================================ run
log(`owner ${owner.address} · bundler ${bundler.address} · session key ${session.address} (fresh, memory only)`);

// 1. The account, deterministic on (owner, salt).
const account = (await pub.readContract({ address: SCOPED_ACCOUNT_FACTORY_ADDRESS, abi: scopedAccountFactoryAbi, functionName: "getAddress", args: [owner.address, SALT] })) as Address;
if (!(await pub.getCode({ address: account }))) {
  const tx = await send(bundlerW, { address: SCOPED_ACCOUNT_FACTORY_ADDRESS, abi: scopedAccountFactoryAbi, functionName: "createAccount", args: [owner.address, SALT] } as never);
  log(`smart account created ${account}`, explorerTx(tx));
} else log(`smart account ${account} (exists)`);

// 2. Gas: the bundler prepays the account's EntryPoint deposit (no paymaster on Aevum).
const deposit = (await pub.readContract({ address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "balanceOf", args: [account] })) as bigint;
if (deposit < parseEther("0.002")) {
  const tx = await bundlerW.writeContract({ address: ENTRYPOINT_V07, abi: entryPointAbi, functionName: "depositTo", args: [account], value: parseEther("0.004"), ...GAS });
  await pub.waitForTransactionReceipt({ hash: tx });
  log("bundler prepaid gas into the EntryPoint deposit (0.004 tQDAY)", explorerTx(tx));
} else log(`EntryPoint deposit ${formatEther(deposit)} tQDAY`);

// 3. Tokens for the job live in the smart account.
const have = await balance(account);
if (have < BUDGET) {
  const tx = await send(ownerW, { address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "transfer", args: [account, BUDGET - have] } as never);
  log(`owner moved ${Number(BUDGET - have) / 1e6} tUSD8 into the smart account`, explorerTx(tx));
}

// 4. The owner grants the session: 1 hour, spending limit = this job's budget.
const validUntil = Math.floor(Date.now() / 1000) + 3600;
const grantTx = await send(ownerW, { address: account, abi: scopedAccountAbi, functionName: "grantSession", args: [session.address, validUntil, BUDGET] } as never);
log(`owner granted the session key: until ${new Date(validUntil * 1000).toISOString()}, limit ${Number(BUDGET) / 1e6} tUSD8`, explorerTx(grantTx));

// 5. Draft the job owned by the smart account (owner signs in with SIWE; the API checks the account's owner on chain).
const ch = await http_<{ message: string }>("POST", "/v1/auth/challenge", { address: owner.address, chainId: chain.id });
const v = await http_<{ csrfToken: string }>("POST", "/v1/auth/verify", { message: ch.message, signature: await owner.signMessage({ message: ch.message }) });
csrf = v.csrfToken;
const samples = await http_<{ id: string }[]>("GET", "/v1/samples");
const { mediaId } = await http_<{ mediaId: string }>("POST", `/v1/samples/${samples[0]!.id}/import`, {});
for (let i = 0; i < 30; i++) {
  const m = await http_<{ status: string }>("GET", `/v1/media/${mediaId}`);
  if (m.status === "READY") break;
  await new Promise((r) => setTimeout(r, 2000));
}
const providers = (await http_<{ id: string; active: boolean; paused: boolean }[]>("GET", "/v1/providers")).filter((p) => p.active && !p.paused);
const job = await http_<{ jobId: string; chainJobId: Hex; estimateAtomic: string }>("POST", "/v1/jobs", {
  mediaId, capAtomic: BUDGET.toString(), providerIds: providers.map((p) => p.id), ownerAccount: account,
});
log(`job drafted ${job.jobId} (chain id ${job.chainJobId.slice(0, 10)}…), estimate ${Number(job.estimateAtomic) / 1e6} tUSD8`);
const intent = await http_<{ mandate: { message: Record<string, string | number> } }>("POST", `/v1/jobs/${job.jobId}/funding-intent`, {});
const mm = intent.mandate.message;
if (getAddress(String(mm.owner)) !== account) throw new Error("mandate owner is not the smart account");
const mandate = {
  jobId: mm.jobId as Hex, owner: getAddress(String(mm.owner)), agent: getAddress(String(mm.agent)), verifier: getAddress(String(mm.verifier)),
  manifestRoot: mm.manifestRoot as Hex, providerRoot: mm.providerRoot as Hex, policyHash: mm.policyHash as Hex,
  cap: BigInt(mm.cap!), maxSegment: BigInt(mm.maxSegment!), segmentCount: Number(mm.segmentCount), maxAttempts: Number(mm.maxAttempts),
  jobDeadline: BigInt(mm.jobDeadline!), sessionExpiry: BigInt(mm.sessionExpiry!), fundingNonce: mm.fundingNonce as Hex, mandateExpiry: BigInt(mm.mandateExpiry!),
};

// 6. An out-of-scope UserOp from the session key (send tUSD8 to itself) is refused before anything moves.
const evil = await sessionOp(account, [{ target: TUSD8_ADDRESS, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [session.address, 1n] }) }]);
const evilR = await bundle(evil);
log(`out-of-scope UserOp (transfer to the session key): ${evilR.refused ? `refused by the account: ${evilR.refused}` : `UNEXPECTEDLY ACCEPTED ${evilR.tx}`}`);

// 7. The session key funds the job: approve exactly the cap to JobSettlement, then fundWithAllowance. One UserOp.
const settlement = getAddress((await http_<{ contracts: { jobSettlement: { address: Address } } }>("GET", "/v1/network")).contracts.jobSettlement.address);
const fundOp = await sessionOp(account, [
  { target: TUSD8_ADDRESS, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [settlement, mandate.cap] }) },
  { target: settlement, value: 0n, data: encodeFunctionData({ abi: jobSettlementAbi, functionName: "fundWithAllowance", args: [mandate, "0x"] }) },
]);
const funded = await bundle(fundOp);
if (!funded.tx) throw new Error(`funding UserOp refused: ${funded.refused}`);
log("session key funded the job through the EntryPoint (handleOps)", explorerTx(funded.tx));
await http_("POST", `/v1/jobs/${job.jobId}/confirm-funding`, { txHash: funded.tx });
log("Cuewright confirmed the funding from chain state; the job is running");

// 8. Watch the job.
let last = "";
for (let i = 0; i < 180; i++) {
  const s = await http_<{ status: string; segments: { state: string }[]; spentAtomic?: string; paidAtomic?: string }>("GET", `/v1/jobs/${job.jobId}`);
  const line = `${s.status} ${s.segments.map((x) => x.state[0]).join("")}`;
  if (line !== last) { log(line); last = line; }
  if (["COMPLETE", "CANCELLED", "EXPIRED", "FAILED", "REVIEW_REQUIRED"].includes(s.status)) break;
  await new Promise((r) => setTimeout(r, 5000));
}

// 9. Revoke the session, then try the same key again with an in-scope op: refused at validation.
const revokeTx = await send(ownerW, { address: account, abi: scopedAccountAbi, functionName: "revokeSession", args: [session.address] } as never);
log("owner revoked the session key", explorerTx(revokeTx));
const after = await sessionOp(account, [{ target: TUSD8_ADDRESS, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [settlement, 0n] }) }]);
const afterR = await bundle(after);
log(`UserOp from the revoked key: ${afterR.refused ? `refused: ${afterR.refused}` : `UNEXPECTEDLY ACCEPTED ${afterR.tx}`}`);
const [, , , spent] = (await pub.readContract({ address: account, abi: scopedAccountAbi, functionName: "sessions", args: [session.address] })) as [number, boolean, bigint, bigint];
log(`session spent ${Number(spent) / 1e6} of ${Number(BUDGET) / 1e6} tUSD8; account now holds ${Number(await balance(account)) / 1e6} tUSD8 (refunds of unused budget return here)`);
log(`job page ${SITE}/app/jobs/${job.jobId}`);
process.exit(evilR.refused && afterR.refused ? 0 : 1);
