// Browser-side API client. Same-origin /v1 (proxied to the API) so the HttpOnly session cookie is first-party.

export class ApiError extends Error {
  constructor(
    /** HTTP status, or 0 when no answer arrived. */
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

const CSRF_KEY = "cw_csrf";
// The browser may block storage; signing in must still work on this page.
let csrfMemory: string | null = null;
export const setCsrf = (t: string | null) => {
  csrfMemory = t;
  try {
    if (t) sessionStorage.setItem(CSRF_KEY, t);
    else sessionStorage.removeItem(CSRF_KEY);
  } catch {
    /* kept in memory */
  }
};
const getCsrf = () => {
  if (csrfMemory) return csrfMemory;
  try {
    return typeof window === "undefined" ? null : sessionStorage.getItem(CSRF_KEY);
  } catch {
    return null;
  }
};

/** Tells the connection banner whether the service can be reached. */
const reportReachable = (ok: boolean) => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cw:reachable", { detail: ok }));
};

const unreachable = () =>
  typeof navigator !== "undefined" && navigator.onLine === false
    ? new ApiError(0, "OFFLINE", "You're offline.")
    : new ApiError(0, "UNREACHABLE", "The service can't be reached.");

export async function errorFrom(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => null);
  const retryAfter = Number(res.headers.get("retry-after"));
  return new ApiError(
    res.status,
    body?.error?.code ?? "HTTP_ERROR",
    body?.error?.message ?? "The service couldn't answer.",
    body?.requestId,
    retryAfter > 0 ? retryAfter : undefined,
  );
}

/** fetch with a time limit. "No answer" becomes an ApiError; any HTTP answer, even an error, is returned. */
export async function request(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(path, { credentials: "include", ...init, signal: ctl.signal });
    // A gateway error without our JSON means the service behind it is down.
    reportReachable(res.status < 502 || res.status > 504 || (res.headers.get("content-type") ?? "").includes("json"));
    return res;
  } catch {
    reportReachable(false);
    throw ctl.signal.aborted ? new ApiError(0, "TIMEOUT", "The service didn't answer in time.") : unreachable();
  } finally {
    clearTimeout(timer);
  }
}

async function freshCsrf(): Promise<string | null> {
  const res = await request("/v1/me", { cache: "no-store" });
  const body = res.ok ? await res.json().catch(() => null) : null;
  const csrf = (body?.data?.csrfToken as string | undefined) ?? null;
  if (csrf) setCsrf(csrf);
  return csrf;
}

type Init = RequestInit & { json?: unknown; idempotencyKey?: string; timeoutMs?: number };

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const { json, idempotencyKey, timeoutMs, ...rest } = init;
  const changes = !!rest.method && rest.method !== "GET";
  const send = (csrf: string | null) => {
    const headers = new Headers(rest.headers);
    if (json !== undefined) headers.set("content-type", "application/json");
    if (changes && csrf) headers.set("x-csrf-token", csrf);
    if (changes && idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    const body = json !== undefined ? JSON.stringify(json) : rest.body;
    return request(path, { ...rest, headers, ...(body != null ? { body } : {}) }, timeoutMs ?? (changes ? 45_000 : 20_000));
  };
  let res = await send(changes ? (getCsrf() ?? (await freshCsrf())) : null);
  if (!res.ok) {
    let e = await errorFrom(res);
    // Signed in again from another tab: this page's token is out of date. Fetch the current one and repeat once.
    if (changes && res.status === 403 && /csrf/i.test(e.message)) {
      const csrf = await freshCsrf();
      if (csrf) {
        res = await send(csrf);
        if (!res.ok) e = await errorFrom(res);
      }
    }
    if (!res.ok) throw e;
  }
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, "INVALID_RESPONSE", "The service sent an answer we couldn't read. Check the current job status before trying again.");
  }
}

