import type { Metadata } from "next";
import Link from "next/link";
import { dateLabel, tusd8 } from "@/lib/format";
import { serverGet, serverRead } from "@/lib/server";
import { Unavailable } from "@/components/unavailable";
import { HashServer } from "@/components/hash-server";

export const metadata: Metadata = { title: "Evidence" };
export const revalidate = 30;

interface Run {
  public_id: string;
  scenario: string;
  started_at: string;
  finished_at: string | null;
  hero_tx: string | null;
  stall_at: string | null;
  replacement_paid_at: string | null;
  totals: { paidAtomic?: string; refundAtomic?: string; settled?: number; segments?: number };
  hardware: string;
}

export default async function Evidence() {
  const read = await serverRead<{ data: Run[] }>("/v1/evidence", 30);
  const runs = read.ok ? read.data : null;
  const net = await serverGet<{ data: { contracts: { jobSettlement: { address: string; explorerUrl: string }; providerRegistry: { address: string; explorerUrl: string } }; deployCommit: string } }>("/v1/network", 300);
  const list = runs?.data ?? [];
  const complete = list.filter((r) => r.totals.segments && r.totals.settled === r.totals.segments);
  const secs = (a: string | null, b: string | null) => (a && b ? Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000) : null);
  const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : null);
  const finishMed = med(complete.map((r) => secs(r.started_at, r.finished_at)).filter((x): x is number => x !== null));
  const recoverMed = med(list.map((r) => secs(r.stall_at, r.replacement_paid_at)).filter((x): x is number => x !== null));
  const fmt = (x: number | null) => (x === null ? "—" : x >= 60 ? `${Math.floor(x / 60)} min ${x % 60} s` : `${x} s`);
  const latestDone = complete[0] ?? null;
  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-16">
      <h1 className="text-h1">Evidence</h1>
      <p className="text-ink-2 mt-3 max-w-[680px]">
        Every run below happened on Aevum Testnet with real transcription and real token transfers. The receipts let you check
        every payment and refund on the Aevum explorer. To judge the transcription itself, open a run and read its subtitles.
      </p>
      {latestDone ? (
        <Link className="btn btn-primary mt-6 inline-flex" href={`/evidence/${latestDone.public_id}`}>
          Open the latest finished run ({dateLabel(latestDone.started_at)})
        </Link>
      ) : null}
      {list.length ? (
        <section className="mt-8" aria-labelledby="rel-h">
          <h2 id="rel-h" className="text-small font-medium mb-3">
            Reliability so far
          </h2>
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              ["Runs that finished every segment", `${complete.length} of ${list.length}`, `${dateLabel(list[list.length - 1]!.started_at)} to ${dateLabel(list[0]!.started_at)}, including the ones that failed`],
              ["Median time to finish", fmt(finishMed), "From job start to the last payment, finished runs"],
              ["Median stall to replacement paid", fmt(recoverMed), "Includes the assignment's expiry window"],
              ["Paid to stalled workers", "0 tUSD8", "Expired assignments are never paid"],
            ].map(([k, v, d]) => (
              <div key={k} className="panel p-4">
                <dt className="text-[12px] text-ink-3">{k}</dt>
                <dd className="mono text-[22px] leading-7 mt-1">{v}</dd>
                <dd className="text-[12px] text-ink-3 mt-1">{d}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[13px] text-ink-3 mt-3">
            The runs that did not finish expired before their last sections were paid; their unspent budget was refunded. Every run uses Cuewright&apos;s own
            two workers (the table says what hardware each ran on), and in the recovery scenario Cuewright intentionally pauses its own test worker.
          </p>
        </section>
      ) : null}
      {net ? (
        <dl className="grid sm:grid-cols-2 gap-4 mt-8">
          <div className="panel p-4">
            <dt className="eyebrow">Settlement contract</dt>
            <dd className="mt-1">
              <a className="mono link break-all" href={net.data.contracts.jobSettlement.explorerUrl} target="_blank" rel="noreferrer">
                {net.data.contracts.jobSettlement.address}
              </a>
            </dd>
          </div>
          <div className="panel p-4">
            <dt className="eyebrow">Provider registry</dt>
            <dd className="mt-1">
              <a className="mono link break-all" href={net.data.contracts.providerRegistry.explorerUrl} target="_blank" rel="noreferrer">
                {net.data.contracts.providerRegistry.address}
              </a>
            </dd>
          </div>
        </dl>
      ) : null}
      <section className="mt-10" aria-labelledby="runs-h">
        <h2 id="runs-h" className="text-small font-medium mb-3">
          Measured runs
        </h2>
        {!runs ? (
          <Unavailable what="the list of runs" />
        ) : runs.data.length === 0 ? (
          <p className="well p-5 text-small text-ink-2">No measured runs published yet.</p>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="w-full text-small min-w-[720px]">
              <thead className="bg-surface text-ink-2">
                <tr>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Run</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Scenario</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Segments paid</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Took</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Ran on</th>
                  <th scope="col" className="text-right font-medium px-4 py-2.5">Paid</th>
                  <th scope="col" className="text-right font-medium px-4 py-2.5">Returned</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Replacement payment</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.public_id} className="border-t border-line">
                    <td className="px-4 py-2.5">
                      <Link className="link" href={`/evidence/${r.public_id}`}>
                        {dateLabel(r.started_at)} {new Date(r.started_at).toISOString().slice(11, 16)} UTC
                      </Link>
                      {r === list[0] ? <span className="ml-2 text-[11px] text-copper">most recent</span> : null}
                    </td>
                    <td className="px-4 py-2.5">{r.hero_tx ? "Stall and replacement" : r.stall_at ? "Stall, not recovered" : "Normal"}</td>
                    <td className="px-4 py-2.5 mono">
                      {r.totals.settled ?? "—"}/{r.totals.segments ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 mono">{fmt(secs(r.started_at, r.finished_at))}</td>
                    <td className="px-4 py-2.5 text-ink-2">{/linux/i.test(r.hardware) ? "Linux cloud container, 2 CPU" : /amd64|windows/i.test(r.hardware) ? "Windows PC, 2 CPU" : r.hardware}</td>
                    <td className="px-4 py-2.5 mono text-right">{tusd8(r.totals.paidAtomic)}</td>
                    <td className="px-4 py-2.5 mono text-right">{tusd8(r.totals.refundAtomic)}</td>
                    <td className="px-4 py-2.5">{r.hero_tx ? <HashServer value={r.hero_tx} /> : <span className="text-ink-3">none</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
