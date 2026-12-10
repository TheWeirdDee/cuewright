"use client";

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hex } from "viem";
import { useAccount, useReadContract, useSignTypedData, useSwitchChain } from "wagmi";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { tusd8 } from "@/lib/format";
import { aevum, TUSD8, typedMessage, type TypedPayload } from "@/lib/wallet";
import { SignIn } from "@/components/wallet";
import { ErrorNote, Spinner } from "@/components/ui";

interface Intent {
  mandate: TypedPayload;
  tokenAuthorization: TypedPayload;
  display: { buying: string; mostYouCanSpend: string; canBePaid: string[]; ends: string; gas: string };
}

const key = () => crypto.randomUUID().replace(/-/g, "");

export default function Approve({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  const qc = useQueryClient();
  if (me.isLoading) return <Page><Spinner label="Loading…" /></Page>;
  if (!me.data) return <Page><SignIn onSignedIn={() => void qc.invalidateQueries()} /></Page>;
  return <Page><Body id={id} /></Page>;
}

function Body({ id }: { id: string }) {
  const router = useRouter();
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const [showRaw, setShowRaw] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);

  const intent = useQuery({
    queryKey: ["intent", id],
    queryFn: () => api<{ data: Intent }>(`/v1/jobs/${id}/funding-intent`, { method: "POST", json: {} }).then((r) => r.data),
    staleTime: Infinity,
  });
  const owner = intent.data?.mandate.message.owner as Address | undefined;
  const cap = intent.data ? BigInt(intent.data.mandate.message.cap as string) : null;
  const balance = useReadContract({
    address: TUSD8,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: owner ? [owner] : undefined,
    chainId: aevum.id,
    query: { enabled: !!owner },
  });

  if (intent.isLoading) return <Spinner label="Preparing the payment…" />;
  if (intent.error || !intent.data) return <ErrorNote message={intent.error?.message ?? "We couldn't load the latest state."} onRetry={() => void intent.refetch()} />;
  const d = intent.data.display;
  const wrongWallet = !!address && !!owner && address.toLowerCase() !== owner.toLowerCase();
  const short = balance.data !== undefined && cap !== null && balance.data < cap;

  async function sign(p: TypedPayload): Promise<Hex> {
    // Typed data arrives from the API at runtime; viem validates it again before the wallet prompt.
    const args = { domain: p.domain, types: p.types, primaryType: p.primaryType, message: typedMessage(p.types, p.primaryType, p.message) };
    return signTypedDataAsync(args as unknown as Parameters<typeof signTypedDataAsync>[0]);
  }

  async function approve() {
    if (!intent.data) return;
    setError(null);
    try {
      // An approval is valid for 15 minutes. If this page has been open longer, get fresh dates before signing; the
      // budget, workers and sections stay the same.
      let payload = intent.data;
      if (Number(payload.mandate.message.mandateExpiry) * 1000 < Date.now() + 90_000) {
        setStep("Refreshing this approval…");
        const fresh = await intent.refetch();
        if (!fresh.data) throw fresh.error ?? new Error("We couldn't refresh this approval. Try again.");
        payload = fresh.data;
      }
      if (chainId !== aevum.id) {
        setStep("Switch to Aevum Testnet to continue.");
        await switchChainAsync({ chainId: aevum.id });
      }
      setStep("Sign 1 of 2: the spending limits for this job.");
      const ownerSignature = await sign(payload.mandate);
      setStep("Sign 2 of 2: the tUSD8 transfer into escrow.");
      const tokenSignature = await sign(payload.tokenAuthorization);
      setStep("Sending to the relayer…");
      await api(`/v1/jobs/${id}/fund`, { method: "POST", idempotencyKey: key(), json: { ownerSignature, tokenSignature } });
      router.push(`/app/jobs/${id}`);
    } catch (e) {
      setStep(null);
      const msg = e instanceof Error && /reject|denied/i.test(e.message) ? new Error("You declined the signature. Nothing was spent.") : (e as Error);
      setError(msg);
    }
  }

  return (
    <div className="grid gap-8 max-w-[640px]">
      <h1 className="text-h1">Approve payment</h1>
      <dl className="panel divide-y divide-line">
        <Row k="You are buying" v={d.buying} />
        <Row k="Most you can spend" v={<span className="mono">{d.mostYouCanSpend}</span>} />
        <Row k="Who can be paid" v={d.canBePaid.join(", ")} />
        <Row k="This approval ends" v={new Date(d.ends).toUTCString()} />
        <Row k="Gas" v={d.gas} />
      </dl>
      <p className="text-small text-ink-2">
        The full amount moves into escrow. Each provider is paid only when a segment is accepted; anything unused comes back to you when the job closes.
      </p>

      {balance.data !== undefined ? (
        <p className={`text-small ${short ? "text-fail" : "text-ink-2"}`}>
          Your tUSD8 balance: <span className="mono">{tusd8(balance.data)}</span>
          {short ? ". That's less than this job's limit. Lower the budget or add test tUSD8 first." : ""}
        </p>
      ) : null}
      {wrongWallet ? <p className="text-small text-fail">Switch your wallet to the account that created this job.</p> : null}

      <div className="flex flex-wrap gap-3">
        <button className="btn btn-primary" disabled={!!step || wrongWallet || short} onClick={() => void approve()}>
          Approve {d.mostYouCanSpend}
        </button>
        <button className="btn" onClick={() => setShowRaw((s) => !s)}>
          {showRaw ? "Hide" : "Show"} what you are signing
        </button>
      </div>
      {step ? <Spinner label={step} /> : null}
      {error ? <ErrorNote message={error.message} requestId={error instanceof ApiError ? error.requestId : undefined} /> : null}

      {showRaw ? (
        <div className="grid gap-4">
          <Raw title="1. Job mandate (Cuewright escrow)" p={intent.data.mandate} />
          <Raw title="2. tUSD8 ReceiveWithAuthorization" p={intent.data.tokenAuthorization} />
        </div>
      ) : null}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid sm:grid-cols-[180px_1fr] gap-x-4 gap-y-0.5 px-5 py-3 text-small">
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0 break-words">{v}</dd>
    </div>
  );
}

function Raw({ title, p }: { title: string; p: TypedPayload }) {
  return (
    <div className="well p-4">
      <p className="text-small font-medium mb-2">{title}</p>
      <pre className="mono overflow-x-auto whitespace-pre-wrap break-all">{JSON.stringify({ domain: p.domain, primaryType: p.primaryType, message: p.message }, null, 2)}</pre>
    </div>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1180px] px-5 pt-8 pb-12">{children}</div>;
}
