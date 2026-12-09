"use client";

import { useState } from "react";
import { useAccount, useConnect, useSignMessage, useSwitchChain } from "wagmi";
import { api, ApiError, setCsrf } from "@/lib/api";
import { aevum } from "@/lib/wallet";
import { ErrorNote, Spinner } from "./ui";

/** Connect an injected wallet, switch to Aevum, and sign in with a SIWE message. Nothing here moves funds. */
export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const { address, chainId, isConnected } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasWallet = typeof window !== "undefined" && "ethereum" in window;

  async function go() {
    setError(null);
    try {
      let addr = address;
      if (!isConnected) {
        setBusy("Waiting for your wallet…");
        const c = connectors[0];
        if (!c) throw new Error("No wallet found");
        const r = await connectAsync({ connector: c, chainId: aevum.id });
        addr = r.accounts[0];
      }
      if (chainId !== aevum.id) {
        setBusy("Switch to Aevum Testnet to continue.");
        await switchChainAsync({ chainId: aevum.id });
      }
      setBusy("Sign the message in your wallet. This does not move funds.");
      const ch = await api<{ data: { message: string } }>("/v1/auth/challenge", { method: "POST", json: { address: addr, chainId: aevum.id } });
      const signature = await signMessageAsync({ message: ch.data.message });
      const v = await api<{ data: { csrfToken: string } }>("/v1/auth/verify", { method: "POST", json: { message: ch.data.message, signature } });
      setCsrf(v.data.csrfToken);
      onSignedIn();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : /reject|denied|cancel/i.test(String((e as Error)?.message)) ? "Nothing was signed and nothing was spent." : "Can't reach your wallet. Try again.";
      setError(msg);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="panel p-8 max-w-[560px]">
      <h1 className="text-h2">Sign in with your wallet</h1>
      <p className="text-ink-2 mt-2">Cuewright uses your Aevum Testnet wallet as your account. Signing in does not move funds.</p>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button className="btn btn-primary" onClick={() => void go()} disabled={!!busy || !hasWallet}>
          {isConnected ? "Sign in" : "Connect wallet"}
        </button>
        <a className="link text-small" href="/demo">
          No wallet? Run the live demo
        </a>
      </div>
      {!hasWallet ? <p className="text-small text-ink-2 mt-3">No browser wallet found. Install one that supports custom networks, or use the live demo.</p> : null}
      <div className="mt-3 min-h-[24px]" aria-live="polite">
        {busy ? <Spinner label={busy} /> : null}
      </div>
      {error ? <ErrorNote message={error} /> : null}
    </div>
  );
}
