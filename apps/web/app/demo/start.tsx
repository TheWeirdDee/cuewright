"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, setCsrf } from "@/lib/api";
import { PlainError, worthRetrying } from "@/lib/errors";
import { tusd8 } from "@/lib/format";
import { ErrorNote, Spinner, Status } from "@/components/ui";

interface DemoStatus {
  ready: boolean;
  /** Why it isn't ready, in plain words. */
  reason: string | null;
  assignmentTtlSec: number;
  capAtomic: string;
  checks: {
    pool: { ok: boolean };
    relayer: { ok: boolean };
    agent?: { ok: boolean };
    verifier?: { ok: boolean };
    daily?: { ok: boolean; used: number; max: number };
    workers: { slug: string; name: string; ok: boolean }[];
    indexer: { ok: boolean };
    capacity: { ok: boolean; active: number; max: number };
  };
}
interface DemoSession {
  status: string;
  jobId: string | null;
  expiresAt: string;
}

const LIVE = ["CREATED", "FUNDING", "READY", "RUNNING"];
const FUNDING_LIMIT_MS = 120_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The visitor's own unfinished demo session, if this browser has one. */
const mySession = () =>
  api<{ data: DemoSession }>("/v1/demo/session").then(
    (r) => (LIVE.includes(r.data.status) && new Date(r.data.expiresAt).getTime() > Date.now() ? r.data : null),
    (e) => {
      if (e instanceof ApiError && [401, 404].includes(e.status)) return null;
      throw e;
    },
  );

