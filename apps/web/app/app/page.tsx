"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/lib/session";
import { dateLabel, shortHash, tusd8 } from "@/lib/format";
import { SignIn } from "@/components/wallet";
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
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ["jobs"], queryFn: () => api<{ data: JobRow[] }>("/v1/jobs").then((r) => r.data), enabled: !!me.data });

  if (me.isLoading) return <Page><Spinner label="Loading…" /></Page>;
  if (me.error) return <Page><ErrorNote message="Can't reach the server. Your job is safe. Try again." onRetry={() => void me.refetch()} /></Page>;
  if (!me.data) return <Page><SignIn onSignedIn={() => void qc.invalidateQueries()} /></Page>;

  return (
    <Page>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">Jobs</h1>
          <p className="text-small text-ink-2 mt-2">
            {me.data.isDemo ? "Demo test wallet" : "Signed in as"} <span className="mono">{shortHash(me.data.wallet)}</span>
          </p>
        </div>
        {!me.data.isDemo ? (
          <div className="flex gap-3">
            <Link className="btn" href="/app/keys">
              Agent keys
            </Link>
            <Link className="btn btn-primary" href="/app/jobs/new">
              Start a job
            </Link>
          </div>
        ) : null}
      </div>
      <div className="mt-8">
        {jobs.isLoading ? <Spinner label="Loading jobs…" /> : null}
        {jobs.data && jobs.data.length === 0 ? <p className="well p-5 text-small text-ink-2">No jobs yet. Upload a recording to start one.</p> : null}
        {jobs.data && jobs.data.length > 0 ? (
          <ul className="panel divide-y divide-line">
            {jobs.data.map((j) => {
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
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1180px] px-5 pt-16">{children}</div>;
}
