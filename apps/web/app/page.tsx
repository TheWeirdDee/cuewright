import Link from "next/link";
import type { JobSnapshot } from "@/lib/api";
import { dateLabel, range, shortHash, tusd8, txUrl } from "@/lib/format";
import { serverGet, serverText } from "@/lib/server";

export const revalidate = 30;

interface EvidenceDetail {
  run: { public_id: string; finished_at: string; hero_tx: string | null };
  job: JobSnapshot;
}

export default async function Home() {
  const latest = await serverGet<{ data: { runId: string } }>("/v1/evidence/latest", 30);
  const detail = latest ? await serverGet<{ data: EvidenceDetail }>(`/v1/evidence/${latest.data.runId}`, 30) : null;
  const srt = latest ? await serverText(`/v1/evidence/${latest.data.runId}/files/srt`, 300) : null;
  const run = detail?.data;

  return (
    <div className="mx-auto max-w-[1120px] px-5">
      <section className="pt-20 max-sm:pt-12">
        <h1 className="text-display max-sm:text-[40px] max-sm:leading-[44px] max-w-[760px]">Pay for subtitles that arrive.</h1>
        <p className="text-[18px] leading-[28px] text-ink-2 mt-5 max-w-[620px]">
          Upload a recording and set a budget. Cuewright hires transcription providers one segment at a time, pays each when its work passes, and replaces any
          that stall.
        </p>
        <div className="flex flex-wrap gap-3 mt-8">
          <Link href="/app/jobs/new" className="btn btn-primary">
            Start a job
          </Link>
          <Link href="/demo" className="btn btn-secondary">
            Watch a live run
          </Link>
        </div>
      </section>

      <section className="mt-16" aria-labelledby="latest-h">
        {run ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h2 id="latest-h" className="text-small font-medium">
                Latest live run, {dateLabel(run.run.finished_at)}
              </h2>
              <Link className="link text-small" href={`/evidence/${run.run.public_id}`}>
                Open the run
              </Link>
            </div>
            <div className="grid md:grid-cols-[1fr_1fr] gap-4">
              <div className="well p-4 h-[340px] overflow-auto">
                <p className="eyebrow mb-2">{run.job.title.replace(/\.[^.]+$/, "")}.srt</p>
                <pre className="mono whitespace-pre-wrap text-ink">{srt ?? "Subtitle file unavailable right now."}</pre>
              </div>
              <div className="panel overflow-hidden">
                <table className="w-full text-small">
                  <caption className="sr-only">Payments in the latest live run</caption>
                  <thead className="bg-surface text-ink-2">
                    <tr>
                      <th scope="col" className="text-left font-medium px-4 py-2.5">Provider</th>
                      <th scope="col" className="text-left font-medium px-4 py-2.5">Segment</th>
                      <th scope="col" className="text-right font-medium px-4 py-2.5">Amount</th>
                      <th scope="col" className="text-left font-medium px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {run.job.attempts
                      .slice()
                      .sort((a, b) => a.segmentIndex - b.segmentIndex || Number(a.nonce) - Number(b.nonce))
                      .map((a) => {
                        const seg = run.job.segments[a.segmentIndex]!;
                        return (
                          <tr key={a.id} className="border-t border-line">
                            <td className="px-4 py-2.5">{a.provider.name}</td>
                            <td className="px-4 py-2.5 mono">{range(seg.startMs, seg.endMs)}</td>
                            <td className="px-4 py-2.5 mono text-right">{a.state === "ACCEPTED" ? tusd8(a.amountAtomic) : "0.000 tUSD8"}</td>
                            <td className="px-4 py-2.5">
                              {a.state === "ACCEPTED" && a.settleTx ? (
                                <a className="link" href={txUrl(a.settleTx)} target="_blank" rel="noreferrer" title={a.settleTx}>
                                  Paid {shortHash(a.settleTx)}
                                </a>
                              ) : a.state === "EXPIRED" ? (
                                <span className="text-fail">Stalled, not paid</span>
                              ) : (
                                <span className="text-ink-2">{a.state.toLowerCase()}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    <tr className="border-t border-line bg-surface">
                      <td className="px-4 py-2.5 font-medium" colSpan={2}>
                        Paid · returned
                      </td>
                      <td className="px-4 py-2.5 mono text-right" colSpan={2}>
                        {tusd8(run.job.accounting?.paid)} · {tusd8(run.job.accounting?.refunded)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            {run.job.source ? (
              <p className="text-small text-ink-3 mt-2">
                Recording: {run.job.source.attribution} ({run.job.source.license}).
              </p>
            ) : null}
          </>
        ) : (
          <div className="well p-6">
            <h2 id="latest-h" className="text-small font-medium">
              Latest live run
            </h2>
            <p className="text-small text-ink-2 mt-1">No measured runs published yet.</p>
          </div>
        )}
      </section>

      <section className="mt-16" aria-labelledby="steps-h">
        <h2 id="steps-h" className="sr-only">
          How it works
        </h2>
        <ol className="grid sm:grid-cols-3 gap-6 text-body">
          {["Upload.", "Set a budget.", "Get your SRT and the receipts."].map((s, i) => (
            <li key={s} className="border-t border-line pt-4">
              <span className="mono text-ink-3">{i + 1}.</span> {s}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
