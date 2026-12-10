import { describe, expect, it } from "vitest";
import { planRecovery, priceFor, selectProvider, selectWithRetry, type ProviderCandidate } from "./index.ts";

const now = new Date("2026-12-08T20:00:00Z");
const p = (id: string, price: bigint, over: Partial<ProviderCandidate> = {}): ProviderCandidate => ({
  id,
  slug: id,
  displayName: id,
  active: true,
  paused: false,
  lastHeartbeatAt: new Date(now.getTime() - 2_000),
  load: 0,
  capacity: 2,
  languages: ["en"],
  priceAtomicPerMin: price,
  minAtomic: 1_000n,
  completed: 0,
  attempted: 0,
  ...over,
});
const seg = { index: 0, durationMs: 20_000, maxAtomic: 30_000n, failedProviderIds: [] as string[] };
const budget = { freeAtomic: 100_000n, maxSegmentAtomic: 30_000n, language: "en", allowedProviderIds: ["a", "b"], now };

describe("selection", () => {
  it("chooses the cheapest eligible provider deterministically", () => {
    const d = selectProvider([p("b", 60_000n), p("a", 60_000n)], seg, budget);
    expect(d.chosen).toEqual({ id: "a", priceAtomic: "20000" });
    const d2 = selectProvider([p("a", 66_000n), p("b", 60_000n)], seg, budget);
    expect(d2.chosen?.id).toBe("b");
  });

  it("excludes offline, unapproved, failed and over-budget providers with reasons", () => {
    const d = selectProvider(
      [p("a", 60_000n, { lastHeartbeatAt: new Date(now.getTime() - 60_000) }), p("b", 60_000n), p("c", 1n)],
      { ...seg, failedProviderIds: ["b"] },
      budget,
    );
    expect(d.action).toBe("WAIT_NO_PROVIDER");
    expect(d.rejected).toEqual([
      { id: "a", reason: "OFFLINE" },
      { id: "b", reason: "FAILED_THIS_SEGMENT" },
      { id: "c", reason: "NOT_APPROVED" },
    ]);
    expect(selectProvider([p("a", 120_000n)], seg, budget).rejected[0]!.reason).toBe("OVER_SEGMENT_CAP");
    expect(selectProvider([p("a", 60_000n)], seg, { ...budget, freeAtomic: 19_999n }).rejected[0]!.reason).toBe("OVER_FREE_BUDGET");
  });

  it("prices by duration with a minimum", () => {
    expect(priceFor(p("a", 60_000n), 20_000)).toBe(20_000n);
    expect(priceFor(p("a", 60_000n), 500)).toBe(1_000n);
  });
});

describe("retry after failures", () => {
  const failed = (...ids: string[]) => ({ ...seg, failedProviderIds: ids });
  it("prefers a worker that has not failed, and waits for one that is only busy", () => {
    expect(selectWithRetry([p("a", 60_000n), p("b", 66_000n)], failed("a"), budget, "a").chosen?.id).toBe("b");
    expect(selectWithRetry([p("a", 60_000n), p("b", 66_000n, { load: 2 })], failed("a"), budget, "a").chosen).toBeNull();
  });
  it("lets workers try again once all usable ones failed, not the latest first", () => {
    const d = selectWithRetry([p("a", 60_000n), p("b", 66_000n)], failed("a", "b"), budget, "a");
    expect(d.chosen?.id).toBe("b");
    expect(d.reasonCode).toBe("RETRY_AFTER_ALL_FAILED");
  });
  it("retries the only usable worker even if it made the last attempt", () => {
    const offline = p("b", 66_000n, { lastHeartbeatAt: null });
    expect(selectWithRetry([p("a", 60_000n), offline], failed("a"), budget, "a").chosen?.id).toBe("a");
  });
  it("never relaxes approval or budget limits", () => {
    expect(selectWithRetry([p("a", 120_000n)], failed("a"), budget, "a").chosen).toBeNull();
    expect(selectWithRetry([p("c", 1n)], failed("c"), budget, "c").chosen).toBeNull();
  });
});

describe("recovery", () => {
  const base = { chainDeadlineSec: 1_000, attemptsUsed: 1, maxAttempts: 4 };
  it("never reassigns before the chain deadline", () => {
    expect(planRecovery({ ...base, heartbeatAgeMs: 40_000, leaseLost: true, nowSec: 999 }).action).toBe("WAIT_EXPIRY");
    expect(planRecovery({ ...base, heartbeatAgeMs: 2_000, leaseLost: false, nowSec: 500 }).action).toBe("KEEP_WAITING");
  });
  it("expires on chain after the deadline, or asks for attention when attempts are used up", () => {
    expect(planRecovery({ ...base, heartbeatAgeMs: 40_000, leaseLost: true, nowSec: 1_000 }).action).toBe("EXPIRE_ON_CHAIN");
    expect(planRecovery({ ...base, attemptsUsed: 4, heartbeatAgeMs: 40_000, leaseLost: true, nowSec: 1_000 }).action).toBe("NEEDS_ATTENTION");
  });
});
