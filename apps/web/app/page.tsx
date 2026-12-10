import Link from "next/link";
import type { JobEvent, JobSnapshot, Receipt } from "@/lib/api";
import { clock, dateLabel, range, shortHash, tusd8, txUrl } from "@/lib/format";
import { serverGet, serverText } from "@/lib/server";
import { HeroFrame } from "@/components/hero-frame";
import { Reveal } from "@/components/reveal";
import { Marquee } from "@/components/marquee";
import { Accordion } from "@/components/accordion";
import { SiteOrigin } from "@/components/site-origin";

export const revalidate = 30;

interface EvidenceDetail {
  run: { public_id: string; started_at: string; finished_at: string; hero_tx: string | null };
  job: JobSnapshot;
  events: JobEvent[];
}

type CSS = React.CSSProperties;

const Arrow = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3 7h8M7.5 3.5L11 7l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const H2 = ({ id, children, className = "" }: { id: string; children: React.ReactNode; className?: string }) => (
  <h2 id={id} className={`text-[28px] sm:text-[36px] leading-[1.12] tracking-[-0.035em] font-semibold text-balance ${className}`}>
    {children}
  </h2>
);

export default async function Home() {
  const latest = await serverGet<{ data: { runId: string } }>("/v1/evidence/latest", 30);
  const detail = latest ? await serverGet<{ data: EvidenceDetail }>(`/v1/evidence/${latest.data.runId}`, 30) : null;
  const srt = latest ? await serverText(`/v1/evidence/${latest.data.runId}/files/srt`, 300) : null;
  const run = detail?.data ?? null;
  const runHref = run ? `/evidence/${run.run.public_id}` : "/evidence";
  const recovery = run ? recoverySteps(run) : null;

  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-5">
      {/* 2. Hero */}
      <HeroFrame watermark="cuewright" className="mt-3">
        <div className="relative px-5 sm:px-12 pt-14 sm:pt-20 pb-28 sm:pb-40 lg:pb-48 text-center flex flex-col items-center">
          <span className="pill intro" style={{ "--d": "0ms" } as CSS}>
            <span className="live-dot" aria-hidden="true" />
            Live on Aevum Testnet
          </span>
          <h1 className="text-display max-sm:text-[44px] mt-6 intro max-w-[900px]" style={{ "--d": "40ms" } as CSS}>
            Turn a recording into subtitles.
          </h1>
          <p className="text-[17px] sm:text-[18px] leading-[28px] text-ink-2 mt-5 max-w-[600px] intro" style={{ "--d": "100ms" } as CSS}>
            Upload audio or video, set the most you&apos;ll spend, and get SRT and VTT files back. Each short section is transcribed by a worker who is
            paid only when that section passes a check. If a worker stalls, another takes over and the stalled one is never paid.
          </p>
          <div className="flex flex-wrap justify-center gap-3 mt-8 intro" style={{ "--d": "160ms" } as CSS}>
            <Link href="/app/jobs/new" className="btn btn-primary">
              Upload a recording
            </Link>
            <Link href="/demo" className="btn btn-secondary">
              Run the live demo
            </Link>
          </div>
          <p className="text-[13px] text-ink-3 mt-3 intro" style={{ "--d": "190ms" } as CSS}>
            Uploading needs an Aevum Testnet wallet and test tUSD8. The demo needs no wallet.
          </p>
          {run ? (
            <Link
              href="#result"
              className="arrow-link mt-8 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[13px] text-ink-3 hover:text-ink-2 transition-colors intro"
              style={{ "--d": "220ms" } as CSS}
            >
              <span>
                Latest run, {dateLabel(run.run.finished_at)}: {run.job.segments.length} of {run.job.segments.length} segments delivered,{" "}
                <span className="whitespace-nowrap">
                  {tusd8(run.job.accounting?.paid)} paid <Arrow />
                </span>
              </span>
            </Link>
          ) : null}
        </div>
      </HeroFrame>

      {/* 3. The finished result */}
      <section id="result" className="mt-16 md:mt-20 scroll-mt-24" aria-labelledby="result-h">
        <Reveal className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <p className="eyebrow flex items-center gap-2">
              {run ? (
                <>
                  <span className="live-dot" aria-hidden="true" /> Latest live run · {dateLabel(run.run.finished_at)}
                </>
              ) : (
                "Latest live run"
              )}
            </p>
            <H2 id="result-h" className="mt-3">
              The finished result
            </H2>
          </div>
          {run ? (
            <div className="flex flex-wrap items-center gap-2">
              {srt ? (
                <a className="btn btn-secondary h-10" href={`/v1/evidence/${run.run.public_id}/files/srt?download=1`} download>
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M8 2v8M4.5 6.5L8 10l3.5-3.5M3 13h10" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  Download SRT
                </a>
              ) : null}
              {run.run.hero_tx ? (
                <a
                  className="arrow-link btn h-10 border-copper/35 bg-copper/[0.07] text-ink hover:border-copper/70"
                  href={txUrl(run.run.hero_tx)}
                  target="_blank"
                  rel="noreferrer"
                  title={run.run.hero_tx}
                >
                  <span className="text-copper">Replacement payment</span>
                  <span className="mono text-ink-2 max-[400px]:hidden">{shortHash(run.run.hero_tx)}</span>
                  <Arrow />
                </a>
              ) : null}
            </div>
          ) : null}
        </Reveal>

        {run ? (
          <div className="grid lg:grid-cols-2 gap-4 mt-7 [&>*]:min-w-0">
            <Reveal className="panel flex flex-col h-[360px] sm:h-[440px]">
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-line">
                <p className="mono text-ink-2 truncate">{run.job.title.replace(/\.[^.]+$/, "")}.srt</p>
                <span className="pill h-7 text-[12px] shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-paid" aria-hidden="true" /> Delivered
                </span>
              </div>
              <pre data-lenis-prevent className="mono whitespace-pre-wrap break-words text-ink/90 overflow-auto flex-1 px-5 py-4">
                {srt ?? "The subtitle file can't be loaded right now. The receipts beside it are still on-chain."}
              </pre>
            </Reveal>

            <Reveal className="panel flex flex-col sm:h-[440px]" delay={80}>
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-line">
                <p className="text-small font-medium">On-chain receipts</p>
                <span className="text-[12px] text-ink-3">Aevum Testnet</span>
              </div>
              <ul data-lenis-prevent className="flex-1 overflow-auto divide-y divide-line/70">
                {run.job.receipts
                  .filter((r) => r.event !== "SegmentAssigned" && r.event !== "JobClosed")
                  .map((r) => (
                    <ReceiptRow key={`${r.txHash}-${r.event}-${r.segmentIndex}`} r={r} job={run.job} />
                  ))}
              </ul>
              <div className="grid grid-cols-2 border-t border-line">
                <div className="px-5 py-3.5">
                  <p className="eyebrow">Paid to workers</p>
                  <p className="mono text-[15px] mt-1 text-paid">{tusd8(run.job.accounting?.paid)}</p>
                </div>
                <div className="px-5 py-3.5 border-l border-line">
                  <p className="eyebrow">Returned to buyer</p>
                  <p className="mono text-[15px] mt-1">{tusd8(run.job.accounting?.refunded)}</p>
                </div>
              </div>
            </Reveal>
          </div>
        ) : (
          <Reveal className="panel p-8 mt-7">
            <p className="text-ink-2">No live run has finished yet, so there is nothing to show here. Start one and it will appear with its receipts.</p>
            <Link href="/demo" className="btn btn-secondary mt-5">
              Run the live demo
            </Link>
          </Reveal>
        )}
        {run?.job.source ? (
          <p className="text-[12px] text-ink-3 mt-3">
            Recording: {run.job.source.attribution} ({run.job.source.license}).
          </p>
        ) : null}
      </section>

      {/* 4. Problem */}
      <section className="mt-16 md:mt-20" aria-labelledby="problem-h">
        <Reveal className="grid md:grid-cols-[1.1fr_1fr] gap-6 md:gap-12 items-start border-t border-line pt-10 md:pt-12">
          <div>
            <p className="eyebrow">The problem</p>
            <H2 id="problem-h" className="mt-3">
              One stalled segment can hold up the whole subtitle file.
            </H2>
          </div>
          <p className="text-ink-2 text-[17px] leading-[28px] md:pt-8">
            Today the buyer splits the recording, hands pieces to different transcribers, and waits. When one stops answering, they have to notice,
            find someone else, and work out who gets paid for what. Pay up front and you may pay for work that never comes. Pay at the end and every
            finished piece waits on the slowest one.
          </p>
        </Reveal>
      </section>

      {/* 5. How it works */}
      <section className="mt-16 md:mt-20" aria-labelledby="how-h">
        <Reveal>
          <p className="eyebrow">How it works</p>
          <H2 id="how-h" className="mt-3 max-w-[640px]">
            Three steps. No gas to start.
          </H2>
        </Reveal>
        <ol className="grid md:grid-cols-3 gap-4 mt-8 [&>*]:min-w-0">
          {STEPS.map((s, i) => (
            <Reveal as="li" key={s.title} delay={i * 90} className="panel card-hover p-6 flex flex-col">
              <div className="flex items-center justify-between">
                <span className="mono text-ink-3">0{i + 1}</span>
                <span className="text-copper">{s.icon}</span>
              </div>
              <h3 className="text-[18px] font-medium mt-6 tracking-[-0.01em]">{s.title}</h3>
              <p className="text-small text-ink-2 mt-2">{s.body}</p>
            </Reveal>
          ))}
        </ol>
      </section>

      {/* 6. What happens when a worker stalls */}
      <section className="mt-16 md:mt-20" aria-labelledby="stall-h">
        <div className="grid lg:grid-cols-[0.9fr_1.1fr] gap-8 lg:gap-14 [&>*]:min-w-0 items-start">
          <Reveal className="lg:sticky lg:top-24">
            <p className="eyebrow">Recovery</p>
            <H2 id="stall-h" className="mt-3">
              What happens when a worker stalls
            </H2>
            <p className="text-ink-2 mt-4">
              Each assignment carries a deadline on Aevum. If the worker goes quiet, the assignment expires, the segment goes to another worker, and a
              late answer from the first one is refused. Finished segments stay paid.
            </p>
            {recovery ? (
              <>
                <p className="text-small text-ink-3 mt-4">
                  This is the real record of segment {range(recovery.seg.startMs, recovery.seg.endMs)} from the run on {dateLabel(run!.run.finished_at)}.
                  The interruption is a demo action: Cuewright intentionally pauses its own test worker so the recovery can be watched.
                </p>
                <Link href={runHref} className="arrow-link inline-flex items-center gap-2 mt-5 text-small text-ink hover:text-copper transition-colors">
                  Open this run in Evidence <Arrow />
                </Link>
              </>
            ) : null}
          </Reveal>

          {recovery ? (
            <Reveal as="ol" className="tl grid gap-1 panel p-4 sm:p-6" aria-label="Recovery timeline">
              {recovery.steps.map((s, i) => (
                <li key={`${s.type}-${i}`} className="relative grid grid-cols-[24px_1fr] gap-3 py-2.5" style={{ "--i": i } as CSS}>
                  <span className="relative z-10 mt-1 flex h-[22px] w-[22px] items-center justify-center rounded-full border border-line-2 bg-chrome">
                    <span className={`h-2 w-2 rounded-full ${TONE[s.tone]}`} aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="mono text-ink-3 text-[12px]">+{clock(s.offsetMs)}</span>
                      <span className="font-medium text-[15px]">{s.title}</span>
                      {s.type === "demo.interrupt" ? (
                        <span className="rounded-full border border-hold/40 bg-hold/10 px-2 py-0.5 text-[11px] font-medium text-hold">Demo action</span>
                      ) : null}
                    </div>
                    <p className="text-small text-ink-2 mt-0.5">{s.message}</p>
                    {s.tx ? (
                      <a className="mono text-[12px] text-ink-3 hover:text-copper transition-colors" href={txUrl(s.tx)} target="_blank" rel="noreferrer" title={s.tx}>
                        tx {shortHash(s.tx)} ↗
                      </a>
                    ) : null}
                  </div>
                </li>
              ))}
            </Reveal>
          ) : (
            <Reveal className="panel p-8">
              <p className="text-ink-2">No recovery run has been published yet. When one finishes, its timeline appears here, straight from the record.</p>
            </Reveal>
          )}
        </div>
      </section>

      {/* 7. Who it's for */}
      <section className="mt-16 md:mt-20" aria-labelledby="who-h">
        <Reveal>
          <p className="eyebrow">Who it&apos;s for</p>
          <H2 id="who-h" className="mt-3">
            Built for the people waiting on the file.
          </H2>
        </Reveal>
        <Reveal className="split mt-8">
          <div className="split-card">
            <p className="eyebrow">Media teams</p>
            <h3 className="text-[20px] font-medium tracking-[-0.015em] mt-3">Subtitles without chasing anyone.</h3>
            <p className="text-small text-ink-2 mt-2">
              Upload a recording, approve one budget, and get an SRT. You pay for segments that pass checks, and whatever is left comes back.
            </p>
            <Link href="/app/jobs/new" className="arrow-link mt-auto pt-6 inline-flex items-center gap-2 text-small text-ink hover:text-copper transition-colors">
              Start a job <Arrow />
            </Link>
          </div>
          <span className="split-divider" aria-hidden="true" />
          <div className="split-card">
            <p className="eyebrow">Automation operators</p>
            <h3 className="text-[20px] font-medium tracking-[-0.015em] mt-3">A subtitle step for your pipeline.</h3>
            <p className="text-small text-ink-2 mt-2">
              Create jobs from the API with an idempotency key, poll their state, and fetch the SRT. Spending stays inside the cap the owner signed.
            </p>
            <Link href="/docs" className="arrow-link mt-auto pt-6 inline-flex items-center gap-2 text-small text-ink hover:text-copper transition-colors">
              Read the docs <Arrow />
            </Link>
          </div>
        </Reveal>
        <Reveal className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-ink-3">
          <span>Have a machine that can run speech-to-text?</span>
          <Link href="/provider" className="arrow-link inline-flex items-center gap-1.5 text-ink-2 hover:text-ink transition-colors">
            Run a transcription worker <Arrow />
          </Link>
        </Reveal>
      </section>

      {/* 8. Why Aevum */}
      <section className="mt-16 md:mt-20" aria-labelledby="aevum-h">
        <Reveal className="grid md:grid-cols-[1.1fr_1fr] gap-6 md:gap-12 items-end">
          <div>
            <p className="eyebrow">Why Aevum</p>
            <H2 id="aevum-h" className="mt-3">
              Every accepted segment settles on-chain. You can check each one.
            </H2>
          </div>
          <p className="text-ink-2">
            The budget sits in a settlement contract on Aevum Testnet. Each accepted segment pays its worker in test tUSD8 in its own transaction, a
            stalled assignment can only expire, and the rest is refunded when the job closes. You don&apos;t have to trust our database: the receipts
            are public.
          </p>
        </Reveal>

        {run ? (
          <Reveal className="mt-8 -mx-3 sm:mx-0">
            <Marquee label={`On-chain receipts from run ${run.run.public_id}`} seconds={70} items={run.job.receipts.map((r) => <ReceiptChip key={r.txHash + r.event} r={r} job={run.job} />)} />
          </Reveal>
        ) : null}

        <div className="grid sm:grid-cols-3 gap-4 mt-6 [&>*]:min-w-0">
          {FACTS.map((f, i) => (
            <Reveal key={f.title} delay={i * 80} className="well p-5">
              <h3 className="font-medium text-[15px]">{f.title}</h3>
              <p className="text-small text-ink-2 mt-1.5">{f.body}</p>
            </Reveal>
          ))}
        </div>
        {run ? (
          <Reveal className="well mt-4 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
            <div className="min-w-0">
              <p className="text-small text-ink-2">Re-check this run against the chain yourself:</p>
              <code className="mono block mt-1.5 text-ink overflow-x-auto whitespace-nowrap" data-lenis-prevent>
                make judge-verify RUN_ID={run.run.public_id} CUEWRIGHT_URL=<SiteOrigin />
              </code>
            </div>
            <Link href="/docs#verify" className="arrow-link inline-flex shrink-0 items-center gap-2 text-small text-ink-2 hover:text-ink transition-colors">
              How it works <Arrow />
            </Link>
          </Reveal>
        ) : null}
      </section>

      {/* Questions */}
      <section className="mt-16 md:mt-20 overflow-x-clip py-2" aria-labelledby="faq-h">
        <div className="mx-auto max-w-[820px]">
          <Reveal className="text-center">
            <p className="eyebrow">Questions</p>
            <H2 id="faq-h" className="mt-3">
              Before you start a job
            </H2>
          </Reveal>
          <Reveal className="mt-8">
            <Accordion items={FAQ(run?.run.public_id)} />
          </Reveal>
        </div>
      </section>

      {/* 9. Final CTA */}
      <section className="mt-16 md:mt-20">
        <Reveal>
          <HeroFrame className="px-5 sm:px-12 py-14 sm:py-16 text-center">
            <h2 className="text-h1 max-sm:text-[32px] text-balance">Get subtitles you only pay for when they arrive.</h2>
            <p className="text-ink-2 mt-4 max-w-[540px] mx-auto">Set a budget, approve it in your wallet, and download the SRT with a receipt for every payment.</p>
            <div className="flex flex-wrap justify-center gap-3 mt-8">
              <Link href="/app/jobs/new" className="btn btn-primary">
                Start a job
              </Link>
              <Link href={runHref} className="btn btn-secondary">
                Open the latest finished run
              </Link>
            </div>
          </HeroFrame>
        </Reveal>
      </section>
    </div>
  );
}

