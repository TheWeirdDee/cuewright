"use client";

import type { JobSnapshot } from "@/lib/api";
import { tusd8 } from "@/lib/format";
import { Hash, Status } from "@/components/ui";

/** The whole story of the money in one glance, each step with its transaction. */
export function Proof({ job, title = "Proof on Aevum", children }: { job: JobSnapshot; title?: string; children?: React.ReactNode }) {
  const acc = job.accounting;
  if (!acc) return null;
  const hero = job.attempts.find(
    (a) => a.state === "ACCEPTED" && job.attempts.some((b) => b.segmentIndex === a.segmentIndex && Number(b.nonce) < Number(a.nonce) && b.state === "EXPIRED"),
  );
  const tx = (event: string) => job.receipts.filter((r) => r.event === event);
  const paid = tx("SegmentSettled");
  const balanced = BigInt(acc.funded) === BigInt(acc.paid) + BigInt(acc.refunded);
  const steps: { k: string; v: string; note: string; hash: string | null | undefined }[] = [
    { k: "Locked", v: tusd8(acc.funded), note: "The most this job could ever spend", hash: acc.fundingTx ?? tx("JobFunded")[0]?.txHash },
    { k: "Paid", v: tusd8(acc.paid), note: `For ${paid.length} accepted ${paid.length === 1 ? "section" : "sections"}`, hash: paid[paid.length - 1]?.txHash },
    ...(hero?.settleTx ? [{ k: "Replacement paid", v: tusd8(hero.amountAtomic), note: `Section ${hero.segmentIndex + 1}: the first worker stopped and got nothing`, hash: hero.settleTx }] : []),
    { k: "Returned", v: tusd8(acc.refunded), note: "Unused budget, back to the owner", hash: tx("Refunded")[0]?.txHash ?? acc.closeTx },
  ];
  return (
    <section className="panel p-5 mt-4" aria-labelledby="proof-h">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="proof-h" className="text-[16px] font-medium">
          {title}
        </h2>
        {children}
        {balanced ? (
          <Status tone="paid" className="!text-[13px]">
            Locked = paid + returned
          </Status>
        ) : null}
      </div>
      <dl className={`grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mt-4 ${steps.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        {steps.map((s) => (
          <div key={s.k} className="min-w-0 border-l border-line-2 pl-4">
            <dt className="text-[12px] text-ink-3">{s.k}</dt>
            <dd className="mono text-[17px] mt-0.5">{s.v}</dd>
            <dd className="text-[12px] text-ink-2 mt-0.5">{s.note}</dd>
            {s.hash ? (
              <dd className="mt-1.5">
                <Hash value={s.hash} label={`${s.k} transaction`} />
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}
