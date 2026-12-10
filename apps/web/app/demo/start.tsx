"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError, setCsrf } from "@/lib/api";
import { tusd8 } from "@/lib/format";
import { ErrorNote, Spinner, Status } from "@/components/ui";

interface DemoStatus {
  ready: boolean;
  enabled: boolean;
  assignmentTtlSec: number;
  capAtomic: string;
  checks: {
    pool: { ok: boolean };
    relayer: { ok: boolean };
    workers: { slug: string; name: string; ok: boolean }[];
    indexer: { ok: boolean };
    capacity: { ok: boolean; active: number; max: number };
  };
}

export function DemoStart() {
  const router = useRouter();
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [statusState, setStatusState] = useState<"loading" | "ok" | "error">("loading");
  const [latest, setLatest] = useState<string | null | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "session" | "funding" | "starting">("idle");
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    void api<{ data: DemoStatus }>("/v1/demo/status").then(
      (r) => {
        setStatus(r.data);
        setStatusState("ok");
      },
      () => setStatusState("error"),
    );
    void api<{ data: { runId: string } }>("/v1/evidence/latest").then((r) => setLatest(r.data.runId), () => setLatest(null));
  }, []);

  async function run() {
    setError(null);
    try {
      setPhase("session");
      const s = await api<{ data: { csrf: string } }>("/v1/demo/sessions", { method: "POST", json: {} });
      setCsrf(s.data.csrf);
      setPhase("funding");
      for (let i = 0; i < 90; i++) {
        const cur = await api<{ data: { status: string } }>("/v1/demo/session");
        if (cur.data.status === "READY") break;
        if (cur.data.status === "FAILED") throw new ApiError(503, "DEMO_FUNDING", "The demo pool couldn't fund this session. Open the latest finished run instead.");
        await new Promise((r) => setTimeout(r, 1500));
      }
      setPhase("starting");
      const r = await api<{ data: { jobId: string } }>("/v1/demo/run", { method: "POST", json: { scenario: "recovery" } });
      router.push(`/app/jobs/${r.data.jobId}`);
    } catch (e) {
      setPhase("idle");
      setError(e instanceof ApiError ? e : new ApiError(0, "OFFLINE", "Can't reach the server. Your job is safe. Try again."));
    }
  }

  const busy = phase !== "idle";
  const down = status && !status.ready;
  return (
    <div className="mt-8">
      <button className="btn btn-primary w-full sm:w-auto" onClick={() => void run()} disabled={busy || !status?.ready}>
        Run the live demo
      </button>
      <div className="mt-3 min-h-[24px]" aria-live="polite">
        {phase === "session" ? <Spinner label="Creating your test session…" /> : null}
        {phase === "funding" ? <Spinner label={`Funding your test wallet with ${tusd8(status?.capAtomic ?? "0")} from the demo pool…`} /> : null}
        {phase === "starting" ? <Spinner label="Funding the job in one gasless transaction…" /> : null}
      </div>
      <p className="mt-4">
        {latest ? (
          <Link className="link" href={`/evidence/${latest}`}>
            Open a completed run instead
          </Link>
        ) : latest === undefined ? (
          <span className="text-small text-ink-3">Looking for the latest completed run…</span>
        ) : (
          <Link className="link" href="/evidence">
            See past runs instead
          </Link>
        )}
      </p>
      {error ? (
        <div className="mt-6">
          <ErrorNote message={error.message} requestId={error.requestId} onRetry={() => void run()} />
        </div>
      ) : null}
      <div className="mt-8 pt-6 border-t border-line">
        <h2 className="text-small font-medium">Readiness</h2>
        {statusState === "loading" ? (
          <div className="mt-2">
            <Spinner label="Checking workers, gas and the demo pool…" />
          </div>
        ) : !status ? (
          <p className="text-small text-ink-2 mt-2">We couldn't load the latest state. Open the latest finished run instead.</p>
        ) : (
          <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 mt-2">
            <li>
              <Status tone={status.checks.pool.ok ? "paid" : "fail"}>{status.checks.pool.ok ? "Demo pool funded" : "Demo pool low"}</Status>
            </li>
            <li>
              <Status tone={status.checks.relayer.ok ? "paid" : "fail"}>{status.checks.relayer.ok ? "Relayer has gas" : "Relayer needs gas"}</Status>
            </li>
            {status.checks.workers.map((w) => (
              <li key={w.slug}>
                <Status tone={w.ok ? "paid" : "fail"}>
                  {w.name} {w.ok ? "online" : "offline"}
                </Status>
              </li>
            ))}
            <li>
              <Status tone={status.checks.indexer.ok ? "paid" : "fail"}>{status.checks.indexer.ok ? "Chain indexer current" : "Chain indexer behind"}</Status>
            </li>
            <li>
              <Status tone={status.checks.capacity.ok ? "paid" : "hold"}>
                {status.checks.capacity.ok ? "Capacity available" : `All ${status.checks.capacity.max} demo slots in use`}
              </Status>
            </li>
          </ul>
        )}
        {down ? <p className="text-small text-ink-2 mt-3">A live run isn't available right now. The latest finished run shows a complete job with its transactions.</p> : null}
        <p className="text-small text-ink-3 mt-4">
          Live testnet scenario using a sourced LibriSpeech recording. The interruption is deliberately triggered on our own worker; inference and payments
          are real. Demo assignments expire after {status?.assignmentTtlSec ?? 45} seconds.
        </p>
      </div>
    </div>
  );
}
