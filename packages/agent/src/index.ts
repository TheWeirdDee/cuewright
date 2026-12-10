/**
 * Deterministic procurement policy. No LLM, no randomness, no invented reputation.
 * Every decision is a typed object; UI sentences are derived from it.
 */

export interface ProviderCandidate {
  id: string;
  slug: string;
  displayName: string;
  active: boolean;
  paused: boolean;
  lastHeartbeatAt: Date | null;
  /** Assignments currently held (not terminal). */
  load: number;
  capacity: number;
  languages: string[];
  priceAtomicPerMin: bigint;
  minAtomic: bigint;
  /** Measured completion record; null when fewer than MIN_SAMPLES attempts. */
  completed: number;
  attempted: number;
}

export interface SegmentContext {
  index: number;
  durationMs: number;
  maxAtomic: bigint;
  /** Providers that already failed this segment are excluded unless policy allows. */
  failedProviderIds: string[];
}

export interface BudgetContext {
  freeAtomic: bigint;
  maxSegmentAtomic: bigint;
  language: string;
  allowedProviderIds: string[];
  now: Date;
}

export const HEARTBEAT_FRESH_MS = 30_000;
export const MIN_SAMPLES = 5;

export type Rejection =
  | "NOT_APPROVED"
  | "INACTIVE"
  | "PAUSED"
  | "OFFLINE"
  | "AT_CAPACITY"
  | "LANGUAGE"
  | "OVER_SEGMENT_CAP"
  | "OVER_FREE_BUDGET"
  | "FAILED_THIS_SEGMENT";

export function priceFor(p: ProviderCandidate, durationMs: number): bigint {
  const ceil = (p.priceAtomicPerMin * BigInt(durationMs) + 59_999n) / 60_000n;
  return ceil > p.minAtomic ? ceil : p.minAtomic;
}

export function eligibility(p: ProviderCandidate, seg: SegmentContext, b: BudgetContext): Rejection | null {
  if (!b.allowedProviderIds.includes(p.id)) return "NOT_APPROVED";
  if (!p.active) return "INACTIVE";
  if (p.paused) return "PAUSED";
  if (!p.lastHeartbeatAt || b.now.getTime() - p.lastHeartbeatAt.getTime() > HEARTBEAT_FRESH_MS) return "OFFLINE";
  if (p.load >= p.capacity) return "AT_CAPACITY";
  if (!p.languages.includes(b.language) && !p.languages.includes("*")) return "LANGUAGE";
  if (seg.failedProviderIds.includes(p.id)) return "FAILED_THIS_SEGMENT";
  const price = priceFor(p, seg.durationMs);
  if (price > seg.maxAtomic || price > b.maxSegmentAtomic) return "OVER_SEGMENT_CAP";
  if (price > b.freeAtomic) return "OVER_FREE_BUDGET";
  return null;
}

const completionRate = (p: ProviderCandidate) => (p.attempted >= MIN_SAMPLES ? p.completed / p.attempted : null);

/** Cheapest eligible first; ties by measured completion rate (only with enough samples), then load, then id. */
export function rank(candidates: ProviderCandidate[], seg: SegmentContext): ProviderCandidate[] {
  return [...candidates].sort((a, b) => {
    const pa = priceFor(a, seg.durationMs);
    const pb = priceFor(b, seg.durationMs);
    if (pa !== pb) return pa < pb ? -1 : 1;
    const ra = completionRate(a);
    const rb = completionRate(b);
    if (ra !== null && rb !== null && ra !== rb) return rb - ra;
    if (a.load !== b.load) return a.load - b.load;
    return a.id < b.id ? -1 : 1;
  });
}

export interface SelectionDecision {
  action: "ASSIGN" | "WAIT_NO_PROVIDER";
  reasonCode: "CHEAPEST_ELIGIBLE" | "RETRY_AFTER_ALL_FAILED" | "NO_ELIGIBLE_PROVIDER";
  segmentIndex: number;
  chosen: { id: string; priceAtomic: string } | null;
  rejected: { id: string; reason: Rejection }[];
}

export function selectProvider(candidates: ProviderCandidate[], seg: SegmentContext, b: BudgetContext): SelectionDecision {
  const rejected: { id: string; reason: Rejection }[] = [];
  const eligible: ProviderCandidate[] = [];
  for (const p of candidates) {
    const why = eligibility(p, seg, b);
    if (why) rejected.push({ id: p.id, reason: why });
    else eligible.push(p);
  }
  const ranked = rank(eligible, seg);
  const top = ranked[0];
  if (!top) return { action: "WAIT_NO_PROVIDER", reasonCode: "NO_ELIGIBLE_PROVIDER", segmentIndex: seg.index, chosen: null, rejected };
  return {
    action: "ASSIGN",
    reasonCode: "CHEAPEST_ELIGIBLE",
    segmentIndex: seg.index,
    chosen: { id: top.id, priceAtomic: priceFor(top, seg.durationMs).toString() },
    rejected,
  };
}

/**
 * Selection with a second chance. Workers that already failed a segment are skipped while anyone else could still take
 * it, including someone who is merely busy. Once every usable worker has failed it, they may try again, starting with
 * the ones that did not make the most recent attempt. The on-chain attempt limit still bounds the total.
 */
export function selectWithRetry(candidates: ProviderCandidate[], seg: SegmentContext, b: BudgetContext, lastFailedId?: string): SelectionDecision {
  const first = selectProvider(candidates, seg, b);
  if (first.chosen || seg.failedProviderIds.length === 0) return first;
  const open: SegmentContext = { ...seg, failedProviderIds: [] };
  const usable = candidates.filter((p) => {
    const why = eligibility(p, open, b);
    return why === null || why === "AT_CAPACITY";
  });
  if (!usable.length || usable.some((p) => !seg.failedProviderIds.includes(p.id))) return first;
  const others = usable.filter((p) => p.id !== lastFailedId);
  const again = selectProvider(others.length ? others : usable, open, b);
  return again.chosen ? { ...again, reasonCode: "RETRY_AFTER_ALL_FAILED" } : first;
}

/** Recovery for an attempt whose worker stopped: never start a competing attempt before chain expiry. */
export type RecoveryAction = "KEEP_WAITING" | "WAIT_EXPIRY" | "EXPIRE_ON_CHAIN" | "REASSIGN" | "NEEDS_ATTENTION";

export function planRecovery(input: {
  heartbeatAgeMs: number | null;
  leaseLost: boolean;
  chainDeadlineSec: number;
  nowSec: number;
  attemptsUsed: number;
  maxAttempts: number;
}): { action: RecoveryAction; reasonCode: string } {
  const silent = input.leaseLost || input.heartbeatAgeMs === null || input.heartbeatAgeMs > 15_000;
  if (input.nowSec >= input.chainDeadlineSec) {
    return input.attemptsUsed >= input.maxAttempts
      ? { action: "NEEDS_ATTENTION", reasonCode: "ATTEMPTS_EXHAUSTED" }
      : { action: "EXPIRE_ON_CHAIN", reasonCode: silent ? "WORKER_HEARTBEAT_LOST" : "ASSIGNMENT_DEADLINE_PASSED" };
  }
  return silent ? { action: "WAIT_EXPIRY", reasonCode: "WORKER_HEARTBEAT_LOST" } : { action: "KEEP_WAITING", reasonCode: "WORKING" };
}
