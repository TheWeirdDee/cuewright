import type { Metadata } from "next";
import Link from "next/link";
import { dateLabel, tusd8 } from "@/lib/format";
import { serverGet } from "@/lib/server";
import { HashServer } from "@/components/hash-server";

export const metadata: Metadata = { title: "Evidence" };
export const revalidate = 30;

interface Run {
  public_id: string;
  scenario: string;
  started_at: string;
  finished_at: string | null;
  hero_tx: string | null;
  totals: { paidAtomic?: string; refundAtomic?: string; settled?: number; segments?: number };
  hardware: string;
}

export default async function Evidence() {
  const runs = await serverGet<{ data: Run[] }>("/v1/evidence", 30);
  const net = await serverGet<{ data: { contracts: { jobSettlement: { address: string; explorerUrl: string }; providerRegistry: { address: string; explorerUrl: string } }; deployCommit: string } }>("/v1/network", 300);
  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-16">
      <h1 className="text-h1">Evidence</h1>
      <p className="text-ink-2 mt-3 max-w-[680px]">
        Every run below happened on Aevum Testnet with real transcription and real token transfers. Each links to its transactions so you can check it
        without trusting this site.
      </p>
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
        {!runs || runs.data.length === 0 ? (
          <p className="well p-5 text-small text-ink-2">No measured runs published yet.</p>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="w-full text-small min-w-[720px]">
              <thead className="bg-surface text-ink-2">
                <tr>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Run</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Scenario</th>
                  <th scope="col" className="text-left font-medium px-4 py-2.5">Segments paid</th>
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
                        {dateLabel(r.started_at)}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5">{r.hero_tx ? "Stall and replacement" : "Normal"}</td>
                    <td className="px-4 py-2.5 mono">
                      {r.totals.settled ?? "—"}/{r.totals.segments ?? "—"}
                    </td>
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
