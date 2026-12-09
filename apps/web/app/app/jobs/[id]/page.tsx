"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, type JobEvent, type JobSnapshot } from "@/lib/api";
import { JobView } from "@/components/job-view";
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
    void pollEvents();
    const t = setInterval(() => void pollEvents().catch(() => undefined), 2000);
    return () => clearInterval(t);
  }, [pollEvents]);
  const peaks = useQuery({
    queryKey: ["waveform", id],
    queryFn: () => api<{ data: { peaks: [number, number][] } }>(`/v1/jobs/${id}/waveform`).then((r) => r.data.peaks),
    staleTime: Infinity,
  });
  const [busy, setBusy] = useState(false);
  const [interruptError, setInterruptError] = useState<string | null>(null);

  if (job.isLoading) {
    return (
      <div className="mx-auto max-w-[1180px] px-5 py-16">
        <Spinner label="Loading the job…" />
      </div>
    );
  }
  if (job.error || !job.data) {
    const e = job.error as ApiError | null;
    return (
      <div className="mx-auto max-w-[1180px] px-5 py-16">
        <ErrorNote
          message={e?.status === 404 || e?.status === 401 ? "You don't have access to this workspace or assignment." : "We couldn't load the latest state. Your job hasn't been marked failed. Retry to reconcile."}
          requestId={e?.requestId}
          onRetry={() => void job.refetch()}
        />
      </div>
    );
  }
  const d = job.data;
  const artifacts = new Set(d.artifacts.map((a) => a.type));
  return (
    <>
      {interruptError ? (
        <div className="mx-auto max-w-[1180px] px-5 pt-6">
          <ErrorNote message={interruptError} />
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
                    setInterruptError(e instanceof ApiError ? e.message : "Can't reach the server. Your job is safe. Try again.");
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
