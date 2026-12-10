import type { Attempt, JobSnapshot, Segment } from "./api";
import type { Tone } from "@/components/ui";

export interface AttemptView {
  attempt: Attempt;
  tone: Tone;
  label: string;
  superseded: boolean;
}

export interface SegmentView {
  segment: Segment;
  tone: Tone;
  label: string;
  current: Attempt | null;
  attempts: AttemptView[];
  stalled: boolean;
  paidAtomic: string | null;
}

const WORKING = new Set(["ACTIVE", "CLAIMED", "DELIVERED"]);

function attemptLabel(a: Attempt, isCurrent: boolean, segState: string): { tone: Tone; label: string } {
  if (a.state === "ACCEPTED") return { tone: "paid", label: "Paid" };
  if (a.state === "EXPIRED") return { tone: "fail", label: "Expired, not paid" };
  if (a.state === "REJECTED") return isCurrent ? { tone: "hold", label: "Not accepted, waiting for expiry" } : { tone: "fail", label: "Not accepted" };
  if (a.state === "RELEASED") return { tone: "idle", label: "Handed back" };
  if (a.state === "FAILED") return { tone: "fail", label: "Assignment failed" };
  if (a.state === "CHAIN_PENDING") return { tone: "idle", label: "Assigning" };
  if (a.failureCode === "DEMO_STALL_REQUESTED" || a.failureCode === "HEARTBEAT_LOST") return { tone: "hold", label: "Stalled" };
  if (segState === "SETTLEMENT_PENDING" || segState === "ACCEPTANCE_READY") return { tone: "work", label: "Accepted, paying" };
  if (segState === "VALIDATING" || a.state === "DELIVERED") return { tone: "work", label: "Checking" };
  if (segState === "REVIEW_REQUIRED") return { tone: "hold", label: "Needs review" };
  if (WORKING.has(a.state)) return { tone: "work", label: a.state === "ACTIVE" ? "Assigned" : "Transcribing" };
  return { tone: "idle", label: a.state.toLowerCase() };
}

/** Derive what each segment block shows from the job snapshot (DB projection + canonical chain events). */
export function segmentViews(job: JobSnapshot, nowSec: number): SegmentView[] {
  return job.segments.map((segment) => {
    const attempts = job.attempts.filter((a) => a.segmentIndex === segment.index).sort((a, b) => Number(a.nonce) - Number(b.nonce));
    const current = attempts[attempts.length - 1] ?? null;
    const views = attempts.map((a) => {
      const isCurrent = a === current;
      const { tone, label } = attemptLabel(a, isCurrent, segment.state);
      return { attempt: a, tone, label, superseded: !isCurrent && a.state !== "ACCEPTED" };
    });
    const late = job.lateResults.some((l) => l.segmentIndex === segment.index);
    const stalled =
      !!current &&
      (current.failureCode === "DEMO_STALL_REQUESTED" || current.failureCode === "HEARTBEAT_LOST") &&
      ["ACTIVE", "CLAIMED"].includes(current.state) &&
      nowSec < current.chainDeadline + 30;
    let tone: Tone = "idle";
    let label = "Waiting for a provider";
    if (segment.state === "SETTLED") {
      tone = "paid";
      label = "Paid";
    } else if (stalled) {
      tone = "hold";
      label = "Waiting for the assignment to expire";
    } else if (segment.state === "REVIEW_REQUIRED") {
      tone = "hold";
      label = "Needs review";
    } else if (segment.state === "UNRESOLVED") {
      tone = "fail";
      label = "Unresolved";
    } else if (current && views[views.length - 1]) {
      const v = views[views.length - 1]!;
      tone = v.tone;
      label = v.label;
      if (attempts.length > 1 && v.tone !== "fail") label = `Replaced · ${v.label.toLowerCase()}`;
    } else if (segment.state === "RETRY_WAIT" && attempts.length) {
      tone = "hold";
      label = "Finding a replacement";
    }
    if (late && segment.state !== "SETTLED" && !stalled && tone === "idle") label = "Late result refused";
    // A cancelled job stops unfinished sections; say so instead of blaming an expiry or a worker.
    if (job.status === "CANCELLED" && segment.state !== "SETTLED") {
      tone = "fail";
      label = "Cancelled, not paid";
      const last = views[views.length - 1];
      if (last && last.attempt.state !== "ACCEPTED") views[views.length - 1] = { ...last, tone: "fail", label: "Cancelled, not paid" };
    }
    const paid = attempts.find((a) => a.state === "ACCEPTED");
    return { segment, tone, label, current, attempts: views, stalled, paidAtomic: paid?.amountAtomic ?? null };
  });
}

export function jobHeadline(job: JobSnapshot): { tone: Tone; word: string } {
  switch (job.status) {
    case "COMPLETE":
      return { tone: "paid", word: "Complete" };
    case "EXPIRED":
      return { tone: "hold", word: "Incomplete" };
    case "CANCELLED":
      return { tone: "fail", word: "Cancelled" };
    case "REVIEW_REQUIRED":
      return { tone: "hold", word: "Needs review" };
    case "PAUSED":
      return { tone: "hold", word: job.pauseReason === "agent_revoked" ? "Agent revoked" : "Paused" };
    case "FUNDING_PENDING":
      return { tone: "idle", word: "Funding" };
    case "QUOTED":
    case "SIGNING":
      return { tone: "idle", word: "Awaiting approval" };
    default:
      return { tone: "work", word: "Working" };
  }
}
