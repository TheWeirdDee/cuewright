"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { RequireUser } from "@/components/require-user";
import { dateLabel, shortHash, tusd8 } from "@/lib/format";
import { ErrorNote, Spinner, Status, type Tone } from "@/components/ui";

interface JobRow {
  id: string;
  title: string;
  status: string;
  cap_atomic: string;
  created_at: string;
}

const STATUS: Record<string, [Tone, string]> = {
  COMPLETE: ["paid", "Complete"],
  ACTIVE: ["work", "Working"],
  REVIEW_REQUIRED: ["hold", "Needs review"],
  PAUSED: ["hold", "Paused"],
  FUNDING_PENDING: ["idle", "Funding"],
  QUOTED: ["idle", "Awaiting approval"],
  EXPIRED: ["hold", "Incomplete"],
  CANCELLED: ["fail", "Cancelled"],
};

export default function AppHome() {
  const me = useMe();
  const jobs = useQuery({ queryKey: ["jobs"], queryFn: () => api<{ data: JobRow[] }>("/v1/jobs").then((r) => r.data), enabled: !!me.data, refetchInterval: 10_000 });

  if (!me.data) return <Page><RequireUser>{() => null}</RequireUser></Page>;

  const list = jobs.data ?? [];
  const count = (st: string[]) => list.filter((j) => st.includes(j.status)).length;
  return (
    <Page>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">Your jobs</h1>
          <p className="text-small text-ink-2 mt-2">Each job turns one recording into subtitles. You pay only for sections that pass the checks.</p>
        </div>
        {!me.data.isDemo ? (
          <Link className="btn btn-primary" href="/app/jobs/new">
            New subtitles
          </Link>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-6">
        {[
          ["Jobs", String(list.length)],
          ["Working", String(count(["ACTIVE", "FUNDING_PENDING", "REVIEW_REQUIRED", "PAUSED"]))],
          ["Finished", String(count(["COMPLETE"]))],
          ["Waiting for approval", String(count(["QUOTED", "SIGNING"]))],
        ].map(([k, v]) => (
          <div key={k} className="panel p-4">
            <dt className="text-[12px] text-ink-3">{k}</dt>
            <dd className="mono text-[22px] leading-7 mt-1">{jobs.data ? v : jobs.isLoading ? "…" : "—"}</dd>
          </div>
        ))}
      </dl>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-6 mt-6 items-start">
        <div className="min-w-0">
          {jobs.isLoading ? <Spinner label="Loading jobs…" /> : null}
          {jobs.isError ? (
            <div className="mb-4">
              <ErrorNote
                title={jobs.data ? "This list may be out of date" : "We couldn't load your jobs"}
                message="Your jobs are safe and keep running."
                onRetry={() => void jobs.refetch()}
              />
            </div>
          ) : null}
          {jobs.data && jobs.data.length === 0 ? (
            <div className="panel p-8 text-center">
              <p className="text-[18px] font-medium">No jobs yet</p>
              <p className="text-small text-ink-2 mt-1">Start with a licensed sample recording. It takes about two minutes and costs under 0.1 test tUSD8.</p>
              {!me.data.isDemo ? (
                <Link className="btn btn-primary mt-4 inline-flex" href="/app/jobs/new">
                  New subtitles
                </Link>
              ) : null}
            </div>
          ) : null}
          {list.length > 0 ? (
            <ul className="panel divide-y divide-line">
              {list.map((j) => {
                const [tone, word] = STATUS[j.status] ?? ["idle", j.status.toLowerCase()];
                return (
                  <li key={j.id}>
                    <Link href={j.status === "QUOTED" ? `/app/jobs/${j.id}/approve` : `/app/jobs/${j.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-surface transition-colors duration-150">
                      <div className="min-w-0">
                        <p className="font-medium truncate">{j.title}</p>
                        <p className="text-small text-ink-2">{dateLabel(j.created_at)} · up to {tusd8(j.cap_atomic)}</p>
                      </div>
                      <Status tone={tone}>{word}</Status>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>

        <aside className="grid gap-4">
          <section className="panel p-5">
            <h2 className="text-[16px] font-medium">How a job works</h2>
            <ol className="mt-3 grid gap-3 text-small">
              {[
                ["Choose audio", "Cuewright splits the recording into short sections and prices each one."],
                ["Approve a budget", "Your wallet locks the most you will spend in the settlement contract on Aevum."],
                ["Workers transcribe", "Each section goes to one worker. A separate verifier model operated by Cuewright checks it, and the contract pays only then."],
                ["Download", "Get SRT and VTT files. Unused budget returns to your wallet."],
              ].map(([t, d], i) => (
                <li key={t} className="flex gap-3">
                  <span className="mono text-ink-3 w-5 shrink-0">{i + 1}</span>
                  <span>
                    <span className="font-medium">{t}.</span> <span className="text-ink-2">{d}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
          <section className="panel p-5 text-small">
            <h2 className="text-[16px] font-medium">Need test tUSD8?</h2>
            <p className="text-ink-2 mt-1">
              Jobs run on Aevum Testnet with test tokens that have no value. Your wallet needs a little tUSD8 for the budget and a little tQDAY for gas.
            </p>
            <Link className="inline-block mt-2 text-ink hover:text-copper" href="/docs#wallet">
              Read the setup guide →
            </Link>
          </section>
        </aside>
      </div>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1180px] px-5 pt-8">{children}</div>;
}
