"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type JobEvent, type JobSnapshot } from "@/lib/api";
import { jobHeadline, segmentViews, type SegmentView } from "@/lib/segments";
import { Proof } from "./proof";
import { range, timeOfDay, tusd8 } from "@/lib/format";
import { SegmentTimeline } from "./timeline";
import { DownloadButton, ErrorNote, Hash, Spinner, Status } from "./ui";
import { AuthorityPanel } from "./authority";

const EVENT_TONE: Record<string, "paid" | "hold" | "fail" | "work" | "idle"> = {
  "segment.settled": "paid",
  "job.completed": "paid",
  "job.funded": "work",
  "job.paused": "hold",
  "job.resumed": "work",
  "assignment.refused": "hold",
  "segment.unresolved": "fail",
  "assignment.stalled": "hold",
  "demo.interrupt": "hold",
  "segment.review_required": "hold",
  "job.data_deleted": "idle",
  "assignment.abandoned": "hold",
  "assignment.expired": "fail",
  "result.late_refused": "fail",
  "segment.rejected": "fail",
  "result.rejected": "fail",
  "job.funding_failed": "fail",
  "assignment.replaced": "work",
};

export interface DemoControls {
  canInterrupt: (v: SegmentView) => boolean;
  onInterrupt: (segmentIndex: number) => Promise<void>;
  busy: boolean;
}