/* ---------------- data shaping (all from the published run record) ---------------- */

const TL_TITLES: Record<string, string> = {
  "assignment.assigned": "Assigned",
  "demo.interrupt": "Worker told to stop answering",
  "assignment.stalled": "Stall detected",
  "assignment.expired": "Assignment expired on Aevum",
  "result.late_refused": "Late result refused",
  "assignment.replaced": "Reassigned",
  "segment.accepted": "Result accepted",
  "segment.settled": "Paid",
};
const TL_TONE: Record<string, "idle" | "hold" | "fail" | "paid"> = {
  "assignment.assigned": "idle",
  "demo.interrupt": "hold",
  "assignment.stalled": "hold",
  "assignment.expired": "fail",
  "result.late_refused": "fail",
  "assignment.replaced": "idle",
  "segment.accepted": "paid",
  "segment.settled": "paid",
};
const TONE = { idle: "bg-ink-3", hold: "bg-hold", fail: "bg-fail", paid: "bg-paid" } as const;

function recoverySteps(run: EvidenceDetail) {
  const interrupt = run.events?.find((e) => e.type === "demo.interrupt" && run.events.some((x) => x.type === "assignment.replaced" && x.segment_idx === e.segment_idx));
  if (!interrupt || interrupt.segment_idx === null) return null;
  const idx = interrupt.segment_idx;
  const seg = run.job.segments.find((s) => s.index === idx);
  if (!seg) return null;
  const evs = run.events.filter((e) => e.segment_idx === idx && e.type in TL_TITLES);
  const first = evs.findIndex((e) => e.type === "assignment.assigned" && e.attempt_nonce === interrupt.attempt_nonce);
  const list = first >= 0 ? evs.slice(first) : evs;
  if (!list.length) return null;
  const t0 = new Date(list[0]!.created_at).getTime();
  return {
    seg,
    steps: list.map((e) => ({
      type: e.type,
      title: TL_TITLES[e.type]!,
      tone: TL_TONE[e.type]!,
      message: e.message,
      tx: e.tx_hash,
      offsetMs: new Date(e.created_at).getTime() - t0,
    })),
  };
}

