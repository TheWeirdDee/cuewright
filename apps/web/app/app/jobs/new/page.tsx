"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatTusd8, parseTusd8, priceForDuration } from "@cuewright/shared/money";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { clock } from "@/lib/format";
import { SignIn } from "@/components/wallet";
import { ErrorNote, Spinner } from "@/components/ui";

interface Sample {
  id: string;
  title: string;
  fileName: string;
  durationMs: number;
  license: string;
  attribution: string;
  sourceUrl: string;
}
interface Provider {
  id: string;
  slug: string;
  display_name: string;
  price_atomic_per_min: string;
  min_atomic: string;
  online: boolean;
  paused: boolean;
}
interface Media {
  id: string;
  file_name: string;
  status: string;
  reject_reason: string | null;
  duration_ms: number | null;
  segments: { index: number; startMs: number; endMs: number }[];
}

const key = () => crypto.randomUUID().replace(/-/g, "");

export default function NewJob() {
  const me = useMe();
  const qc = useQueryClient();
  if (me.isLoading) return <Page><Spinner label="Loading…" /></Page>;
  if (!me.data) return <Page><SignIn onSignedIn={() => void qc.invalidateQueries()} /></Page>;
  if (me.data.isDemo) return <Page><p className="well p-5 text-small text-ink-2">Demo sessions run the sample job from the demo page. Connect a wallet to start your own.</p></Page>;
  return <Page><Form /></Page>;
}

