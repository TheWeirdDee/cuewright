/**
 * Agent key lifecycle against a live deployment: the owner signs in (SIWE), creates a scoped key, an agent uses it to
 * read jobs and draft one (getting an approveUrl, nothing funded), tries a funding call it isn't allowed, the owner
 * revokes the key, and the key stops working on its next request.
 *
 *   make e2e-agent-key SITE=https://cuewright-six.vercel.app
 * Env: SITE, TEST_BUYER_KEYSTORE + KEYSTORE_PASSWORD_FILE (the owner). Moves no tokens.
 */
import { loadRoleAccount } from "@cuewright/settlement";
import { CuewrightClient, CuewrightError } from "@cuewright/sdk";

const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const owner = loadRoleAccount("test-buyer");
let cookie = "";
let csrf = "";
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failures++; };

async function asOwner<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { origin: SITE };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
  const res = await fetch(`${SITE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0]!;
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error?.message ?? ""}`);
  return json.data as T;
}

const ch = await asOwner<{ message: string }>("POST", "/v1/auth/challenge", { address: owner.address, chainId: 44005 });
csrf = (await asOwner<{ csrfToken: string }>("POST", "/v1/auth/verify", { message: ch.message, signature: await owner.signMessage({ message: ch.message }) })).csrfToken;
console.log(`owner ${owner.address} signed in`);

const key = await asOwner<{ id: string; token: string; scopes: string[]; expiresAt: string }>("POST", "/v1/api-keys", { name: "e2e agent", scopes: ["jobs:read", "jobs:draft"], expiresInDays: 1 });
console.log(`created key ${key.token.slice(0, 10)}… scopes ${key.scopes.join(",")} expires ${key.expiresAt}`);

const agent = new CuewrightClient({ baseUrl: SITE, apiKey: key.token, retries: 0 });
const jobs = await agent.listJobs({ limit: 3 });
check(Array.isArray(jobs), `agent reads the workspace's jobs (${jobs.length})`);

const sample = (await agent.samples())[0]!;
const { mediaId } = await agent.importSample(sample.id);
const providers = (await agent.providers()).filter((p) => p.active && !p.paused);
const draft = await agent.draftJob({ mediaId, capAtomic: "80000", providerIds: providers.map((p) => p.id) });
check(!!draft.approveUrl && draft.approveUrl.includes(`/app/jobs/${draft.jobId}/approve`), `agent drafts a job and gets the owner's approve link: ${draft.approveUrl}`);
const job = await agent.getJob(draft.jobId);
check(job.status === "QUOTED", `the draft is not funded (status ${String(job.status)})`);

// Funding is the owner's alone.
const fundRes = await fetch(`${SITE}/v1/jobs/${draft.jobId}/fund`, {
  method: "POST",
  headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
  body: JSON.stringify({ ownerSignature: `0x${"11".repeat(65)}`, tokenSignature: `0x${"11".repeat(65)}` }),
});
check(fundRes.status === 403, `agent key can't fund (${fundRes.status})`);
const keyRes = await fetch(`${SITE}/v1/api-keys`, { method: "POST", headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" }, body: "{}" });
check(keyRes.status === 401, `agent key can't mint keys (${keyRes.status})`);

await asOwner("DELETE", `/v1/api-keys/${key.id}`);
console.log("owner revoked the key");
try {
  await agent.listJobs();
  check(false, "revoked key refused");
} catch (e) {
  check(e instanceof CuewrightError && e.status === 401, `revoked key refused on its next request (${(e as CuewrightError).status})`);
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
