import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { api, ApiError, request } from "../../apps/web/lib/api.ts";
import { explain, outcomeUnknown } from "../../apps/web/lib/errors.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("a successful HTTP response with unreadable content has an unknown outcome", async () => {
  globalThis.fetch = async () => new Response("<html>gateway</html>", { status: 200 });
  await assert.rejects(api("/v1/jobs"), (e: unknown) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, "INVALID_RESPONSE");
    assert.equal(outcomeUnknown(e), true);
    return true;
  });
});

test("a request that never answers times out with an actionable message", async () => {
  globalThis.fetch = async (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });
  await assert.rejects(request("/v1/jobs", {}, 10), (e: unknown) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, "TIMEOUT");
    assert.equal(outcomeUnknown(e), true);
    return true;
  });
});

test("wallet rejection never promises earlier transactions spent nothing", () => {
  const result = explain({ cause: { code: 4001, message: "User rejected" } });
  assert.equal(result.tone, "info");
  assert.match(result.detail, /Check the job status/);
  assert.doesNotMatch(result.detail, /nothing was spent/i);
});

test("rate limiting retains its wait time and support reference", async () => {
  globalThis.fetch = async () => Response.json({ error: { code: "RATE_LIMITED", message: "Too many requests. Try again shortly." }, requestId: "req_123" }, { status: 429, headers: { "retry-after": "40" } });
  await assert.rejects(api("/v1/jobs"), (e: unknown) => {
    const result = explain(e);
    assert.match(result.detail, /40 seconds/);
    assert.equal(result.requestId, "req_123");
    return true;
  });
});