function receiptLabel(r: Receipt, job: JobSnapshot) {
  const seg = r.segmentIndex !== null ? job.segments.find((s) => s.index === r.segmentIndex) : undefined;
  const where = seg ? range(seg.startMs, seg.endMs) : null;
  switch (r.event) {
    case "JobFunded":
      return { title: "Budget funded", where, amount: tusd8(r.amountAtomic), tone: "idle" as const };
    case "SegmentAssigned":
      return { title: `Assigned to ${r.provider ?? "worker"}`, where, amount: `up to ${tusd8(r.amountAtomic)}`, tone: "idle" as const };
    case "SegmentSettled":
      return { title: `Paid ${r.provider ?? "worker"}`, where, amount: tusd8(r.amountAtomic), tone: "paid" as const };
    case "AssignmentReleased":
      return { title: "Stalled assignment expired, not paid", where, amount: tusd8(0), tone: "fail" as const };
    case "Refunded":
      return { title: "Unused budget returned", where, amount: tusd8(r.amountAtomic), tone: "idle" as const };
    case "JobClosed":
      return { title: "Job closed", where, amount: null, tone: "idle" as const };
    default:
      return { title: r.event, where, amount: r.amountAtomic ? tusd8(r.amountAtomic) : null, tone: "idle" as const };
  }
}

