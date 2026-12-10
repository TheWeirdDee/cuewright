/**
 * @cuewright/sdk: a small typed client for the Cuewright HTTP API.
 *
 * Public reads need no key. Job reads need an agent key with jobs:read; drafting needs jobs:draft. Agent keys are
 * created and revoked by the workspace owner on /app/keys. No call in this SDK can fund a job, move tokens or raise a
 * cap: a drafted job returns an approveUrl the owner opens to review and sign with their own wallet.
 */
import type { LocalAccount } from "viem";
import { fetchWithPayment, type PaidResult, type PayPolicy } from "./x402.ts";

export * from "./x402.ts";

export const AEVUM_TESTNET = "eip155:44005";
export const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

export class CuewrightError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable: boolean, readonly requestId?: string) {
    super(message);
    this.name = "CuewrightError";
  }
}

export interface ClientOptions {
  /** e.g. https://cuewright-six.vercel.app */
  baseUrl: string;
  /** Agent key (cw_...). Optional for public reads. */
  apiKey?: string;
  fetch?: typeof fetch;
  /** Retries for 429/503 and network errors, honouring Retry-After. Default 2. */
  retries?: number;
}

export interface Provider {
  id: string;
  slug: string;
  display_name: string;
  payout_wallet: string;
  price_atomic_per_min: string;
  min_atomic: string;
  model_id: string;
  model_revision: string;
  identity_status: string;
  identity_id: string | null;
  identity_registry: string | null;
  active: boolean;
  paused: boolean;
  accepted: number;
  expired: number;
  rejected: number;
  [k: string]: unknown;
}

export interface DraftJobInput {
  mediaId: string;
  capAtomic: string;
  providerIds: string[];
  language?: string;
  profile?: "standard" | "reviewed";
  deadlineMinutes?: number;
}

export interface DraftJobResult {
  jobId: string;
  chainJobId: string;
  estimateAtomic: string;
  segments: number;
  /** The owner opens this to review the mandate and sign with their own wallet. */
  approveUrl: string;
}

export interface PreviewOrder {
  id: string;
  state: "CHALLENGED" | "SETTLING" | "PAID" | "FROZEN" | "REFUNDED";
  sampleId: string;
  price: { atomic: string; display: string };
  payTo: string;
  network: string;
  asset: string;
  challengeExpiresAt: string;
  requestDigest: string;
  previewSha256: string;
  payer: string | null;
  txHash: string | null;
  txUrl: string | null;
  resourceUrl: string;
}

export interface PreviewDocument {
  kind: "cuewright.caption-preview.v1";
  sample: { id: string; title: string; license: string; attribution: string; sourceUrl: string };
  requestDigest: string;
  language: string;
  durationMs: number;
  window: { startMs: number; endMs: number };
  cues: { startMs: number; endMs: number; text: string }[];
  words: { startMs: number; endMs: number; text: string; confidence: number }[];
  model: { id: string; revision: string; computeType: string };
}