export function JobView({
  job,
  events,
  peaks,
  demo,
  downloads,
  verifyCommand,
  ownerControls = false,
  cuesUrl,
}: {
  job: JobSnapshot;
  events: JobEvent[];
  peaks: [number, number][];
  demo?: DemoControls;
  downloads?: { srt: string; vtt: string } | null;
  verifyCommand?: string;
  ownerControls?: boolean;
  cuesUrl?: string;
}) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const views = useMemo(() => segmentViews(job, now), [job, now]);
  const [selected, setSelected] = useState<number | null>(null);
  const head = jobHeadline(job);
  const acc = job.accounting;
  const payments = job.receipts.filter((r) => ["JobFunded", "SegmentSettled", "Refunded"].includes(r.event));
  const done = job.status === "COMPLETE";
  const total = job.segments.length;
  const finished = job.segments.filter((s) => s.state === "SETTLED").length;
  const waitingReview = job.segments.filter((s) => s.state === "REVIEW_REQUIRED").length;
  const now_ = plainNow(job, views, finished, waitingReview);
  const [showAllEvents, setShowAllEvents] = useState(false);
  const shownEvents = showAllEvents ? events : events.slice(-8);

  return (
    <div className="mx-auto max-w-[1320px] px-5 py-6 sm:py-8">
      {/* What this job is and what is happening, in one sentence */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="eyebrow">{job.isDemo ? "Live testnet job" : "Caption job"}</p>
          <h1 className="text-h2 truncate mt-1">{job.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Status tone={head.tone}>{head.word}</Status>
            <span className="text-small text-ink-2" aria-live="polite">
              {now_}
            </span>
          </div>
        </div>
        {downloads ? (
          <div className="flex flex-wrap gap-2">
            <DownloadButton className="btn btn-primary h-10" href={downloads.srt}>
              Download SRT
            </DownloadButton>
            <DownloadButton className="btn btn-secondary h-10" href={downloads.vtt}>
              Download VTT
            </DownloadButton>
          </div>
        ) : null}
      </div>

      {/* The three answers: how much is finished, what it cost, what came back */}
      <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-6">
        <Tile k="Sections finished" v={`${finished} of ${total}`} sub={total ? <Progress value={finished / total} /> : null} />
        <Tile k="Spent" v={tusd8(acc?.paid ?? "0")} sub={<span className="text-ink-3">of a {tusd8(job.capAtomic)} limit</span>} />
        <Tile
          k={done || job.status === "CANCELLED" || job.status === "EXPIRED" ? "Returned to you" : "Held for remaining work"}
          v={done || job.status === "CANCELLED" || job.status === "EXPIRED" ? tusd8(acc?.refunded ?? "0") : tusd8(acc ? Math.max(0, Number(acc.funded) - Number(acc.paid) - Number(acc.refunded)) : 0)}
          sub={
            <span className="text-ink-3">
              {!acc ? "Not funded yet" : done || job.status === "CANCELLED" || job.status === "EXPIRED" ? "Sent back to your wallet when the job closed" : "Locked in the settlement contract, not with Cuewright"}
            </span>
          }
        />
        <Tile
          k="Workers replaced"
          v={String(job.attempts.filter((a) => a.state === "EXPIRED").length)}
          sub={<span className="text-ink-3">Stalled work expires unpaid and goes to another worker</span>}
        />
      </dl>

      {ownerControls ? <ReviewPanel jobId={job.id} closed={["COMPLETE", "EXPIRED", "CANCELLED"].includes(job.status)} /> : null}

      {acc && ["COMPLETE", "EXPIRED", "CANCELLED"].includes(job.status) ? <Proof job={job} /> : null}

      <div className="grid lg:grid-cols-[minmax(0,1fr)_380px] gap-6 mt-6 items-start">
        <div className="min-w-0 flex flex-col gap-6">
          <section className="panel p-5" aria-labelledby="segments-h">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h2 id="segments-h" className="text-[16px] font-medium">
                Sections of the recording
              </h2>
              <p className="text-small text-ink-3">Select a section to see who worked on it and what was paid.</p>
            </div>
            <SegmentTimeline views={views} durationMs={job.mediaDurationMs} peaks={peaks} selected={selected} onSelect={setSelected} ttlSec={job.assignmentTtlSec} />
            {demo ? <DemoBar views={views} demo={demo} /> : null}
          </section>

          <ResultsPanel job={job} cuesUrl={cuesUrl} finished={finished} views={views} />

          {acc ? <AuthorityPanel job={job} ownerControls={ownerControls} /> : null}
        </div>

        <aside className="min-w-0 flex flex-col gap-6 lg:sticky lg:top-20">
          {acc ? (
            <section className="panel p-5" aria-labelledby="money-h">
              <h2 id="money-h" className="text-[16px] font-medium">
                Where the budget is
              </h2>
              <SpendBar acc={acc} cap={job.capAtomic} />
            </section>
          ) : null}

          <section className="panel p-5" aria-labelledby="payments-h" id="payments">
            <h2 id="payments-h" className="text-[16px] font-medium mb-2">
              Payments on Aevum
            </h2>
            {payments.length === 0 ? <p className="text-small text-ink-2">Receipts appear when the budget is locked.</p> : null}
            <ul className="flex flex-col">
              {payments.map((r) => (
                <li key={`${r.txHash}-${r.event}-${r.segmentIndex}`} className="flex items-center justify-between gap-3 py-2.5 border-b border-line last:border-0">
                  <div className="min-w-0">
                    <p className="text-small">
                      {r.event === "JobFunded"
                        ? "Budget locked in the settlement contract"
                        : r.event === "Refunded"
                          ? "Unused budget returned to you"
                          : `${r.provider ?? "Provider"} · section ${(r.segmentIndex ?? 0) + 1}`}
                    </p>
                    <Hash value={r.txHash} />
                  </div>
                  <span className={`mono shrink-0 ${r.event === "SegmentSettled" ? "text-paid" : "text-ink-2"}`}>{tusd8(r.amountAtomic)}</span>
                </li>
              ))}
            </ul>
            {verifyCommand ? (
              <div className="well p-4 mt-4">
                <p className="text-small text-ink-2">Re-check this run against the chain without any key:</p>
                <code className="mono block mt-1.5 break-all">{verifyCommand}</code>
              </div>
            ) : null}
          </section>

          {ownerControls && ["COMPLETE", "EXPIRED", "CANCELLED", "QUOTED"].includes(job.status) ? <DeleteData job={job} /> : null}

          <section className="panel p-5" aria-labelledby="events-h">
            <div className="flex items-baseline justify-between gap-3 mb-2">
              <h2 id="events-h" className="text-[16px] font-medium">
                Activity
              </h2>
              {events.length > 8 ? (
                <button className="text-small text-ink-2 hover:text-ink" onClick={() => setShowAllEvents((v) => !v)}>
                  {showAllEvents ? "Show latest" : `Show all ${events.length}`}
                </button>
              ) : null}
            </div>
            <ol className="flex flex-col" aria-live="polite">
              {events.length === 0 ? <li className="text-small text-ink-2">Nothing yet.</li> : null}
              {shownEvents.map((e) => (
                <li key={e.seq} className="flex gap-3 py-2 border-b border-line last:border-0">
                  <span className="mono text-ink-3 text-[12px] w-[58px] shrink-0 pt-0.5">{timeOfDay(e.created_at).slice(0, 8)}</span>
                  <div className="min-w-0">
                    <Status tone={EVENT_TONE[e.type] ?? "idle"} className="!font-normal !text-ink !text-[13px]">
                      <span>{e.message}</span>
                    </Status>
                    {e.tx_hash ? (
                      <div className="mt-0.5 pl-5">
                        <Hash value={e.tx_hash} />
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>

      {selected !== null ? <SegmentDrawer view={views[selected]!} job={job} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}

/** The owner deletes the recording and everything made from it, before funding or once the job has closed. */
function DeleteData({ job }: { job: JobSnapshot }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<"idle" | "confirm" | "busy" | "done">(job.title === "Deleted recording" ? "done" : "idle");
  const [err, setErr] = useState<unknown>(null);
  const run = async () => {
    setStep("busy");
    setErr(null);
    try {
      await api(`/v1/jobs/${job.id}/data`, { method: "DELETE" });
      setStep("done");
      await qc.invalidateQueries();
    } catch (e) {
      setErr(e);
      setStep("confirm");
    }
  };
  return (
    <section className="panel p-5" aria-labelledby="data-h">
      <h2 id="data-h" className="text-[16px] font-medium">
        Your data
      </h2>
      {step === "done" ? (
        <p className="text-small text-ink-2 mt-2">
          The recording, its section clips, every transcript and the subtitle files are deleted. Links handed out earlier no longer work. The
          payments above stay on Aevum; they hold amounts, addresses and hashes, not audio or text.
        </p>
      ) : (
        <>
          <p className="text-small text-ink-2 mt-2">
            Delete the recording, its section clips, every worker&apos;s transcript and the subtitle files. Payment receipts stay on Aevum. This
            can&apos;t be undone, so download the subtitles first if you need them.
          </p>
          {job.retentionAt ? (
            <p className="text-small text-ink-2 mt-2">
              Otherwise Cuewright deletes them automatically on {new Date(job.retentionAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}
              {["COMPLETE", "EXPIRED", "CANCELLED", "QUOTED"].includes(job.status) ? "" : ", or once the job closes"}.
            </p>
          ) : null}
          {err ? (
            <div className="mt-3">
              <ErrorNote error={err} />
            </div>
          ) : null}
          {step === "idle" ? (
            <button className="btn btn-secondary h-10 mt-3" onClick={() => setStep("confirm")}>
              Delete recording and subtitles
            </button>
          ) : (
            <div className="flex flex-wrap gap-2 mt-3">
              <button className="btn h-10 border-fail/50 text-fail hover:border-fail" disabled={step === "busy"} onClick={() => void run()}>
                {step === "busy" ? "Deleting…" : "Yes, delete everything"}
              </button>
              <button className="btn btn-secondary h-10" disabled={step === "busy"} onClick={() => setStep("idle")}>
                Keep it
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** One plain sentence: what is happening right now. */
function plainNow(job: JobSnapshot, views: SegmentView[], finished: number, waitingReview: number): string {
  const total = job.segments.length;
  const missing = job.segments.filter((s) => s.state !== "SETTLED").map((s) => s.index + 1);
  switch (job.status) {
    case "COMPLETE":
      return `Subtitles ready. All ${total} sections were transcribed, checked and paid.`;
    case "CANCELLED":
      return `Cancelled with ${finished} of ${total} sections finished. The unused budget went back to your wallet.`;
    case "EXPIRED":
      return `Stopped with ${finished} of ${total} sections finished.${missing.length ? ` Missing: section ${missing.join(", ")}.` : ""}`;
    case "FUNDING_PENDING":
      return "Waiting for Aevum to confirm the budget lock.";
    case "QUOTED":
    case "SIGNING":
      return "Waiting for you to approve the budget in your wallet.";
    case "PAUSED":
      return job.pauseReason === "agent_revoked" ? "You revoked the agent. Nothing new is assigned or paid." : "Paused. Nothing new is assigned.";
  }
  if (waitingReview > 0) return `${waitingReview} ${waitingReview === 1 ? "section waits" : "sections wait"} for your approval below.`;
  const stalled = views.find((v) => v.stalled);
  if (stalled) return `A worker stopped on section ${stalled.segment.index + 1}. It expires unpaid and goes to another worker.`;
  const working = views.filter((v) => v.tone === "work");
  if (working.length) return `Transcribing section ${working.map((v) => v.segment.index + 1).join(", ")} of ${total}. ${finished} finished so far.`;
  if (views.some((v) => v.segment.state === "RETRY_WAIT")) return `Finding a worker for the remaining sections. ${finished} of ${total} finished.`;
  return `${finished} of ${total} sections finished.`;
}

function Tile({ k, v, sub }: { k: string; v: string; sub?: React.ReactNode }) {
  return (
    <div className="panel p-4 min-w-0">
      <dt className="text-[12px] text-ink-3">{k}</dt>
      <dd className="mono text-[17px] sm:text-[22px] leading-7 mt-1 tracking-tight break-words">{v}</dd>
      {sub ? <dd className="text-[12px] mt-1.5">{sub}</dd> : null}
    </div>
  );
}

function Progress({ value }: { value: number }) {
  return (
    <span className="block h-1.5 rounded-full bg-surface overflow-hidden mt-1" role="img" aria-label={`${Math.round(value * 100)}% finished`}>
      <span className="block h-full bg-paid transition-[width] duration-[420ms]" style={{ width: `${Math.round(value * 100)}%` }} />
    </span>
  );
}

interface ReviewItem {
  resultId: string;
  commitment: string;
  segmentIndex: number;
  attempt: number;
  startMs: number;
  endMs: number;
  provider: string;
  amountAtomic: string;
  deadline: string;
  status: "PENDING" | "EXPIRED" | "APPROVED" | "PAID" | "REJECTED" | "EXPIRED_UNPAID";
  textAvailable: boolean;
  cues: { startMs: number; endMs: number; text: string }[];
  audioUrl: string | null;
}

const DECIDED: Record<Exclude<ReviewItem["status"], "PENDING">, { tone: "paid" | "hold" | "fail" | "work"; text: string }> = {
  APPROVED: { tone: "work", text: "Approval submitted. Waiting for the payment to confirm on Aevum." },
  PAID: { tone: "paid", text: "Payment confirmed on Aevum." },
  REJECTED: { tone: "fail", text: "Rejected. Nothing was paid for this version; the section goes to another worker." },
  EXPIRED: { tone: "fail", text: "Time ran out. This version won't be paid; the section goes to another worker." },
  EXPIRED_UNPAID: { tone: "fail", text: "The assignment expired before payment. Nothing was paid; the section goes to another worker." },
};

/**
 * Reviewed jobs: each checked section waits for the owner. A decision names the exact result shown (id and
 * commitment); if a newer version arrived meanwhile, the server refuses and the panel shows the current one.
 */
function ReviewPanel({ jobId, closed }: { jobId: string; closed: boolean }) {
  const q = useQuery({
    queryKey: ["reviews", jobId],
    queryFn: () => api<{ data: ReviewItem[] }>(`/v1/jobs/${jobId}/reviews`).then((r) => r.data),
    refetchInterval: closed ? false : 3000,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const decide = async (r: ReviewItem, decision: "APPROVE" | "REJECT") => {
    if (busy) return;
    setBusy(r.resultId);
    setErr(null);
    try {
      await api(`/v1/jobs/${jobId}/segments/${r.segmentIndex}/review`, {
        method: "POST",
        json: { resultId: r.resultId, commitment: r.commitment, decision },
      });
    } catch (e) {
      setErr(e);
    } finally {
      await q.refetch();
      setBusy(null);
    }
  };
  const items = q.data ?? [];
  if (q.isError && !q.data) {
    return (
      <div className="mt-6">
        <ErrorNote title="We couldn't check for sections waiting for you" message="Anything waiting keeps its time limit, so try again soon." onRetry={() => void q.refetch()} />
      </div>
    );
  }
  if (!items.length) return null;
  const pending = items.filter((r) => r.status === "PENDING").length;
  return (
    <section className="panel p-5 mt-6" aria-labelledby="review-h">
      <p className="eyebrow">Your approval</p>
      <h2 id="review-h" className="text-[18px] font-medium mt-1">
        {pending ? `${pending} ${pending === 1 ? "section waits" : "sections wait"} for you` : "Your recent decisions"}
      </h2>
      <p className="text-small text-ink-2 mt-1">
        You chose to approve each section yourself. Read or listen, then approve to pay this worker for exactly this text, or reject to send the section
        to another worker. Each worker&apos;s assignment lasts 10 minutes from when it started; if it runs out, this version isn&apos;t paid and the
        section is redone.
      </p>
      {err ? (
        <div className="mt-3">
          <ErrorNote error={err} onRetry={() => setErr(null)} retryLabel="Dismiss" />
        </div>
      ) : null}
      <div className="grid md:grid-cols-2 gap-4 mt-4">
        {items.map((r) => {
          const left = Math.max(0, Math.floor((new Date(r.deadline).getTime() - nowMs) / 1000));
          const open = r.status === "PENDING" && left > 15;
          const decided = r.status === "PENDING" ? (left > 15 ? null : DECIDED.EXPIRED) : DECIDED[r.status];
          return (
            <article key={r.resultId} className="well p-4 flex flex-col" aria-label={`Section ${r.segmentIndex + 1}, attempt ${r.attempt}`}>
              <div className="flex items-center justify-between gap-3">
                <p className="text-small font-medium">
                  Section {r.segmentIndex + 1} <span className="mono text-ink-3">{range(r.startMs, r.endMs)}</span>
                </p>
                {r.status === "PENDING" ? (
                  <span className={`mono text-small ${left < 60 ? "text-fail" : "text-hold"}`} aria-label={`${Math.floor(left / 60)} minutes ${left % 60} seconds left`}>
                    {left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left` : "time ran out"}
                  </span>
                ) : null}
              </div>
              <p className="text-[12px] text-ink-3 mt-0.5">
                {r.provider} · attempt {r.attempt} · {tusd8(r.amountAtomic)} if approved
              </p>
              {r.status === "PENDING" && r.audioUrl ? (
                <audio className="w-full mt-3 h-9" controls preload="none" src={`${r.audioUrl}#t=${(r.startMs / 1000).toFixed(2)},${(r.endMs / 1000).toFixed(2)}`}>
                  Your browser can&apos;t play this recording.
                </audio>
              ) : null}
              {r.status === "PENDING" ? (
                <div className="mt-3 flex-1 max-h-[180px] overflow-y-auto text-small leading-6">
                  {r.textAvailable ? (
                    r.cues.length ? r.cues.map((c, i) => <p key={i}>{c.text}</p>) : <p className="text-ink-3">The worker returned no speech for this section.</p>
                  ) : (
                    <p className="text-ink-3">
                      The text couldn&apos;t be loaded, so it can&apos;t be approved yet.{" "}
                      <button className="link" onClick={() => void q.refetch()}>
                        Try again
                      </button>
                    </p>
                  )}
                </div>
              ) : null}
              {decided ? (
                <div className="mt-3">
                  <Status tone={decided.tone} className="!font-normal !text-[13px]">
                    {decided.text}
                  </Status>
                </div>
              ) : (
                <div className="flex gap-2 mt-4">
                  <button className="btn btn-primary h-10" disabled={!open || !r.textAvailable || busy !== null} onClick={() => void decide(r, "APPROVE")}>
                    {busy === r.resultId ? "Saving…" : "Approve and pay"}
                  </button>
                  <button className="btn btn-secondary h-10" disabled={!open || busy !== null} onClick={() => void decide(r, "REJECT")}>
                    Reject
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** The subtitles themselves, or which sections are still missing. */
function ResultsPanel({ job, cuesUrl, finished, views }: { job: JobSnapshot; cuesUrl?: string | undefined; finished: number; views: SegmentView[] }) {
  const hasText = job.artifacts.some((a) => a.type === "JSON" || a.type === "SRT");
  const q = useQuery({
    queryKey: ["cues", job.id, job.artifacts.length],
    queryFn: () => api<{ data: { original: { cues: { startMs: number; endMs: number; text: string }[] } | null } }>(cuesUrl!).then((r) => r.data.original?.cues ?? []),
    enabled: !!cuesUrl && hasText,
    staleTime: 30_000,
  });
  const total = job.segments.length;
  const pending = views.filter((v) => v.segment.state !== "SETTLED");
  return (
    <section className="panel p-5" aria-labelledby="results-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="results-h" className="text-[16px] font-medium">
          Subtitles
        </h2>
        <p className="text-small text-ink-3">
          {finished === total ? "Every section is in." : `${finished} of ${total} sections are in. The file is built when all are paid.`}
        </p>
      </div>
      {q.isError ? (
        <div className="mt-3">
          <ErrorNote title="We couldn't load the subtitles" message="The files are safe. Try again, or download them above." onRetry={() => void q.refetch()} />
        </div>
      ) : null}
      {q.isLoading ? (
        <div className="mt-3">
          <Spinner label="Loading subtitles…" />
        </div>
      ) : null}
      {q.data && q.data.length ? (
        <ol className="mt-3 max-h-[360px] overflow-y-auto divide-y divide-line">
          {q.data.map((c, i) => (
            <li key={i} className="flex gap-4 py-2">
              <span className="mono text-[12px] text-ink-3 w-[92px] shrink-0 pt-0.5">{range(c.startMs, c.endMs)}</span>
              <span className="text-small">{c.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <ul className="mt-3 grid sm:grid-cols-2 gap-2">
          {views.map((v) => (
            <li key={v.segment.index} className="well px-3 py-2.5 flex items-center justify-between gap-3">
              <span className="text-small">
                Section {v.segment.index + 1} <span className="mono text-ink-3 text-[12px]">{range(v.segment.startMs, v.segment.endMs)}</span>
              </span>
              <Status tone={v.tone} className="!text-[12px]">{v.label}</Status>
            </li>
          ))}
        </ul>
      )}
      {pending.length && ["EXPIRED", "CANCELLED"].includes(job.status) ? (
        <p className="text-small text-hold mt-3">{pending.length === 1 ? "Missing: section " : "Missing: sections "}{pending.map((v) => v.segment.index + 1).join(", ")}. Nothing was paid for {pending.length === 1 ? "it" : "them"}.</p>
      ) : null}
    </section>
  );
}

function SpendBar({ acc, cap }: { acc: NonNullable<JobSnapshot["accounting"]>; cap: string }) {
  const total = Math.max(1, Number(acc.funded || cap));
  const parts = [
    { key: "paid", label: "Paid for accepted segments", v: Number(acc.paid), cls: "bg-paid" },
    { key: "reserved", label: "Reserved for active segments", v: Number(acc.reserved), cls: "bg-hold" },
    { key: "refunded", label: "Refunded to your wallet", v: Number(acc.refunded), cls: "bg-ink-3" },
  ];
  const free = Math.max(0, Number(acc.funded) - Number(acc.paid) - Number(acc.reserved) - Number(acc.refunded));
  return (
    <div className="mt-3">
      <div className="flex h-2 rounded-full overflow-hidden bg-surface" role="img" aria-label={`Of ${tusd8(acc.funded)}: ${parts.map((p) => `${p.label} ${tusd8(p.v)}`).join(", ")}, available ${tusd8(free)}`}>
        {parts.map((p) => (p.v > 0 ? <span key={p.key} className={`${p.cls} transition-[width] duration-[420ms]`} style={{ width: `${(p.v / total) * 100}%` }} /> : null))}
      </div>
      <dl className="flex flex-col gap-1.5 mt-3 text-small">
        {parts.map((p) => (
          <div key={p.key} className="flex justify-between gap-3">
            <dt className="text-ink-2">{p.label}</dt>
            <dd className="mono">{tusd8(p.v)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-3">
          <dt className="text-ink-2">Available for remaining work</dt>
          <dd className="mono">{tusd8(free)}</dd>
        </div>
      </dl>
    </div>
  );
}

function DemoBar({ views, demo }: { views: SegmentView[]; demo: DemoControls }) {
  const target = views.find((v) => demo.canInterrupt(v));
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button className="btn btn-secondary h-10" disabled={!target || demo.busy} onClick={() => target && void demo.onInterrupt(target.segment.index)}>
        Pause Cuewright&apos;s test worker
      </button>
      <p className="text-small text-ink-2">
        {target
          ? `Cuewright intentionally pauses its own test worker on ${range(target.segment.startMs, target.segment.endMs)} to show a replacement. Inference and payments are real.`
          : "Available while one of Cuewright's own test workers is transcribing a section."}
      </p>
    </div>
  );
}

function SegmentDrawer({ view, job, onClose }: { view: SegmentView; job: JobSnapshot; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [onClose]);
  const late = job.lateResults.filter((l) => l.segmentIndex === view.segment.index);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-labelledby="drawer-h">
      <button className="absolute inset-0 bg-black/60 backdrop-blur-sm cursor-default" aria-label="Close" onClick={onClose} tabIndex={-1} />
      <div ref={ref} data-lenis-prevent tabIndex={-1} className="absolute right-0 top-0 h-full w-full max-w-[420px] bg-chrome border-l border-line shadow-[-20px_0_60px_rgb(0_0_0/0.6)] p-6 overflow-y-auto outline-none">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow">Segment {view.segment.index + 1}</p>
            <h2 id="drawer-h" className="text-h2 mt-1 mono !text-[22px]">
              {range(view.segment.startMs, view.segment.endMs)}
            </h2>
            <div className="mt-2">
              <Status tone={view.tone}>{view.label}</Status>
            </div>
          </div>
          <button className="btn btn-secondary h-9 px-3" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="text-small text-ink-2 mt-4">Most this segment can cost: <span className="mono text-ink">{tusd8(view.segment.maxAtomic)}</span></p>
        <h3 className="text-small font-medium mt-6 mb-2">Attempts</h3>
        <ol className="flex flex-col gap-3">
          {view.attempts.map((a) => (
            <li key={a.attempt.id} className="panel p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-small font-medium">{a.attempt.provider.name}</span>
                <Status tone={a.tone}>{a.label}</Status>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 mt-3 text-small">
                <dt className="text-ink-2">Attempt</dt>
                <dd className="mono">{a.attempt.nonce}</dd>
                <dt className="text-ink-2">Quoted price</dt>
                <dd className="mono">{tusd8(a.attempt.amountAtomic)}</dd>
                <dt className="text-ink-2">Payout wallet</dt>
                <dd>
                  <Hash value={a.attempt.payout} href={false} label="Payout wallet" />
                </dd>
                <dt className="text-ink-2">Must finish by</dt>
                <dd className="mono">{timeOfDay(new Date(a.attempt.chainDeadline * 1000))}</dd>
                {a.attempt.assignTx ? (
                  <>
                    <dt className="text-ink-2">Assigned</dt>
                    <dd>
                      <Hash value={a.attempt.assignTx} />
                    </dd>
                  </>
                ) : null}
                {a.attempt.settleTx ? (
                  <>
                    <dt className="text-ink-2">Paid</dt>
                    <dd>
                      <Hash value={a.attempt.settleTx} />
                    </dd>
                  </>
                ) : null}
              </dl>
            </li>
          ))}
        </ol>
        {late.length ? (
          <>
            <h3 className="text-small font-medium mt-6 mb-2">Refused late results</h3>
            <ul className="flex flex-col gap-2">
              {late.map((l, i) => (
                <li key={i} className="well p-3 text-small">
                  <Status tone="fail">A late result from {l.provider} was refused. Nothing was paid for it.</Status>
                  <p className="text-ink-2 mt-1">{l.chainCheck}</p>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
