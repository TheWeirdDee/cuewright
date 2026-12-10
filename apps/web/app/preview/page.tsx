"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, getAddress, toHex, type Hex } from "viem";
import { useAccount, useConnect, useReadContract, useSignTypedData, useSwitchChain } from "wagmi";
import { api, errorFrom, request } from "@/lib/api";
import { PlainError } from "@/lib/errors";
import { aevum, TUSD8 } from "@/lib/wallet";
import { addressUrl, clock, shortHash, tusd8, txUrl } from "@/lib/format";
import { ErrorNote, Spinner, Status } from "@/components/ui";

interface Info {
  enabled: boolean;
  network: string;
  asset: string;
  payTo: string | null;
  price: { atomic: string; display: string };
  facilitator: { kind: string; url: string; signer: string | null };
  samples: { id: string; title: string; durationMs: number; license: string }[];
}
interface Order {
  id: string;
  state: string;
  price: { atomic: string; display: string };
  payTo: string;
  network: string;
  asset: string;
  challengeExpiresAt: string;
  previewSha256: string;
  txHash: string | null;
  resourceUrl: string;
}
interface Requirement { scheme: string; network: string; amount: string; asset: string; payTo: string; maxTimeoutSeconds: number; extra: { name: string; version: string } }
interface PaymentRequired { x402Version: number; error?: string; resource: { url: string }; accepts: Requirement[]; extensions?: Record<string, unknown> }
interface Settlement { success: boolean; transaction: string; network: string; payer?: string; errorReason?: string; errorMessage?: string }
interface Preview { language: string; window: { startMs: number; endMs: number }; cues: { startMs: number; endMs: number; text: string }[]; model: { id: string; revision: string } }

const b64 = {
  enc: (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))),
  dec: <T,>(s: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)))) as T,
};
const REASONS: Record<string, string> = {
  insufficient_funds: "Your wallet doesn't hold enough tUSD8 for this preview.",
  invalid_exact_evm_payload_signature: "The signature didn't match your wallet. Try again.",
  invalid_exact_evm_payload_authorization_valid_before: "The payment authorization expired before it was used. Try again.",
  invalid_transaction_state: "That authorization was already used. Try again to sign a fresh one.",
};

export default function PreviewPage() {
  const info = useQuery({ queryKey: ["preview-info"], queryFn: () => api<{ data: Info }>("/v1/preview").then((r) => r.data) });
  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-16 pb-24 grid gap-10">
      <div className="max-w-[680px]">
        <p className="text-small text-ink-2">Paid preview · x402</p>
        <h1 className="text-h1 mt-1">Buy a 15-second subtitle preview</h1>
        <p className="text-ink-2 mt-3">
          Needs a wallet with test tUSD8. Pick up to 15 seconds of a sample recording. Cuewright transcribes it first, then asks a fixed price over{" "}
          <a className="underline" href="https://github.com/x402-foundation/x402" target="_blank" rel="noreferrer">x402</a>. You sign one
          tUSD8 transfer for exactly that price to the preview provider, and the captions unlock. Repeating the request never charges twice.
          This is separate from caption jobs and never touches a job&apos;s budget.
        </p>
      </div>
      {info.isLoading ? <Spinner label="Loading…" /> : null}
      {info.error ? <ErrorNote error={info.error} onRetry={() => void info.refetch()} /> : null}
      {info.data && !info.data.enabled ? <p className="well p-5 text-small text-ink-2">Paid previews aren&apos;t enabled on this deployment.</p> : null}
      {info.data?.enabled ? <Buy info={info.data} /> : null}
    </div>
  );
}