export class CuewrightClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly retries: number;

  constructor(private readonly opts: ClientOptions) {
    this.base = opts.baseUrl.replace(/\/$/, "");
    this.f = opts.fetch ?? fetch;
    this.retries = opts.retries ?? 2;
  }

  private async call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", ...extra };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.f(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      } catch (e) {
        if (attempt < this.retries) { await sleep(1000 * 2 ** attempt); continue; }
        throw e;
      }
      const text = await res.text();
      let json: Record<string, unknown> = {};
      let readable = true;
      try {
        if (text) json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        readable = false; // a proxy error page, not our API
      }
      if (res.ok && readable) return ((json as { data?: T }).data ?? json) as T;
      const err = (json.error ?? {}) as { code?: string; message?: string; retryable?: boolean };
      // A gateway error may hide a request that did run, so only calls that are safe to repeat are retried after one.
      const repeatable = method === "GET" || Boolean(extra["idempotency-key"]);
      const retryable = res.status === 429 || res.status === 503 || Boolean(err.retryable) || (repeatable && (res.status === 502 || res.status === 504 || !readable));
      if (retryable && attempt < this.retries) {
        await sleep(Math.min(30, Number(res.headers.get("retry-after") ?? 2 ** attempt)) * 1000);
        continue;
      }
      throw new CuewrightError(res.status, err.code ?? `HTTP_${res.status}`, err.message ?? (readable ? res.statusText : "The server answered with something other than JSON."), retryable, res.headers.get("x-request-id") ?? undefined);
    }
  }

  // ---- public ----
  health() { return this.call<Record<string, unknown>>("GET", "/v1/health"); }
  network() { return this.call<Record<string, unknown>>("GET", "/v1/network"); }
  providers() { return this.call<Provider[]>("GET", "/v1/providers"); }
  samples() { return this.call<{ id: string; title: string; durationMs: number; license: string; attribution: string; sourceUrl: string }[]>("GET", "/v1/samples"); }
  latestEvidence() { return this.call<Record<string, unknown>>("GET", "/v1/evidence/latest"); }
  evidence(runId: string) { return this.call<Record<string, unknown>>("GET", `/v1/evidence/${encodeURIComponent(runId)}`); }
  agentRegistration() { return this.call<Record<string, unknown>>("GET", "/v1/identity/agent/registration.json"); }

  // ---- agent key: jobs:read ----
  listJobs(q: { status?: string; limit?: number } = {}) {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return this.call<Record<string, unknown>[]>("GET", `/v1/jobs${qs.size ? `?${qs}` : ""}`);
  }
  getJob(jobId: string) { return this.call<Record<string, unknown>>("GET", `/v1/jobs/${encodeURIComponent(jobId)}`); }
  jobEvents(jobId: string) { return this.call<Record<string, unknown>[]>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/events`); }
  receipts(jobId: string) { return this.call<Record<string, unknown>>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/receipts`); }
  artifacts(jobId: string) { return this.call<Record<string, unknown>[]>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/artifacts`); }

  /** Poll until the job reaches a terminal status (COMPLETE, CANCELLED, EXPIRED, FAILED) or the timeout passes. */
  async waitForJob(jobId: string, { timeoutMs = 15 * 60_000, intervalMs = 5_000, onUpdate }: { timeoutMs?: number; intervalMs?: number; onUpdate?: (j: Record<string, unknown>) => void } = {}) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const j = await this.getJob(jobId);
      onUpdate?.(j);
      const status = String((j.job as { status?: string } | undefined)?.status ?? j.status ?? "");
      if (["COMPLETE", "CANCELLED", "EXPIRED", "FAILED"].includes(status)) return j;
      if (Date.now() > end) throw new Error(`Job ${jobId} still ${status} after ${timeoutMs} ms`);
      await sleep(intervalMs);
    }
  }

  // ---- agent key: jobs:draft ----
  importSample(sampleId: string) { return this.call<{ mediaId: string }>("POST", `/v1/samples/${encodeURIComponent(sampleId)}/import`, {}); }
  /** Drafts a job. Nothing is funded until the owner signs on approveUrl. Pass an idempotency key to retry safely. */
  draftJob(input: DraftJobInput, idempotencyKey: string = crypto.randomUUID()) {
    return this.call<DraftJobResult>("POST", "/v1/jobs", input, { "idempotency-key": idempotencyKey });
  }

  // ---- x402 paid caption preview (no key; paid with tUSD8 through the self-hosted x402 facilitator) ----
  previewInfo() { return this.call<Record<string, unknown>>("GET", "/v1/preview"); }
  createPreviewOrder(input: { sampleId: string; startMs?: number; durationMs?: number }) { return this.call<PreviewOrder>("POST", "/v1/preview/orders", input); }
  previewOrder(id: string) { return this.call<PreviewOrder>("GET", `/v1/preview/orders/${encodeURIComponent(id)}`); }
  /** Pays the 402 challenge once (within policy) and returns the preview. Re-calling with the returned paymentHeader never pays twice. */
  buyPreview(orderId: string, payer: LocalAccount, policy: PayPolicy = { networks: [AEVUM_TESTNET], assets: [TUSD8], maxAmountAtomic: 50_000n }) {
    return fetchWithPayment<{ data: { order: PreviewOrder; preview: PreviewDocument } }>(`${this.base}/v1/preview/orders/${encodeURIComponent(orderId)}/resource`, payer, policy, {}, this.f);
  }
  /** Retrieve an already-paid preview again with the same PAYMENT-SIGNATURE. */
  async retrievePaidPreview(orderId: string, paymentHeader: string): Promise<PaidResult<{ data: { order: PreviewOrder; preview: PreviewDocument } }>> {
    const res = await this.f(`${this.base}/v1/preview/orders/${encodeURIComponent(orderId)}/resource`, { headers: { "payment-signature": paymentHeader } });
    return { status: res.status, body: (await res.json()) as { data: { order: PreviewOrder; preview: PreviewDocument } }, settlement: null, paymentHeader };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
