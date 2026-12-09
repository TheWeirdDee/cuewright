import Link from "next/link";
import type { JobSnapshot } from "@/lib/api";
import { dateLabel, range, shortHash, tusd8, txUrl } from "@/lib/format";
import { serverGet, serverText } from "@/lib/server";
import { HeroFrame } from "@/components/hero-frame";
import { Glyph } from "@/components/ui";

export const revalidate = 30;

interface EvidenceDetail {
  run: { public_id: string; finished_at: string; hero_tx: string | null };
  job: JobSnapshot;
}

const Arrow = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3 7h8M7.5 3.5L11 7l-3.5 3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default async function Home() {
  const latest = await serverGet<{ data: { runId: string } }>("/v1/evidence/latest", 30);
  const detail = latest ? await serverGet<{ data: EvidenceDetail }>(`/v1/evidence/${latest.data.runId}`, 30) : null;
  const srt = latest ? await serverText(`/v1/evidence/${latest.data.runId}/files/srt`, 300) : null;
  const run = detail?.data;

  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-5">
      {/* ---------- Hero ---------- */}
      <HeroFrame watermark="cuewright" className="mt-3">
        <div className="grid lg:grid-cols-[1.15fr_1fr] gap-12 items-center [&>*]:min-w-0 px-6 sm:px-12 pt-16 pb-40 sm:pb-52 lg:py-24 lg:pb-56">
          <div>
            <span className="pill intro" style={{ "--d": "0ms" } as React.CSSProperties}>
              <span className="live-dot" aria-hidden="true" />
              Live on Aevum Testnet
            </span>
            <h1 className="text-display max-sm:text-[46px] mt-6 intro" style={{ "--d": "60ms" } as React.CSSProperties}>
              Pay for subtitles
              <br />
              that arrive.
            </h1>
            <p className="text-[18px] leading-[29px] text-ink-2 mt-6 max-w-[540px] intro" style={{ "--d": "120ms" } as React.CSSProperties}>
              Upload a recording and set a budget. Cuewright hires transcription providers one segment at a time, pays each only when its work passes, and
              replaces any that stall, without paying twice.
            </p>
            <div className="flex flex-wrap gap-3 mt-9 intro" style={{ "--d": "180ms" } as React.CSSProperties}>
              <Link href="/demo" className="btn btn-primary">
                Watch a live run
              </Link>
              <Link href="/app/jobs/new" className="btn btn-secondary">
                Start a job
              </Link>
            </div>
            <ul className="flex flex-wrap gap-x-5 gap-y-2 mt-8 text-[13px] text-ink-3 intro" style={{ "--d": "240ms" } as React.CSSProperties}>
              {["Spending cap you sign", "Paid per accepted segment", "Gasless for you"].map((t) => (
                <li key={t} className="flex items-center gap-2">
                  <span className="w-1 h-1 rounded-full bg-ink-3" aria-hidden="true" />
                  {t}
                </li>
              ))}
            </ul>
          </div>

          {run ? <RunCard run={run} /> : null}
        </div>
      </HeroFrame>

      {/* ---------- How it works ---------- */}
      <section className="mt-28" aria-labelledby="how-h">
        <p className="eyebrow">How it works</p>
        <h2 id="how-h" className="text-[34px] leading-[1.15] tracking-[-0.03em] font-semibold mt-3 max-w-[620px]">
          A budget you approve once. Payments that follow the work.
        </h2>
        <ol className="grid md:grid-cols-3 gap-4 mt-10 [&>*]:min-w-0">
          {STEPS.map((s, i) => (
            <li key={s.title} className="panel card-hover p-6">
              <div className="flex items-center justify-between">
                <span className="mono text-ink-3">0{i + 1}</span>
                <span className="text-copper">{s.icon}</span>
              </div>
              <h3 className="text-[18px] font-medium mt-8 tracking-[-0.01em]">{s.title}</h3>
              <p className="text-small text-ink-2 mt-2">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* ---------- Latest run ---------- */}
      <section className="mt-28" aria-labelledby="latest-h">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Proof</p>
            <h2 id="latest-h" className="text-[34px] leading-[1.15] tracking-[-0.03em] font-semibold mt-3">
              {run ? `Latest live run, ${dateLabel(run.run.finished_at)}` : "Latest live run"}
            </h2>
          </div>
          {run ? (
            <Link className="arrow-link inline-flex items-center gap-2 text-small text-ink-2 hover:text-ink" href={`/evidence/${run.run.public_id}`}>
              Open the full run <Arrow />
            </Link>
          ) : null}
        </div>

        {run ? (
          <>
            <div className="grid lg:grid-cols-[0.85fr_1.15fr] gap-4 mt-8 [&>*]:min-w-0">
              <div className="panel p-5 h-[380px] flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <p className="mono text-ink-2">{run.job.title.replace(/\.[^.]+$/, "")}.srt</p>
                  <span className="pill h-7 text-[12px]">Delivered</span>
                </div>
                <pre className="mono whitespace-pre-wrap text-ink/90 overflow-auto flex-1 pr-2">{srt ?? "Subtitle file unavailable right now."}</pre>
              </div>
              <div className="panel overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-small min-w-[520px] [&_td]:whitespace-nowrap">
                    <caption className="sr-only">Payments in the latest live run</caption>
                    <thead className="text-ink-3 border-b border-line">
                      <tr>
                        <th scope="col" className="text-left font-medium px-5 py-3">Provider</th>
                        <th scope="col" className="text-left font-medium px-5 py-3">Segment</th>
                        <th scope="col" className="text-right font-medium px-5 py-3">Amount</th>
                        <th scope="col" className="text-left font-medium px-5 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedAttempts(run.job).map((a) => {
                        const seg = run.job.segments[a.segmentIndex]!;
                        return (
                          <tr key={a.id} className="border-t border-line/70 hover:bg-white/[0.02] transition-colors">
                            <td className="px-5 py-3">{a.provider.name}</td>
                            <td className="px-5 py-3 mono text-ink-2">{range(seg.startMs, seg.endMs)}</td>
                            <td className="px-5 py-3 mono text-right">{a.state === "ACCEPTED" ? tusd8(a.amountAtomic) : "0.000 tUSD8"}</td>
                            <td className="px-5 py-3">
                              {a.state === "ACCEPTED" && a.settleTx ? (
                                <a className="inline-flex items-center gap-1.5 text-paid hover:underline" href={txUrl(a.settleTx)} target="_blank" rel="noreferrer" title={a.settleTx}>
                                  <Glyph tone="paid" /> Paid {shortHash(a.settleTx)}
                                </a>
                              ) : a.state === "EXPIRED" ? (
                                <span className="inline-flex items-center gap-1.5 text-fail">
                                  <Glyph tone="fail" /> Stalled, not paid
                                </span>
                              ) : (
                                <span className="text-ink-2">{a.state.toLowerCase()}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="grid grid-cols-2 border-t border-line">
                  <div className="px-5 py-4">
                    <p className="eyebrow">Paid to providers</p>
                    <p className="mono text-[15px] mt-1">{tusd8(run.job.accounting?.paid)}</p>
                  </div>
                  <div className="px-5 py-4 border-l border-line">
                    <p className="eyebrow">Returned to owner</p>
                    <p className="mono text-[15px] mt-1">{tusd8(run.job.accounting?.refunded)}</p>
                  </div>
                </div>
              </div>
            </div>
            {run.job.source ? (
              <p className="text-[13px] text-ink-3 mt-3">
                Recording: {run.job.source.attribution} ({run.job.source.license}).
              </p>
            ) : null}
          </>
        ) : (
          <div className="panel p-8 mt-8">
            <p className="text-ink-2">No measured runs published yet. Start one from the live demo.</p>
          </div>
        )}
      </section>

      {/* ---------- Guard rails ---------- */}
      <section className="mt-28" aria-labelledby="rails-h">
        <p className="eyebrow">Controls</p>
        <h2 id="rails-h" className="text-[34px] leading-[1.15] tracking-[-0.03em] font-semibold mt-3 max-w-[620px]">
          The agent spends inside limits you signed. Nothing more.
        </h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-px mt-10 rounded-[18px] overflow-hidden border border-line bg-line">
          {RAILS.map((r) => (
            <div key={r.title} className="bg-canvas p-6 hover:bg-chrome transition-colors duration-200">
              <h3 className="font-medium tracking-[-0.01em]">{r.title}</h3>
              <p className="text-small text-ink-2 mt-2">{r.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ---------- CTA ---------- */}
      <section className="mt-28">
        <HeroFrame className="px-6 sm:px-12 py-16 text-center">
          <h2 className="text-h1 max-sm:text-[34px]">See a provider stall, and the money not move.</h2>
          <p className="text-ink-2 mt-4 max-w-[560px] mx-auto">
            Run the demo on Aevum Testnet. Stall a worker mid-job and watch the replacement get paid while the stalled attempt gets nothing.
          </p>
          <div className="flex flex-wrap justify-center gap-3 mt-8">
            <Link href="/demo" className="btn btn-primary">
              Run a live job
            </Link>
            <Link href="/evidence" className="btn btn-secondary">
              Browse evidence
            </Link>
          </div>
        </HeroFrame>
      </section>
    </div>
  );
}

function sortedAttempts(job: JobSnapshot) {
  return job.attempts.slice().sort((a, b) => a.segmentIndex - b.segmentIndex || Number(a.nonce) - Number(b.nonce));
}

/** Hero side card: the real latest run, segment by segment. */
function RunCard({ run }: { run: EvidenceDetail }) {
  const job = run.job;
  return (
    <div className="panel p-5 sm:p-6 intro backdrop-blur" style={{ "--d": "300ms" } as React.CSSProperties}>
      <div className="flex items-center justify-between gap-3">
        <p className="eyebrow">Latest live run</p>
        <span className="mono text-[12px] text-ink-3">{dateLabel(run.run.finished_at)}</span>
      </div>
      <p className="mt-2 font-medium truncate">{job.title}</p>

      <div className="mt-5 grid gap-2.5" role="list" aria-label="Segments">
        {job.segments.map((s, i) => {
          const tries = job.attempts.filter((a) => a.segmentIndex === s.index).sort((a, b) => Number(a.nonce) - Number(b.nonce));
          const paid = tries.find((a) => a.state === "ACCEPTED");
          const stalled = tries.filter((a) => a.state === "EXPIRED");
          return (
            <div key={s.index} role="listitem" className="intro" style={{ "--d": `${380 + i * 70}ms` } as React.CSSProperties}>
              <div className="flex flex-wrap items-center justify-between gap-x-3 text-[12px] mb-1">
                <span className="mono text-ink-3">{range(s.startMs, s.endMs)}</span>
                <span className={paid ? "text-paid" : "text-ink-3"}>
                  {stalled.length ? <span className="text-fail line-through decoration-fail/60 mr-2">{stalled[0]!.provider.name}</span> : null}
                  {paid ? `${paid.provider.name} · ${tusd8(paid.amountAtomic)}` : s.state.toLowerCase()}
                </span>
              </div>
              <div className="h-2 rounded-full bg-white/[0.04] overflow-hidden">
                <div
                  className={`h-full rounded-full ${paid ? "bg-paid/80" : "bg-ink-3/40"}`}
                  style={{ width: paid ? "100%" : stalled.length ? "35%" : "12%" }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-2 gap-3 mt-6">
        <div className="well p-3">
          <p className="eyebrow">Paid</p>
          <p className="mono mt-1">{tusd8(job.accounting?.paid)}</p>
        </div>
        <div className="well p-3">
          <p className="eyebrow">Returned</p>
          <p className="mono mt-1">{tusd8(job.accounting?.refunded)}</p>
        </div>
      </div>
      {run.run.hero_tx ? (
        <a
          href={txUrl(run.run.hero_tx)}
          target="_blank"
          rel="noreferrer"
          className="arrow-link mt-4 flex items-center justify-between gap-3 rounded-xl border border-copper/30 bg-copper/[0.06] px-3.5 py-2.5 text-small hover:border-copper/60 transition-colors"
        >
          <span>
            <span className="text-copper">Replacement payment</span> <span className="mono text-ink-2">{shortHash(run.run.hero_tx)}</span>
          </span>
          <Arrow />
        </a>
      ) : null}
    </div>
  );
}

const icon = (d: string) => (
  <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <path d={d} stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const STEPS = [
  {
    title: "Upload and set a cap",
    body: "Pick a recording and the most you'll spend. You sign once: the cap, the deadline and which providers may be paid.",
    icon: icon("M10 13V3M6 7l4-4 4 4M4 13v3h12v-3"),
  },
  {
    title: "Providers work segment by segment",
    body: "The agent splits the audio, takes signed quotes, and assigns each segment with a deadline. A verifier checks every result.",
    icon: icon("M3 10h3l2-5 4 10 2-5h3"),
  },
  {
    title: "Paid on acceptance, refunded on close",
    body: "Each accepted segment pays its provider from escrow. A stalled one is reassigned, never paid twice. The rest comes back to you.",
    icon: icon("M4 10.5l3.5 3.5L16 6"),
  },
];

const RAILS = [
  { title: "Signed spending cap", body: "Your mandate fixes the total budget, the most any one segment can cost, and when it ends." },
  { title: "Escrow, not a wallet drain", body: "Funds sit in the settlement contract and move only when a segment is accepted." },
  { title: "Approved providers only", body: "Payments can go only to providers in the set you approved, checked on-chain." },
  { title: "No double payment", body: "Each attempt carries a nonce. An expired attempt can never be settled, even if its result arrives late." },
  { title: "Unused budget returns", body: "When the job closes, everything not paid out is refunded to the owner in the same transaction." },
  { title: "Every step on-chain", body: "Funding, assignments, payments, expiries and refunds are contract events anyone can re-check." },
];
