"use client";

import type { JobEvent, JobSnapshot } from "@/lib/api";
import { JobView } from "@/components/job-view";
import { Hash } from "@/components/ui";
import { dateLabel, timeOfDay } from "@/lib/format";

interface Run {
  public_id: string;
  scenario: string;
  deployment_commit: string;
  started_at: string;
  finished_at: string | null;
  stall_at: string | null;
  replacement_paid_at: string | null;
  hero_tx: string | null;
  hardware: string;
  model: string;
}

export function EvidenceJob({ detail, peaks }: { detail: { run: Run; job: JobSnapshot; events: JobEvent[] }; peaks: [number, number][] }) {
  const { run, job, events } = detail;
  const secs = run.finished_at ? Math.round((new Date(run.finished_at).getTime() - new Date(run.started_at).getTime()) / 1000) : null;
  return (
    <>
      <div className="mx-auto max-w-[1120px] px-5 pt-8">
        <div className="well p-5 grid sm:grid-cols-[1fr_auto] gap-4 items-start">
          <div>
            <p className="eyebrow">Recorded live run · {dateLabel(run.started_at)}</p>
            <p className="mt-1">
              {run.hero_tx
                ? "A provider stalled on purpose, its assignment expired on Aevum, and a second provider was paid for the same segment. The stalled attempt was never paid."
                : "A complete job with per-segment payments."}
            </p>
            <p className="text-small text-ink-2 mt-2">
              Started {timeOfDay(run.started_at)}
              {secs !== null ? `, finished in ${secs} s` : ""}. Deployment {run.deployment_commit.slice(0, 7)}. Hardware: {run.hardware}.
            </p>
          </div>
          {run.hero_tx ? (
            <div className="sm:text-right">
              <p className="eyebrow">Replacement payment</p>
              <Hash value={run.hero_tx} label="Replacement payment transaction" />
            </div>
          ) : null}
        </div>
      </div>
      <JobView
        job={job}
        events={events}
        peaks={peaks}
        downloads={{ srt: `/v1/evidence/${run.public_id}/files/srt?download=1`, vtt: `/v1/evidence/${run.public_id}/files/vtt?download=1` }}
        verifyCommand={`make judge-verify RUN_ID=${run.public_id}`}
      />
    </>
  );
}
