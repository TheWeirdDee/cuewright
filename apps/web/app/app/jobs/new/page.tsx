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
  source_id?: string | null;
  retention_at?: string;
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

  async function removeMedia() {
    if (!mediaId) return;
    setError(null);
    try {
      await api(`/v1/media/${mediaId}`, { method: "DELETE" });
      setMediaId(null);
      setBudget("");
    } catch (e) {
      setError(e as Error);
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

  const ready = media.data?.status === "READY";
  const step = !ready ? 1 : 2;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">New subtitles</h1>
          <p className="text-small text-ink-2 mt-2">Pick a recording, check the price, approve the budget in your wallet. You get an SRT and VTT file back.</p>
        </div>
      </div>
      <ol className="grid grid-cols-3 gap-2 mt-6" aria-label="Steps">
        {["Choose audio", "Review cost and budget", "Approve in your wallet"].map((t, i) => (
          <li key={t} className={`rounded-xl border px-3 sm:px-4 py-3 text-small ${i + 1 === step ? "border-copper/60 bg-raise text-ink" : i + 1 < step ? "border-line text-ink-2" : "border-line text-ink-3"}`} aria-current={i + 1 === step ? "step" : undefined}>
            <span className="mono text-[12px] block">{i + 1 < step ? "Done" : `Step ${i + 1}`}</span>
            {t}
          </li>
        ))}
      </ol>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 mt-6 items-start">
        <div className="grid grid-cols-1 gap-6 min-w-0">
          <section className="panel p-5 grid grid-cols-1 gap-4">
            <h2 className="text-[18px] font-medium">1. Choose audio</h2>
            {samples.data?.length ? (
              <div className="grid gap-2">
                <p className="text-small text-ink-2">Try a licensed sample recording:</p>
                <div className="grid sm:grid-cols-2 gap-2">
                  {samples.data.map((s) => (
                    <button key={s.id} className="well card-hover text-left px-4 py-3 disabled:opacity-60" disabled={busy || uploading} onClick={() => void useSample(s.id)}>
                      <span className="font-medium block">{s.title}</span>
                      <span className="text-small text-ink-2">{clock(s.durationMs)} · {s.license}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="well p-4 grid gap-3">
              <p className="text-small text-ink-2">Or upload your own audio or video (MP3, WAV, M4A, MP4):</p>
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
                className="text-small w-full min-w-0"
              />
              {uploading ? <Spinner label="Uploading…" /> : null}
            </div>
            {media.data ? <MediaState m={media.data} onDelete={removeMedia} /> : null}
          </section>

          <section className={`panel p-5 grid grid-cols-1 gap-4 ${ready ? "" : "opacity-50 pointer-events-none"}`} aria-disabled={!ready}>
            <h2 className="text-[18px] font-medium">2. Review cost and budget</h2>
            {!ready ? <p className="text-small text-ink-3">Choose a recording first. We split it into sections and price each one.</p> : null}
            {ready ? (
              <>
                <div className="grid gap-2">
                  <p className="text-small text-ink-2">Workers who may transcribe it. Each section goes to one of them; a stalled one is replaced.</p>
                  {available.map((p) => (
                    <label key={p.id} className="flex items-center justify-between gap-3 well px-4 py-3">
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
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="grid gap-1 text-small">
                    Most you can spend (tUSD8)
                    <input className="field mono" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} />
                  </label>
                  <label className="grid gap-1 text-small">
                    Finish within
                    <select className="field" value={deadline} onChange={(e) => setDeadline(Number(e.target.value))}>
                      <option value={30}>30 minutes</option>
                      <option value={60}>1 hour</option>
                      <option value={240}>4 hours</option>
                      <option value={1440}>24 hours</option>
                    </select>
                  </label>
                </div>
                {tooLow && estimate ? <p className="text-small text-fail">No provider can finish this within your budget. This plan needs at least {formatTusd8(estimate.low)}.</p> : null}
                <fieldset className="grid sm:grid-cols-2 gap-2">
                  <legend className="text-small mb-2">Who accepts each section</legend>
                  <label className={`well px-4 py-3 text-small cursor-pointer ${profile === "standard" ? "!border-copper/60" : ""}`}>
                    <input type="radio" name="profile" className="mr-2" checked={profile === "standard"} onChange={() => setProfile("standard")} />
                    <span className="font-medium">Automatic (recommended)</span>
                    <span className="block text-ink-2 mt-1">A separate verifier model operated by Cuewright checks each section and pays the worker. Finishes on its own.</span>
                  </label>
                  <label className={`well px-4 py-3 text-small cursor-pointer ${profile === "reviewed" ? "!border-copper/60" : ""}`}>
                    <input type="radio" name="profile" className="mr-2" checked={profile === "reviewed"} onChange={() => setProfile("reviewed")} />
                    <span className="font-medium">I approve each section</span>
                    <span className="block text-ink-2 mt-1">You read every section on the job page and approve it within 10 minutes. Sections you miss are redone.</span>
                  </label>
                </fieldset>
              </>
            ) : null}
          </section>

          {error ? <ErrorNote message={error.message} requestId={error instanceof ApiError ? error.requestId : undefined} /> : null}
        </div>

        <aside className="panel p-5 lg:sticky lg:top-6 grid gap-4">
          <h2 className="text-[16px] font-medium">Your job</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-small">
            <dt className="text-ink-3">Recording</dt>
            <dd className="text-right truncate">{ready ? media.data!.file_name : "—"}</dd>
            <dt className="text-ink-3">Length</dt>
            <dd className="text-right mono">{ready && media.data!.duration_ms ? clock(media.data!.duration_ms) : "—"}</dd>
            <dt className="text-ink-3">Sections</dt>
            <dd className="text-right mono">{estimate ? estimate.segments : "—"}</dd>
            <dt className="text-ink-3">Expected cost</dt>
            <dd className="text-right mono">{estimate ? `${formatTusd8(estimate.low)}${estimate.high !== estimate.low ? `–${formatTusd8(estimate.high, { unit: false })}` : ""}` : "—"}</dd>
            <dt className="text-ink-3">Budget limit</dt>
            <dd className="text-right mono">{capAtomic !== null ? formatTusd8(capAtomic) : "—"}</dd>
          </dl>
          <p className="text-[13px] text-ink-3">
            The budget is locked in the settlement contract, not sent to Cuewright. Workers are paid per accepted section; whatever is left returns to your
            wallet when the job closes. You can cancel at any time.
          </p>
          <button className="btn btn-primary w-full" disabled={!ready || busy || capAtomic === null || tooLow || chosen.length === 0} onClick={() => void create()}>
            {busy ? "Preparing…" : "Continue to approval"}
          </button>
        </aside>
      </div>
    </div>
  );
}

function MediaState({ m, onDelete }: { m: Media; onDelete: () => Promise<void> }) {
  if (m.status === "REJECTED") return <ErrorNote message={m.reject_reason ?? "We couldn't read this file."} />;
  if (m.status !== "READY") return <Spinner label="Checking the recording…" />;
  return (
    <div className="grid gap-1 text-small">
      <p>
        Ready: <span className="font-medium break-all">{m.file_name}</span>
        {m.duration_ms ? ` · ${clock(m.duration_ms)}` : ""}
      </p>
      {!m.source_id && m.retention_at ? (
        <p className="text-ink-2">
          Private to you, and deleted automatically on {new Date(m.retention_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.{" "}
          <button type="button" className="link" onClick={() => void onDelete()}>
            Delete it now
          </button>
        </p>
      ) : null}
    </div>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1180px] px-5 pt-8 pb-12">{children}</div>;
}
