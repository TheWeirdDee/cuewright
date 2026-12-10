"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useBalance, useSendTransaction, useSwitchChain } from "wagmi";
import type { Hex } from "viem";
import { api, ApiError, type JobSnapshot } from "@/lib/api";
import { addressUrl, shortHash, tusd8, txUrl } from "@/lib/format";
import { aevum } from "@/lib/wallet";
import { ErrorNote, Spinner } from "./ui";

type Action = "revoke" | "cancel";
const CLOSED = ["COMPLETE", "EXPIRED", "CANCELLED"];

/**
 * What the agent is allowed to do on this job, read from the mandate the owner signed, plus the owner's
 * two on-chain controls. Both buttons send the owner's own transaction to JobSettlement; no Cuewright key
 * can perform or block them.
 */
export function AuthorityPanel({ job, ownerControls }: { job: JobSnapshot; ownerControls: boolean }) {
  const chainState = job.accounting?.state ?? null;
  const revoked = chainState === "REVOKED" || job.pauseReason === "agent_revoked";
  const closed = CLOSED.includes(job.status) || chainState === "CLOSED";
  const expiry = job.sessionExpiryAt ? new Date(job.sessionExpiryAt) : null;
  const status = closed ? "Closed" : revoked ? "Revoked by owner" : expiry && expiry.getTime() < Date.now() ? "Expired" : chainState === "OPEN" ? "Active" : "Not funded yet";

  return (
    <section className="panel p-5 sm:p-6 mt-6" aria-labelledby="authority-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Agent authority</p>
          <h2 id="authority-h" className="text-[18px] font-medium mt-1">
            What Cuewright&apos;s agent may do on this job
          </h2>
        </div>
        <span className={`pill h-7 text-[12px] ${status === "Active" ? "!text-paid" : revoked && !closed ? "!text-fail" : status === "Expired" ? "!text-hold" : ""}`}>{status}</span>
      </div>

      <dl className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4 mt-5 text-small">
        <Item k="Agent key (session key)">
          <a className="mono text-ink hover:text-copper" href={addressUrl(job.agent)} target="_blank" rel="noreferrer" title={job.agent}>
            {shortHash(job.agent)} ↗
          </a>
        </Item>
        <Item k="Spending cap">
          <span className="mono">{tusd8(job.capAtomic)}</span>
        </Item>
        <Item k="Most per segment">
          <span className="mono">{job.maxSegmentAtomic ? tusd8(job.maxSegmentAtomic) : "—"}</span>
          {job.maxAttempts ? <span className="text-ink-3"> · up to {job.maxAttempts} attempts</span> : null}
        </Item>
        <Item k="Can pay only">{job.approvedProviders?.length ? job.approvedProviders.map((p) => p.name).join(", ") : "—"}</Item>
        <Item k="Authority ends">{expiry ? expiry.toUTCString().replace(" GMT", " UTC") : "—"}</Item>
        <Item k="Acceptance signer">
          <a className="mono text-ink hover:text-copper" href={addressUrl(job.verifier)} target="_blank" rel="noreferrer" title={job.verifier}>
            {shortHash(job.verifier)} ↗
          </a>
        </Item>
      </dl>
      <p className="text-[13px] text-ink-3 mt-4">
        The contract checks every assignment and payment against the mandate you signed. The agent cannot change these limits, pay anyone outside
        this list, or touch your wallet.
      </p>

      {ownerControls && !closed && !revoked && ["ACTIVE", "REVIEW_REQUIRED", "PAUSED"].includes(job.status) ? <PauseControl job={job} /> : null}
      {ownerControls && !closed ? <OwnerActions job={job} revoked={revoked} /> : null}
    </section>
  );
}