export function DemoStart() {
  const router = useRouter();
  // Kept current, so the button comes back by itself when a slot frees up or a worker returns.
  const status = useQuery({ queryKey: ["demo-status"], queryFn: () => api<{ data: DemoStatus }>("/v1/demo/status").then((r) => r.data), refetchInterval: 8000 });
  const session = useQuery({ queryKey: ["demo-session"], queryFn: mySession });
  const latest = useQuery({
    queryKey: ["latest-run"],
    queryFn: () => api<{ data: { runId: string } }>("/v1/evidence/latest").then((r) => r.data.runId),
  });
  const [phase, setPhase] = useState<"idle" | "session" | "funding" | "starting">("idle");
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  async function run() {
    setError(null);
    setSlow(false);
    try {
      setPhase("session");
      // With a session already under way, the server hands back the same one instead of a new test wallet.
      const s = await api<{ data: { csrf: string } }>("/v1/demo/sessions", { method: "POST", json: {} });
      setCsrf(s.data.csrf);
      setPhase("funding");
      const started = Date.now();
      let misses = 0;
      for (;;) {
        if (gone.current) return;
        let cur: DemoSession | null = null;
        try {
          cur = (await api<{ data: DemoSession }>("/v1/demo/session")).data;
          misses = 0;
        } catch (e) {
          // A dropped request or two while waiting is no reason to give up.
          if (!worthRetrying(e) || ++misses > 5) throw e;
        }
        if (cur?.status === "READY") break;
        if (cur?.jobId && cur.status === "RUNNING") return router.push(`/app/jobs/${cur.jobId}`);
        if (cur?.status === "FAILED") {
          throw new PlainError("We couldn't fund your test wallet", "The demo pool may be low. Nothing was started. You can try again, or open a finished run below.");
        }
        if (cur && ["RETURNING", "CLOSED"].includes(cur.status)) throw new PlainError("That demo session ended", "Try again to start a new one.");
        const waited = Date.now() - started;
        if (waited > FUNDING_LIMIT_MS) {
          throw new PlainError("Funding is taking longer than usual", "Aevum Testnet may be busy. Your test wallet is kept, so trying again carries on where this stopped.");
        }
        if (waited > 25_000) setSlow(true);
        await pause(1500);
      }
      setPhase("starting");
      setSlow(false);
      const r = await api<{ data: { jobId: string } }>("/v1/demo/run", { method: "POST", json: { scenario: "recovery" } });
      router.push(`/app/jobs/${r.data.jobId}`);
    } catch (e) {
      if (gone.current) return;
      // The run may have started even though the answer got lost: if so, go to it.
      const mine = await mySession().catch(() => null);
      if (mine?.jobId && mine.status === "RUNNING") return router.push(`/app/jobs/${mine.jobId}`);
      setPhase("idle");
      setError(e);
      void status.refetch();
      void session.refetch();
    }
  }

  const st = status.data;
  const busy = phase !== "idle";
  const running = session.data?.status === "RUNNING" && session.data.jobId ? session.data.jobId : null;
  // An unfinished session already holds a slot and, usually, its funds, so a full house doesn't block it.
  const resumable = !!session.data && !running;
  const blocked = !!st && !st.ready && !resumable;
  const c = st?.checks;
  return (
    <div className="mt-8">
      {running ? (
        <Link className="btn btn-primary w-full sm:w-auto" href={`/app/jobs/${running}`}>
          Go to your running demo
        </Link>
      ) : (
        <button className="btn btn-primary w-full sm:w-auto" onClick={() => void run()} disabled={busy || !st || blocked} aria-describedby="demo-state">
          {resumable ? "Continue your demo" : "Run the live demo"}
        </button>
      )}
      <div id="demo-state" className="mt-3 min-h-[24px] text-small text-ink-2" aria-live="polite">
        {phase === "session" ? <Spinner label="Creating your test session…" /> : null}
        {phase === "funding" ? (
          <Spinner label={slow ? "Still waiting for Aevum to confirm. This can take up to two minutes…" : `Funding your test wallet with ${tusd8(st?.capAtomic ?? "0")}. Usually about 15 seconds…`} />
        ) : null}
        {phase === "starting" ? <Spinner label="Locking the budget and starting the job…" /> : null}
        {!busy && status.isLoading ? <Spinner label="Checking that everything is ready…" /> : null}
      </div>

      {error ? (
        <div className="mt-4">
          <ErrorNote error={error} onRetry={() => void run()} />
        </div>
      ) : blocked && !busy ? (
        <div className="mt-4">
          <ErrorNote
            title="A live run isn't available right now"
            message={`${st.reason ?? "Part of the service isn't ready."} This page keeps checking and turns the button back on.`}
            onRetry={() => void status.refetch()}
            retryLabel={status.isFetching ? "Checking…" : "Check now"}
          />
        </div>
      ) : status.isError && !st && !busy ? (
        <div className="mt-4">
          <ErrorNote error={status.error} onRetry={() => void status.refetch()} />
        </div>
      ) : null}

      <p className="mt-4">
        {latest.data ? (
          <Link className="link" href={`/evidence/${latest.data}`}>
            Open a completed run instead
          </Link>
        ) : latest.isLoading ? (
          <span className="text-small text-ink-3">Looking for the latest completed run…</span>
        ) : (
          <Link className="link" href="/evidence">
            See past runs instead
          </Link>
        )}
      </p>

      <div className="mt-8 pt-6 border-t border-line">
        <h2 className="text-small font-medium">What a run needs</h2>
        {c ? (
          <ul className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 mt-2">
            <Check ok={c.pool.ok} yes="Demo wallet funded" no="Demo wallet low" />
            <Check ok={c.relayer.ok} yes="Network fees covered" no="Network fees run out" />
            {c.workers.map((w) => (
              <Check key={w.slug} ok={w.ok} yes={`${w.name} online`} no={`${w.name} offline`} />
            ))}
            {c.agent ? <Check ok={c.agent.ok} yes="Agent running" no="Agent restarting" /> : null}
            {c.verifier ? <Check ok={c.verifier.ok} yes="Verifier running" no="Verifier restarting" /> : null}
            <Check ok={c.indexer.ok} yes="Up to date with Aevum" no="Catching up with Aevum" />
            <Check ok={c.capacity.ok} wait yes="A demo slot is free" no={`All ${c.capacity.max} demo slots in use`} />
            {c.daily && !c.daily.ok ? <Check ok={false} wait yes="" no="Today's runs are used up" /> : null}
          </ul>
        ) : status.isLoading ? (
          <p className="text-small text-ink-3 mt-2">Checking workers, network fees and the demo wallet…</p>
        ) : (
          <p className="text-small text-ink-2 mt-2">We couldn&apos;t check. The finished run above still shows a complete job.</p>
        )}
        <p className="text-small text-ink-3 mt-4">
          Live testnet scenario using a sourced LibriSpeech recording. The interruption is deliberately triggered on our own worker; inference and payments
          are real. Demo assignments expire after {st?.assignmentTtlSec ?? 45} seconds.
        </p>
      </div>
    </div>
  );
}

function Check({ ok, yes, no, wait = false }: { ok: boolean; yes: string; no: string; wait?: boolean }) {
  return (
    <li>
      <Status tone={ok ? "paid" : wait ? "hold" : "fail"}>{ok ? yes : no}</Status>
    </li>
  );
}
