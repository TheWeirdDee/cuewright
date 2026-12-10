// Browser-side API client. Same-origin /v1 (proxied to the API) so the HttpOnly session cookie is first-party.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

const CSRF_KEY = "cw_csrf";
export const setCsrf = (t: string) => sessionStorage.setItem(CSRF_KEY, t);
const getCsrf = () => (typeof window === "undefined" ? null : sessionStorage.getItem(CSRF_KEY));

export async function api<T>(path: string, init: RequestInit & { json?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  if (init.method && init.method !== "GET") {
    let csrf = getCsrf();
    if (!csrf) {
      const me = await fetch("/v1/me", { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      csrf = me?.data?.csrfToken ?? null;
      if (csrf) setCsrf(csrf);
    }
    if (csrf) headers.set("x-csrf-token", csrf);
    if (init.idempotencyKey) headers.set("idempotency-key", init.idempotencyKey);
  }
  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? "We couldn't load the latest state.", body?.requestId);
  return body as T;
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