function Item({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-ink-3 text-[12px]">{k}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

/** Stops new assignments without a transaction. Work already reserved on Aevum may still finish and be paid. */
function PauseControl({ job }: { job: JobSnapshot }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paused = job.status === "PAUSED";
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/jobs/${job.id}/${paused ? "resume" : "pause"}`, { method: "POST", json: {} });
      await qc.invalidateQueries();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Can't reach the server. Your job is unchanged.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-5 border-t border-line pt-5 grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button className="btn btn-secondary h-10" disabled={busy} onClick={() => void toggle()}>
          {busy ? (paused ? "Resuming…" : "Pausing…") : paused ? "Resume job" : "Pause job"}
        </button>
        <span className="text-[12px] text-ink-3">
          {paused ? "No new work is assigned while paused. The deadline still applies." : "Stops new assignments. Free, no wallet needed; work in progress may still finish."}
        </span>
      </div>
      {error ? <ErrorNote message={error} /> : null}
    </div>
  );
}

function OwnerActions({ job, revoked }: { job: JobSnapshot; revoked: boolean }) {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const gas = useBalance({ address, chainId: aevum.id, query: { enabled: !!address } });
  const [confirm, setConfirm] = useState<{ action: Action; to: Hex; data: Hex; explanation: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ action: Action; tx: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isOwner = !!address && address.toLowerCase() === job.owner.toLowerCase();
  const noGas = gas.data !== undefined && gas.data.value === 0n;

  async function prepare(action: Action) {
    setError(null);
    try {
      const r = await api<{ data: { to: Hex; data: Hex; explanation: string } }>(`/v1/jobs/${job.id}/owner-action-intent`, { method: "POST", json: { action } });
      setConfirm({ action, ...r.data });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Can't reach the server. Nothing was sent.");
    }
  }

  async function send() {
    if (!confirm) return;
    setError(null);
    try {
      if (chainId !== aevum.id) {
        setBusy("Switch your wallet to Aevum Testnet.");
        await switchChainAsync({ chainId: aevum.id });
      }
      setBusy("Confirm the transaction in your wallet.");
      const tx = await sendTransactionAsync({ to: confirm.to, data: confirm.data, chainId: aevum.id });
      setBusy("Recording the transaction…");
      await api(`/v1/jobs/${job.id}/owner-action`, { method: "POST", json: { txHash: tx } });
      setDone({ action: confirm.action, tx });
      setConfirm(null);
    } catch (e) {
      const msg = String((e as Error)?.message);
      setError(
        e instanceof ApiError
          ? e.message
          : /reject|denied|cancel/i.test(msg)
            ? "Nothing was sent. Your job is unchanged."
            : /insufficient funds/i.test(msg)
              ? "Your wallet needs a little tQDAY on Aevum Testnet to pay gas for this transaction."
              : "The transaction didn't go through. Your job is unchanged.",
      );
    } finally {
      setBusy(null);
    }
  }

  if (!isOwner) {
    return <p className="text-small text-ink-2 mt-5 border-t border-line pt-4">Connect the wallet that owns this job to revoke the agent or cancel.</p>;
  }

  return (
    <div className="mt-5 border-t border-line pt-5">
      {done ? (
        <p className="text-small text-paid" role="status">
          {done.action === "revoke" ? "Revocation sent." : "Cancellation sent."} It takes effect once Aevum confirms it.{" "}
          <a className="link" href={txUrl(done.tx)} target="_blank" rel="noreferrer">
            View transaction
          </a>
        </p>
      ) : confirm ? (
        <div className="well p-4 grid gap-3" role="alertdialog" aria-labelledby="confirm-h">
          <p id="confirm-h" className="font-medium">
            {confirm.action === "revoke" ? "Revoke the agent on Aevum?" : "Cancel this job and refund the unused budget?"}
          </p>
          <p className="text-small text-ink-2">{confirm.explanation}</p>
          <p className="text-[12px] text-ink-3 mono break-all">
            to {confirm.to} · data {confirm.data.slice(0, 10)}…{confirm.data.slice(-8)}
          </p>
          <div className="flex flex-wrap gap-2">
            <button className={`btn h-10 ${confirm.action === "cancel" ? "btn-accent" : "btn-primary"}`} disabled={!!busy} onClick={() => void send()}>
              {confirm.action === "revoke" ? "Revoke agent" : "Cancel and refund"}
            </button>
            <button className="btn btn-secondary h-10" disabled={!!busy} onClick={() => setConfirm(null)}>
              Keep the job running
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!revoked ? (
            <button className="btn btn-secondary h-10" onClick={() => void prepare("revoke")}>
              Revoke agent on Aevum
            </button>
          ) : null}
          <button className="btn btn-secondary h-10 hover:!border-fail/60" onClick={() => void prepare("cancel")}>
            Cancel and refund
          </button>
          <span className="text-[12px] text-ink-3">You send these yourself; they need a little tQDAY for gas.</span>
        </div>
      )}
      {noGas && !done ? <p className="text-[12px] text-hold mt-2">This wallet has no tQDAY for gas yet. Get some from the Aevum faucet first.</p> : null}
      <div className="mt-2 min-h-[20px]" aria-live="polite">
        {busy ? <Spinner label={busy} /> : null}
      </div>
      {error ? <ErrorNote message={error} /> : null}
    </div>
  );
}