function Buy({ info }: { info: Info }) {
  const { address, chainId, isConnected } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const [sampleId, setSampleId] = useState(info.samples[0]?.id ?? "");
  const [startSec, setStartSec] = useState(0);
  const [order, setOrder] = useState<Order | null>(null);
  const [required, setRequired] = useState<PaymentRequired | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{ preview: Preview; settlement: Settlement | null } | null>(null);
  const sample = info.samples.find((s) => s.id === sampleId);
  const wallets = connectors.filter((c) => c.id !== "injected").length ? connectors.filter((c) => c.id !== "injected") : connectors;
  const balance = useReadContract({ address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, chainId: aevum.id, query: { enabled: !!address } });

  const sent = useRef<{ orderId: string; header: string } | null>(null);

  // A preview paid earlier from this browser can be retrieved again with the same payment, at no charge.
  useEffect(() => { setResult(null); setRequired(null); setOrder(null); }, [sampleId, startSec]);

  async function prepare() {
    setError(null);
    setResult(null);
    try {
      setStep("Transcribing the clip. This takes a few seconds, and nothing is charged yet.");
      const o = await api<{ data: Order }>("/v1/preview/orders", { method: "POST", json: { sampleId, startMs: startSec * 1000, durationMs: 15_000 } });
      setOrder(o.data);
      const r = await request(o.data.resourceUrl.replace(/^https?:\/\/[^/]+/, ""));
      const h = r.headers.get("payment-required");
      if (r.status !== 402 || !h) throw r.status >= 400 && r.status !== 402 ? await errorFrom(r) : new PlainError("We couldn't get the price", "Nothing was charged. Try again.");
      setRequired(b64.dec<PaymentRequired>(h));
      setStep(null);
    } catch (e) {
      setStep(null);
      setOrder(null);
      setError(e);
    }
  }

  async function pay() {
    if (!order || !required) return;
    const req = required.accepts.find((a) => a.scheme === "exact" && a.network === `eip155:${aevum.id}` && getAddress(a.asset) === getAddress(TUSD8));
    if (!req) return setError(new PlainError("This page can't pay for that preview", "It asks for a kind of payment we don't support here. Nothing was charged."));
    setError(null);
    try {
      // A payment already signed for this order is sent again rather than signed again, so it can't be charged twice.
      const header = sent.current?.orderId === order.id ? sent.current.header : await signPayment(req, required);
      sent.current = { orderId: order.id, header };
      await collect(order, header);
    } catch (e) {
      setStep(null);
      setError(e);
    }
  }

  async function signPayment(req: Requirement, required: PaymentRequired): Promise<string> {
      let from = address;
      if (!isConnected) {
        const w = wallets[0];
        if (!w) throw new PlainError("No wallet found in this browser", "Install MetaMask and reload this page. On a phone, open this page in your wallet app's browser.");
        setStep(`Waiting for ${w.name}…`);
        from = (await connectAsync({ connector: w })).accounts[0];
      }
      if (chainId !== aevum.id) {
        setStep("Approve switching to Aevum Testnet in your wallet.");
        await switchChainAsync({ chainId: aevum.id });
      }
      if (!from) throw new PlainError("Your wallet isn't connected", "Unlock it, choose an account and try again.");
      const now = Math.floor(Date.now() / 1000);
      const authorization = {
        from: getAddress(from), to: getAddress(req.payTo), value: req.amount,
        validAfter: String(now - 5), validBefore: String(now + Math.min(req.maxTimeoutSeconds, 600)),
        nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
      };
      setStep(`Sign the tUSD8 transfer of ${tusd8(req.amount)} to the preview provider.`);
      const signature: Hex = await signTypedDataAsync({
        domain: { name: req.extra.name, version: req.extra.version, chainId: aevum.id, verifyingContract: getAddress(req.asset) },
        types: { TransferWithAuthorization: [
          { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
        ] },
        primaryType: "TransferWithAuthorization",
        message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore), nonce: authorization.nonce as Hex },
      });
      return b64.enc({ x402Version: 2, resource: required.resource, accepted: req, payload: { signature, authorization }, extensions: required.extensions ?? {} });
  }

  async function collect(order: Order, header: string) {
      try {
        localStorage.setItem(`cw_preview_${order.id}`, header);
      } catch {
        /* storage blocked: the payment still works */
      }
      const url = order.resourceUrl.replace(/^https?:\/\/[^/]+/, "");
      for (let i = 0; i < 12; i++) {
        setStep(i === 0 ? "Settling on Aevum through the self-hosted x402 facilitator…" : "Waiting for the transfer to confirm…");
        let r: Response;
        try {
          r = await request(url, { headers: { "payment-signature": header } }, 60_000);
        } catch {
          // The same signed payment can be sent again safely: it is never charged twice.
          await new Promise((res) => setTimeout(res, 5000));
          continue;
        }
        const pr = r.headers.get("payment-response");
        const settlement = pr ? b64.dec<Settlement>(pr) : null;
        if (r.status === 202) { await new Promise((res) => setTimeout(res, 5000)); continue; }
        const body = await r.json().catch(() => null);
        if (r.status >= 500) { await new Promise((res) => setTimeout(res, 5000)); continue; }
        if (r.status === 200) {
          setResult({ preview: body.data.preview, settlement });
          setStep(null);
          void balance.refetch();
          return;
        }
        const reason = settlement?.errorReason ?? body?.error ?? body?.error?.code;
        sent.current = null; // refused for good: the next try signs a fresh payment
        throw new PlainError("The payment didn't go through", REASONS[String(reason)] ?? (typeof body?.error?.message === "string" ? body.error.message : "Try again to sign a fresh payment."));
      }
      throw new PlainError("Your payment isn't confirmed yet", "Aevum may be busy. Try again checks the same payment; you won't be charged twice.");
  }

  const req = required?.accepts[0];
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_1fr] items-start">
      <div className="panel p-5 grid gap-4">
        <label className="grid gap-1.5 text-small">
          <span className="text-ink-2">Recording</span>
          <select className="field" value={sampleId} onChange={(e) => setSampleId(e.target.value)}>
            {info.samples.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        {sample ? (
          <label className="grid gap-1.5 text-small">
            <span className="text-ink-2">Start at {clock(startSec * 1000)} (15 s clip)</span>
            <input type="range" min={0} max={Math.max(0, Math.floor(sample.durationMs / 1000) - 5)} value={startSec} onChange={(e) => setStartSec(Number(e.target.value))} />
            <span className="text-ink-2">{sample.license}</span>
          </label>
        ) : null}
        <dl className="divide-y divide-line text-small">
          <Row k="Price" v={<span className="mono">{info.price.display}</span>} />
          <Row k="Paid to" v={info.payTo ? <a className="mono underline" href={addressUrl(info.payTo)} target="_blank" rel="noreferrer">{shortHash(info.payTo)}</a> : "-"} />
          <Row k="Network" v={<span className="mono">{info.network} (Aevum Testnet)</span>} />
          <Row k="Settled by" v={<span>{info.facilitator.kind}{info.facilitator.signer ? <> · <span className="mono">{shortHash(info.facilitator.signer)}</span></> : null}</span>} />
          {address ? <Row k="Your tUSD8" v={<span className="mono">{balance.data !== undefined ? tusd8(balance.data) : balance.isError ? "couldn't be read" : "…"}</span>} /> : null}
        </dl>
        <div className="flex flex-wrap gap-3">
          {!required ? (
            <button className="btn btn-primary" disabled={!!step} onClick={() => void prepare()}>Prepare preview</button>
          ) : !result ? (
            <button className="btn btn-primary" disabled={!!step} onClick={() => void pay()}>Pay {req ? tusd8(req.amount) : ""} and show captions</button>
          ) : null}
        </div>
        {step ? <Spinner label={step} /> : null}
        {error ? <ErrorNote error={error} onRetry={() => void (required ? pay() : prepare())} /> : null}
      </div>

      <div className="grid gap-4">
        {required && !result ? (
          <div className="panel p-5 grid gap-2 text-small">
            <div className="flex items-center justify-between"><p className="font-medium">HTTP 402 Payment Required</p><Status tone="hold">Unpaid</Status></div>
            <p className="text-ink-2">The captions are ready (sha256 <span className="mono">{order ? shortHash(order.previewSha256) : ""}</span>) and unlock once this settles:</p>
            <pre className="mono text-[12px] bg-surface rounded p-3 overflow-x-auto">{JSON.stringify(required.accepts[0], null, 2)}</pre>
          </div>
        ) : null}
        {result ? (
          <div className="panel p-5 grid gap-3 text-small">
            <div className="flex items-center justify-between"><p className="font-medium">Preview</p><Status tone="paid">Paid</Status></div>
            {result.settlement?.transaction ? (
              <p className="text-ink-2">Settled in <a className="mono underline" href={txUrl(result.settlement.transaction)} target="_blank" rel="noreferrer">{shortHash(result.settlement.transaction)}</a></p>
            ) : null}
            <ol className="grid gap-2">
              {result.preview.cues.map((c, i) => (
                <li key={i} className="grid grid-cols-[110px_1fr] gap-3">
                  <span className="mono text-ink-2">{clock(result.preview.window.startMs + c.startMs)}</span>
                  <span>{c.text}</span>
                </li>
              ))}
            </ol>
            <p className="text-ink-2">Model {result.preview.model.id} · language {result.preview.language}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] gap-4 py-2.5">
      <dt className="text-ink-2">{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