/** Upload one recording, reporting progress from 0 to 1. Abort the signal to cancel. */
export async function uploadRecording(file: File, onProgress: (done: number) => void, signal: AbortSignal): Promise<string> {
  const csrf = getCsrf() ?? (await freshCsrf());
  if (signal.aborted) throw new DOMException("Canceled", "AbortError");
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/v1/uploads");
    x.timeout = 10 * 60_000;
    x.ontimeout = () => reject(new ApiError(0, "TIMEOUT", "The upload took too long. Check your recordings before uploading again."));
    x.setRequestHeader("content-type", /^(audio|video)\//.test(file.type) ? file.type : "application/octet-stream");
    // Header values must be plain ASCII; the name is only a label.
    x.setRequestHeader("x-file-name", file.name.replace(/[\\/]/g, "_").replace(/[^\x20-\x7e]/g, "_").slice(0, 200) || "recording");
    x.setRequestHeader("x-rights-ack", "true");
    if (csrf) x.setRequestHeader("x-csrf-token", csrf);
    x.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    x.onerror = () => reject(unreachable());
    x.onabort = () => reject(new DOMException("Canceled", "AbortError"));
    x.onload = () => {
      let body: { data?: { mediaId?: string }; error?: { code?: string; message?: string }; requestId?: string } | null = null;
      try {
        body = JSON.parse(x.responseText);
      } catch {
        /* handled below */
      }
      if (x.status < 300 && body?.data?.mediaId) return resolve(body.data.mediaId);
      // A token left over from an earlier sign-in: forget it so the next try fetches the current one.
      if (x.status === 403) setCsrf(null);
      const retryAfter = Number(x.getResponseHeader("retry-after"));
      const code = body?.error?.code ?? (x.status === 413 ? "PAYLOAD_TOO_LARGE" : "HTTP_ERROR");
      const message = body?.error?.message ?? (x.status === 413 ? "This file is too large." : "The upload didn't finish.");
      reject(new ApiError(x.status, code, message, body?.requestId, retryAfter > 0 ? retryAfter : undefined));
    };
    const abort = () => x.abort();
    signal.addEventListener("abort", abort, { once: true });
    x.onloadend = () => signal.removeEventListener("abort", abort);
    x.send(file);
  });
}

// ---- shapes returned by the API (subset the UI reads) ----

export interface Attempt {
  id: string;
  segmentIndex: number;
  nonce: string;
  state: string;
  amountAtomic: string;
  chainDeadline: number;
  provider: { slug: string; name: string; wallet: string };
  payout: string;
  lastHeartbeatAt: string | null;
  failureCode: string | null;
  assignTx: string | null;
  settleTx: string | null;
  createdAt: string;
}

export interface Segment {
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  state: string;
  activeNonce: string;
  maxAtomic: string;
}

export interface Receipt {
  event: string;
  segmentIndex: number | null;
  nonce: string | null;
  amountAtomic: string | null;
  to: string | null;
  provider: string | null;
  reason: string | null;
  txHash: string;
  explorerUrl: string;
  block: string;
  at: string;
}

export interface JobSnapshot {
  id: string;
  title: string;
  status: string;
  language: string;
  chainJobId: string;
  settlement: string;
  owner: string;
  agent: string;
  verifier: string;
  fundingMode: string | null;
  capAtomic: string;
  maxSegmentAtomic?: string;
  maxAttempts?: number;
  sessionExpiryAt?: string;
  pauseReason?: string | null;
  approvedProviders?: { name: string; slug: string }[];
  accountMode?: string;
  assignmentTtlSec: number;
  deadlineAt: string;
  mediaId: string;
  mediaDurationMs: number;
  source: { id: string; attribution: string; license: string; url: string } | null;
  isDemo: boolean;
  /** When the recording and subtitles are deleted automatically; null for the demo sample or once deleted. */
  retentionAt?: string | null;
  accounting: { funded: string; paid: string; reserved: string; refunded: string; state: string; epoch: string; fundingTx: string | null; closeTx: string | null } | null;
  segments: Segment[];
  attempts: Attempt[];
  lateResults: { segmentIndex: number; nonce: string; provider: string; reason: string; chainCheck: string; at: string }[];
  receipts: Receipt[];
  artifacts: { id: string; type: string; version: number; sha256: string }[];
}

export interface JobEvent {
  seq: string;
  type: string;
  segment_idx: number | null;
  attempt_nonce: string | null;
  actor: string;
  message: string;
  tx_hash: string | null;
  created_at: string;
}