function Form() {
  const router = useRouter();
  const samples = useQuery({ queryKey: ["samples"], queryFn: () => api<{ data: Sample[] }>("/v1/samples").then((r) => r.data) });
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api<{ data: Provider[] }>("/v1/providers").then((r) => r.data) });

  const [mediaId, setMediaId] = useState<string | null>(null);
  const [rights, setRights] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [budget, setBudget] = useState("");
  const [deadline, setDeadline] = useState(60);
  const [profile, setProfile] = useState<"standard" | "reviewed">("standard");
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [busy, setBusy] = useState(false);

  const media = useQuery({
    queryKey: ["media", mediaId],
    enabled: !!mediaId,
    queryFn: () => api<{ data: Media }>(`/v1/media/${mediaId}`).then((r) => r.data),
    refetchInterval: (q) => (q.state.data?.status === "VERIFYING" || q.state.data?.status === "PROCESSING" ? 1500 : false),
  });

  const available = useMemo(() => (providers.data ?? []).filter((p) => !p.paused), [providers.data]);
  const chosen = picked ?? available.map((p) => p.id);

  // Same arithmetic as the API: per segment, the cheapest chosen provider, priced on core duration.
  const estimate = useMemo(() => {
    const segs = media.data?.status === "READY" ? media.data.segments : [];
    const ps = available.filter((p) => chosen.includes(p.id));
    if (!segs.length || !ps.length) return null;
    let low = 0n;
    let high = 0n;
    for (const s of segs) {
      const prices = ps.map((p) => priceForDuration(BigInt(p.price_atomic_per_min), BigInt(p.min_atomic), Math.max(1, s.endMs - s.startMs)));
      low += prices.reduce((a, b) => (b < a ? b : a));
      high += prices.reduce((a, b) => (b > a ? b : a));
    }
    return { low, high, segments: segs.length };
  }, [media.data, available, chosen]);

  useEffect(() => {
    if (estimate && !budget) setBudget(formatTusd8(estimate.high, { unit: false }));
  }, [estimate, budget]);

  let capAtomic: bigint | null = null;
  try {
    capAtomic = budget ? parseTusd8(budget) : null;
  } catch {
    capAtomic = null;
  }
  const tooLow = capAtomic !== null && estimate !== null && capAtomic < estimate.low;

  async function useSample(id: string) {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ data: { mediaId: string } }>(`/v1/samples/${id}/import`, { method: "POST", json: {} });
      setBudget("");
      setMediaId(r.data.mediaId);
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    setError(null);
    setUploading(true);
    try {
      const r = await api<{ data: { mediaId: string } }>("/v1/uploads", {
        method: "POST",
        body: file,
        headers: { "content-type": file.type || "application/octet-stream", "x-file-name": file.name.replace(/[\\/]/g, "_"), "x-rights-ack": "true" },
      });
      setBudget("");
      setMediaId(r.data.mediaId);
    } catch (e) {
      setError(e as Error);
    } finally {
      setUploading(false);
    }
  }

  async function create() {
    if (!mediaId || capAtomic === null) return;
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ data: { jobId: string } }>("/v1/jobs", {
        method: "POST",
        idempotencyKey: key(),
        json: { mediaId, capAtomic: capAtomic.toString(), providerIds: chosen, deadlineMinutes: deadline, profile, language: "en" },
      });
      router.push(`/app/jobs/${r.data.jobId}/approve`);
    } catch (e) {
      setError(e as Error);
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-10 max-w-[720px]">
      <div>
        <h1 className="text-h1">Start a job</h1>
        <p className="text-small text-ink-2 mt-2">Choose a recording, set the most you'll spend, then approve the payment.</p>
      </div>

      <section className="grid gap-4">
        <h2 className="text-h2">1. Recording</h2>
        {samples.data?.length ? (
          <div className="grid gap-2">
            <p className="text-small text-ink-2">Use a licensed sample:</p>
            {samples.data.map((s) => (
              <button key={s.id} className="panel text-left px-4 py-3 hover:bg-surface disabled:opacity-60" disabled={busy || uploading} onClick={() => void useSample(s.id)}>
                <span className="font-medium">{s.title}</span>
                <span className="text-small text-ink-2"> · {clock(s.durationMs)} · {s.license}</span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="well p-4 grid gap-3">
          <label className="flex items-start gap-2 text-small">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-1" />
            <span>I have permission to process this recording.</span>
          </label>
          <input
            type="file"
            accept="audio/*,video/*"
            disabled={!rights || uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
            }}
            className="text-small"
          />
          {uploading ? <Spinner label="Uploading…" /> : null}
        </div>
        {media.data ? <MediaState m={media.data} /> : null}
      </section>

      {media.data?.status === "READY" ? (
        <>
          <section className="grid gap-3">
            <h2 className="text-h2">2. Providers</h2>
            {available.map((p) => (
              <label key={p.id} className="flex items-center justify-between gap-3 panel px-4 py-3">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={chosen.includes(p.id)}
                    onChange={(e) => setPicked(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))}
                  />
                  <span className="font-medium">{p.display_name}</span>
                  {!p.online ? <span className="text-small text-ink-3">offline</span> : null}
                </span>
                <span className="mono text-small">{formatTusd8(p.price_atomic_per_min)}/min</span>
              </label>
            ))}
          </section>

          <section className="grid gap-3">
            <h2 className="text-h2">3. Budget</h2>
            {estimate ? (
              <p className="text-small text-ink-2">
                {estimate.segments} segments. Estimated {formatTusd8(estimate.low)}
                {estimate.high !== estimate.low ? ` to ${formatTusd8(estimate.high)}` : ""}. You pay only for accepted segments; the rest comes back to you.
              </p>
            ) : null}
            <label className="grid gap-1 text-small">
              Most you can spend (tUSD8)
              <input className="panel px-3 py-2 mono" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} />
            </label>
            {tooLow && estimate ? <p className="text-small text-fail">No provider can finish this within your budget. This plan needs at least {formatTusd8(estimate.low)}.</p> : null}
            <label className="grid gap-1 text-small">
              Finish within
              <select className="panel px-3 py-2" value={deadline} onChange={(e) => setDeadline(Number(e.target.value))}>
                <option value={30}>30 minutes</option>
                <option value={60}>1 hour</option>
                <option value={240}>4 hours</option>
                <option value={1440}>24 hours</option>
              </select>
            </label>
            <label className="flex items-start gap-2 text-small">
              <input type="checkbox" checked={profile === "reviewed"} onChange={(e) => setProfile(e.target.checked ? "reviewed" : "standard")} className="mt-1" />
              <span>Hold every segment for my review before paying.</span>
            </label>
          </section>

          <div>
            <button className="btn btn-primary" disabled={busy || capAtomic === null || tooLow || chosen.length === 0} onClick={() => void create()}>
              {busy ? "Preparing…" : "Review payment"}
            </button>
          </div>
        </>
      ) : null}

      {error ? <ErrorNote message={error.message} requestId={error instanceof ApiError ? error.requestId : undefined} /> : null}
    </div>
  );
}

function MediaState({ m }: { m: Media }) {
  if (m.status === "READY") return <p className="text-small">Ready: <span className="font-medium">{m.file_name}</span>{m.duration_ms ? ` · ${clock(m.duration_ms)}` : ""}</p>;
  if (m.status === "REJECTED") return <ErrorNote message={m.reject_reason ?? "We couldn't read this file."} />;
  return <Spinner label="Checking the recording…" />;
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1120px] px-5 pt-16 pb-24">{children}</div>;
}
