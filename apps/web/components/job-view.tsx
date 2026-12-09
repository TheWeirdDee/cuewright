"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JobEvent, JobSnapshot } from "@/lib/api";
import { jobHeadline, segmentViews, type SegmentView } from "@/lib/segments";
import { range, timeOfDay, tusd8, txUrl } from "@/lib/format";
import { SegmentTimeline } from "./timeline";
import { Hash, Status } from "./ui";
import { AuthorityPanel } from "./authority";

const EVENT_TONE: Record<string, "paid" | "hold" | "fail" | "work" | "idle"> = {
  "segment.settled": "paid",
  "job.completed": "paid",
  "job.funded": "work",
  "assignment.stalled": "hold",
  "demo.interrupt": "hold",
  "segment.review_required": "hold",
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
}: {
  job: JobSnapshot;
  events: JobEvent[];
  peaks: [number, number][];
  demo?: DemoControls;
  downloads?: { srt: string; vtt: string } | null;
  verifyCommand?: string;
  ownerControls?: boolean;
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
  const paid = acc?.paid ?? "0";
  const payments = job.receipts.filter((r) => ["JobFunded", "SegmentSettled", "Refunded"].includes(r.event));
  const hero = job.attempts.find(
    (a) => a.state === "ACCEPTED" && job.attempts.some((b) => b.segmentIndex === a.segmentIndex && Number(b.nonce) < Number(a.nonce) && b.state === "EXPIRED"),
  );
  const done = job.status === "COMPLETE";

  return (
    <div className="mx-auto max-w-[1180px] px-5 py-8">
      {/* Top bar: file, status word, spend */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-line">
        <div className="min-w-0">
          <p className="eyebrow">{job.isDemo ? "Live testnet job" : "Caption job"}</p>
          <h1 className="text-h2 truncate mt-1">{job.title}</h1>
          <div className="mt-2">
            <Status tone={head.tone}>{head.word}</Status>
          </div>
        </div>
        <div className="text-right">
          <p className="eyebrow">Paid for accepted segments</p>
          <p className="text-h2 mono !text-[24px] !leading-[30px] mt-1" aria-live="polite">
            {tusd8(paid)} <span className="text-ink-3 text-body font-sans">of {tusd8(job.capAtomic)}</span>
          </p>
        </div>
      </div>

      {done ? (
        <div className="panel p-5 mt-6 flex flex-wrap items-center justify-between gap-4" role="status">
          <Status tone="paid">
            Your subtitles are ready. {tusd8(acc?.paid)} paid, {tusd8(acc?.refunded)} returned.
          </Status>
          <div className="flex flex-wrap gap-2">
            {downloads ? (
              <>
                <a className="btn btn-primary h-10" href={downloads.srt}>
                  Download SRT
                </a>
                <a className="btn btn-secondary h-10" href={downloads.vtt}>
                  Download VTT
                </a>
              </>
            ) : null}
            <Link className="btn btn-secondary h-10" href={`#payments`}>
              View receipts
            </Link>
            {hero?.settleTx ? (
              <a className="btn btn-secondary h-10" href={txUrl(hero.settleTx)} target="_blank" rel="noreferrer">
                Verify on-chain
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Spend bar */}
      {acc ? <SpendBar acc={acc} cap={job.capAtomic} /> : null}
      {acc ? <AuthorityPanel job={job} ownerControls={ownerControls} /> : null}

      <section className="mt-8" aria-labelledby="segments-h">
        <div className="flex items-baseline justify-between gap-4 mb-3">
          <h2 id="segments-h" className="text-small font-medium">
            Segments
          </h2>
          {job.isDemo ? (
            <p className="text-small text-ink-2">
              demo expiry {job.assignmentTtlSec} s per assignment
            </p>
          ) : null}
        </div>
        <SegmentTimeline views={views} durationMs={job.mediaDurationMs} peaks={peaks} selected={selected} onSelect={setSelected} ttlSec={job.assignmentTtlSec} />
        {demo ? <DemoBar views={views} demo={demo} /> : null}
      </section>

      <div className="grid md:grid-cols-[1fr_1fr] gap-8 mt-10">
        <section aria-labelledby="events-h">
          <h2 id="events-h" className="text-small font-medium mb-3">
            What happened
          </h2>
          <ol className="flex flex-col" aria-live="polite">
            {events.length === 0 ? <li className="text-small text-ink-2">Nothing yet.</li> : null}
            {events.map((e) => (
              <li key={e.seq} className="flex gap-3 py-2.5 border-b border-line last:border-0">
                <span className="mono text-ink-3 w-[66px] shrink-0 pt-0.5">{timeOfDay(e.created_at).slice(0, 8)}</span>
                <div className="min-w-0">
                  <Status tone={EVENT_TONE[e.type] ?? "idle"} className="!font-normal !text-ink">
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

        <section aria-labelledby="payments-h" id="payments">
          <h2 id="payments-h" className="text-small font-medium mb-3">
            Payments on Aevum
          </h2>
          {payments.length === 0 ? <p className="text-small text-ink-2">Receipts appear when the first segment is paid.</p> : null}
          <ul className="flex flex-col">
            {payments.map((r) => (
              <li key={`${r.txHash}-${r.event}-${r.segmentIndex}`} className="flex items-center justify-between gap-3 py-2.5 border-b border-line last:border-0">
                <div className="min-w-0">
                  <p className="text-small">
                    {r.event === "JobFunded"
                      ? "Budget locked in the settlement contract"
                      : r.event === "Refunded"
                        ? "Unused budget returned to the owner"
                        : `${r.provider ?? "Provider"} · segment ${(r.segmentIndex ?? 0) + 1}`}
                  </p>
                  <Hash value={r.txHash} />
                </div>
                <span className={`mono shrink-0 ${r.event === "SegmentSettled" ? "text-paid" : "text-ink-2"}`}>{tusd8(r.amountAtomic)}</span>
              </li>
            ))}
          </ul>
          {verifyCommand ? (
            <div className="well p-4 mt-5">
              <p className="text-small text-ink-2">Re-check this run against the chain without any key:</p>
              <code className="mono block mt-1.5 break-all">{verifyCommand}</code>
            </div>
          ) : null}
        </section>
      </div>

      {selected !== null ? <SegmentDrawer view={views[selected]!} job={job} onClose={() => setSelected(null)} /> : null}
    </div>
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
    <div className="mt-6">
      <div className="flex h-2 rounded-full overflow-hidden bg-surface" role="img" aria-label={`Of ${tusd8(acc.funded)}: ${parts.map((p) => `${p.label} ${tusd8(p.v)}`).join(", ")}, available ${tusd8(free)}`}>
        {parts.map((p) => (p.v > 0 ? <span key={p.key} className={`${p.cls} transition-[width] duration-[420ms]`} style={{ width: `${(p.v / total) * 100}%` }} /> : null))}
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 mt-2 text-small">
        {parts.map((p) => (
          <div key={p.key} className="flex gap-1.5">
            <dt className="text-ink-2">{p.label}</dt>
            <dd className="mono">{tusd8(p.v)}</dd>
          </div>
        ))}
        <div className="flex gap-1.5">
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
        Stall a demo worker
      </button>
      <p className="text-small text-ink-2">
        {target
          ? `Interrupts our own demo worker on ${range(target.segment.startMs, target.segment.endMs)}, on purpose. Inference and payments are real.`
          : "Available while one of our demo workers is transcribing a segment."}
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
      <div ref={ref} tabIndex={-1} className="absolute right-0 top-0 h-full w-full max-w-[420px] bg-chrome border-l border-line shadow-[-20px_0_60px_rgb(0_0_0/0.6)] p-6 overflow-y-auto outline-none">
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