function ReceiptRow({ r, job }: { r: Receipt; job: JobSnapshot }) {
  const l = receiptLabel(r, job);
  return (
    <li className="px-5 py-3 flex items-start justify-between gap-4 hover:bg-white/[0.02] transition-colors">
      <div className="min-w-0 flex items-start gap-2.5">
        <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${TONE[l.tone]}`} aria-hidden="true" />
        <div className="min-w-0">
          <p className={`text-small ${l.tone === "fail" ? "text-fail" : ""}`}>{l.title}</p>
          <a className="mono text-[12px] text-ink-3 hover:text-copper transition-colors" href={txUrl(r.txHash)} target="_blank" rel="noreferrer" title={r.txHash}>
            {l.where ? `${l.where} · ` : ""}
            {shortHash(r.txHash)} ↗
          </a>
        </div>
      </div>
      {l.amount ? <span className={`mono text-[13px] shrink-0 ${l.tone === "paid" ? "text-paid" : "text-ink-2"}`}>{l.amount}</span> : null}
    </li>
  );
}

function ReceiptChip({ r, job }: { r: Receipt; job: JobSnapshot }) {
  const l = receiptLabel(r, job);
  return (
    <a
      href={txUrl(r.txHash)}
      target="_blank"
      rel="noreferrer"
      className="well block w-[260px] sm:w-[280px] p-4 hover:border-line-2 transition-colors"
      title={r.txHash}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="mono text-[11px] text-ink-3">{r.event}</span>
        <span className="mono text-[11px] text-ink-3">#{r.block}</span>
      </div>
      <p className={`mt-2 text-small font-medium truncate ${l.tone === "fail" ? "text-fail" : ""}`}>{l.title}</p>
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="mono text-[12px] text-ink-3">{l.where ?? shortHash(r.txHash)}</span>
        {l.amount ? <span className={`mono text-[12px] ${l.tone === "paid" ? "text-paid" : "text-ink-2"}`}>{l.amount}</span> : null}
      </div>
    </a>
  );
}

/* ---------------- copy ---------------- */

const icon = (d: string) => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <path d={d} stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const STEPS = [
  {
    title: "Upload",
    body: "Add a recording, or pick one of the openly licensed samples. Cuewright splits it into short segments and prices each one.",
    icon: icon("M10 13V3M6 7l4-4 4 4M4 13v3h12v-3"),
  },
  {
    title: "Set a budget",
    body: "Choose the most you'll spend and a deadline, then approve it in your wallet. Workers can only be paid inside that cap.",
    icon: icon("M4 6h12v9H4zM4 9h12M7 12.5h2"),
  },
  {
    title: "Get your SRT and the receipts",
    body: "Each accepted segment is paid as it passes. When the file is done you download the SRT and every payment links to its transaction.",
    icon: icon("M4 10.5l3.5 3.5L16 6"),
  },
];

const FACTS = [
  { title: "A cap you sign", body: "The contract holds the total budget and the most any one segment can cost." },
  { title: "No double payment", body: "Each attempt has a nonce. An expired one can never be settled, even if its result arrives late." },
  { title: "No gas to start a job", body: "You sign, and Cuewright's relayer pays to start and run the job. You only need tQDAY to cancel a job or revoke the agent." },
];

const FAQ = (runId?: string) => [
  {
    q: "Is any real money involved?",
    a: <p>No. Everything runs on Aevum Testnet with test tUSD8, which has no value. Nothing here touches mainnet.</p>,
  },
  {
    q: "What do I pay if a worker stalls?",
    a: (
      <p>
        Nothing for the stalled attempt. Its assignment expires on-chain, the reserved amount is freed, and the segment is paid only once, to the
        worker whose result passes. Anything left in the budget is refunded when the job closes.
      </p>
    ),
  },
  {
    q: "Which wallets work?",
    a: (
      <p>
        Any browser wallet that can add a custom EVM network, such as MetaMask, Rabby or Coinbase Wallet. Phantom does not support Aevum Testnet.
        You can also run the live demo without a wallet.
      </p>
    ),
  },
  {
    q: "How do I check a run myself?",
    a: (
      <p>
        Every receipt links to the Aevum explorer. To re-check a whole run against the chain, clone the repository and run{" "}
        <code className="mono text-ink break-all">
          make judge-verify RUN_ID={runId ?? "<runId>"} CUEWRIGHT_URL=<SiteOrigin />
        </code>. It reads the contract&apos;s events directly and compares
        them with what the site reports.
      </p>
    ),
  },
  {
    q: "Can I earn by transcribing?",
    a: (
      <p>
        Yes. Run the open-source worker on your own machine, register it, and it will quote for segments and get paid in test tUSD8 for each one
        that passes. See{" "}
        <Link href="/provider" className="link">
          Run a transcription worker
        </Link>
        .
      </p>
    ),
  },
];
