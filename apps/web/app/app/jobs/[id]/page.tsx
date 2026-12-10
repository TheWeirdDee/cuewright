"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, type JobEvent, type JobSnapshot } from "@/lib/api";
import { JobView } from "@/components/job-view";
import { RequireUser } from "@/components/require-user";
import { ErrorNote, Spinner } from "@/components/ui";

const DEMO_WORKERS = new Set(["cuewright-a", "cuewright-b"]);

export default function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const job = useQuery({
    queryKey: ["job", id],
    queryFn: () => api<{ data: JobSnapshot }>(`/v1/jobs/${id}`).then((r) => r.data),
    refetchInterval: (q) => (["COMPLETE", "EXPIRED", "CANCELLED"].includes(q.state.data?.status ?? "") ? false : 2000),
  });
  const [events, setEvents] = useState<JobEvent[]>([]);
  const after = useRef("0");
  const pollEvents = useCallback(async () => {
    const r = await api<{ data: JobEvent[] }>(`/v1/jobs/${id}/events?after=${after.current}`);
    if (r.data.length) {
      after.current = r.data[r.data.length - 1]!.seq;
      setEvents((prev) => [...prev, ...r.data]);
    }
  }, [id]);
  useEffect(() => {
    // One request at a time, so a slow answer can't add the same entries twice.
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const loop = async () => {
      await pollEvents().catch(() => undefined); // the notice above the job says when updates have stopped
      if (!stop) t = setTimeout(() => void loop(), 2000);
    };
    void loop();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [pollEvents]);
  const peaks = useQuery({
    queryKey: ["waveform", id],
    queryFn: () => api<{ data: { peaks: [number, number][] } }>(`/v1/jobs/${id}/waveform`).then((r) => r.data.peaks),
    staleTime: Infinity,
  });
  const [busy, setBusy] = useState(false);
  const [interruptError, setInterruptError] = useState<unknown>(null);

  if (job.isLoading) {
    return (
      <div className="mx-auto max-w-[1180px] px-5 py-16">
        <Spinner label="Loading the job…" />
      </div>
    );
  }
  // A job already on screen stays there through a dropped connection; only a first load that fails replaces the page.
  if (!job.data) {
    const e = job.error as ApiError | null;
    return (
      <div className="mx-auto max-w-[1180px] px-5 py-16">
        {e?.status === 401 ? (
          <RequireUser>{() => <ErrorNote error={e} onRetry={() => void job.refetch()} />}</RequireUser>
        ) : e?.status === 404 ? (
          <ErrorNote
            title="We couldn't find this job"
            message="It may belong to a different wallet. Switch accounts, or check your list of jobs."
            action={{ href: "/app", label: "Your jobs" }}
          />
        ) : (
          <ErrorNote error={e} message="We couldn't load this job. It isn't affected and keeps running." onRetry={() => void job.refetch()} />
        )}
      </div>
    );
  }
  const d = job.data;
  const artifacts = new Set(d.artifacts.map((a) => a.type));
  return (
    <>
      {job.isError ? (
        <div className="mx-auto max-w-[1320px] px-5 pt-6">
          {(job.error as ApiError).status === 401 ? (
            <ErrorNote error={job.error} />
          ) : (
            <ErrorNote
              title="Live updates have stopped"
              message={`You're seeing this job as it was at ${new Date(job.dataUpdatedAt).toLocaleTimeString()}. It keeps running, and we keep trying to reconnect.`}
              onRetry={() => void job.refetch()}
              retryLabel="Try now"
            />
          )}
        </div>
      ) : null}
      {interruptError ? (
        <div className="mx-auto max-w-[1320px] px-5 pt-6">
          <ErrorNote error={interruptError} onRetry={() => setInterruptError(null)} retryLabel="Dismiss" />
        </div>
      ) : null}
      <JobView
        job={d}
        events={events}
        peaks={peaks.data ?? []}
        ownerControls={!d.isDemo}
        cuesUrl={`/v1/jobs/${id}/cues`}
        downloads={artifacts.has("SRT") ? { srt: `/v1/jobs/${id}/artifacts/SRT/download`, vtt: `/v1/jobs/${id}/artifacts/VTT/download` } : null}
        {...(d.isDemo
          ? {
              demo: {
                busy,
                canInterrupt: (v) =>
                  !!v.current && DEMO_WORKERS.has(v.current.provider.slug) && v.current.state === "CLAIMED" && !v.current.failureCode && v.attempts.length === 1,
                onInterrupt: async (segmentIndex) => {
                  setBusy(true);
                  setInterruptError(null);
                  try {
                    await api(`/v1/demo/jobs/${id}/interrupt`, { method: "POST", json: { segmentIndex } });
                    await job.refetch();
                  } catch (e) {
                    setInterruptError(e);
                  } finally {
                    setBusy(false);
                  }
                },
              },
            }
          : {})}
      />
    </>
  );
}
