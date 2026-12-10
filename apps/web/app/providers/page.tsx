import type { Metadata } from "next";
import Link from "next/link";
import { tusd8 } from "@/lib/format";
import { serverRead } from "@/lib/server";
import { Unavailable } from "@/components/unavailable";
import { HashServer } from "@/components/hash-server";

export const metadata: Metadata = { title: "Providers" };
export const revalidate = 10;

interface Provider {
  id: string;
  slug: string;
  display_name: string;
  operator_note: string;
  payout_wallet: string;
  price_atomic_per_min: string;
  min_atomic: string;
  model_id: string;
  model_revision: string;
  registry_tx: string | null;
  identity_status: string;
  online: boolean;
  paused: boolean;
  accepted: number;
  expired: number;
  rejected: number;
  identity: {
    agentId: string;
    registry: string;
    owner: string;
    agentWallet: string;
    tokenURI: string;
    payoutMatches: boolean;
    reputation: { count: number; averageAcceptedPercent: number | null; client: string };
    urls: { registry: string; tx: string | null };
  } | null;
}

const IDENTITY: Record<string, string> = {
  identity_linked: "ERC-8004 identity registered",
  registry_confirmed: "Payout wallet verified",
  unregistered: "Identity unavailable - application registration only",
};

export default async function Providers() {
  const read = await serverRead<{ data: Provider[] }>("/v1/providers", 10);
  const r = read.ok ? read.data : null;
  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-h1">Providers</h1>
          <p className="text-ink-2 mt-3 max-w-[640px]">
            Transcription workers registered on Aevum. Prices are what each worker publishes; identity and reputation are read live from the
            ERC-8004 registries on Aevum Testnet (self-deployed reference contracts, not a QDay service).
          </p>
        </div>
        <Link className="btn btn-secondary" href="/provider">
          Run a transcription worker
        </Link>
      </div>
      {!r ? (
        <div className="mt-8">
          <Unavailable what="the providers" />
        </div>
      ) : r.data.length === 0 ? (
        <p className="well p-5 mt-8 text-small text-ink-2">No providers are registered yet.</p>
      ) : (
        <ul className="grid md:grid-cols-2 gap-4 mt-8">
          {r.data.map((p) => (
            <li key={p.id} className="panel p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-medium">{p.display_name}</h2>
                  <p className="text-small text-ink-2 mt-1">{p.operator_note}</p>
                </div>
                <span className={`text-small font-medium shrink-0 ${p.online && !p.paused ? "text-paid" : "text-ink-2"}`}>{p.paused ? "Paused" : p.online ? "Online" : "Offline"}</span>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 mt-4 text-small">
                <dt className="text-ink-2">Price per audio minute</dt>
                <dd className="mono">{tusd8(p.price_atomic_per_min)}</dd>
                <dt className="text-ink-2">Minimum per segment</dt>
                <dd className="mono">{tusd8(p.min_atomic)}</dd>
                <dt className="text-ink-2">Model</dt>
                <dd className="mono break-all">
                  {p.model_id}@{p.model_revision.slice(0, 7)}
                </dd>
                <dt className="text-ink-2">Identity</dt>
                <dd>
                  {p.identity ? (
                    <>
                      <a className="link" href={p.identity.tokenURI} target="_blank" rel="noreferrer">
                        ERC-8004 agent #{p.identity.agentId}
                      </a>{" "}
                      <a className="text-ink-3 hover:text-ink text-[12px]" href={p.identity.urls.registry} target="_blank" rel="noreferrer">
                        registry ↗
                      </a>
                    </>
                  ) : (
                    IDENTITY[p.identity_status] ?? p.identity_status
                  )}
                </dd>
                {p.identity ? (
                  <>
                    <dt className="text-ink-2">Payout binding</dt>
                    <dd className={p.identity.payoutMatches ? "text-paid" : "text-hold"}>
                      {p.identity.payoutMatches ? "agentWallet matches the ProviderRegistry payout" : "agentWallet differs from the payout wallet"}
                    </dd>
                    <dt className="text-ink-2">On-chain reputation</dt>
                    <dd>
                      {p.identity.reputation.count
                        ? `${p.identity.reputation.averageAcceptedPercent?.toFixed(0)}% accepted on average over ${p.identity.reputation.count} job${p.identity.reputation.count === 1 ? "" : "s"}`
                        : "No feedback recorded yet"}
                      <span className="text-ink-3"> · from Cuewright&apos;s agent</span>
                    </dd>
                  </>
                ) : null}
                <dt className="text-ink-2">Registration</dt>
                <dd>{p.registry_tx ? <HashServer value={p.registry_tx} /> : <span className="text-ink-3">not recorded</span>}</dd>
                <dt className="text-ink-2">Record here</dt>
                <dd>
                  {p.accepted} paid · {p.expired} expired · {p.rejected} not accepted
                </dd>
              </dl>
              <p className="text-small text-ink-3 mt-3">Identity does not guarantee quality. Payouts follow the ProviderRegistry binding, never this identity.</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
