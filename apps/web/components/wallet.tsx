"use client";

import { useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignMessage, useSwitchChain, type Connector } from "wagmi";
import { api, setCsrf } from "@/lib/api";
import { explain, PlainError } from "@/lib/errors";
import { aevum } from "@/lib/wallet";
import { ErrorNote, Spinner } from "./ui";

/** Wallets known not to support custom EVM networks such as Aevum Testnet. */
const NO_CUSTOM_CHAINS = /phantom/i;

function walletList(connectors: readonly Connector[]) {
  // EIP-6963 announces each installed wallet as its own connector. The generic
  // "Injected" one is whatever wallet grabbed window.ethereum, so only keep it
  // when nothing announced itself.
  const announced = connectors.filter((c) => c.id !== "injected");
  return announced.length ? announced : connectors;
}

/** Connect a wallet the user picks, switch to Aevum, and sign in with a SIWE message. Nothing here moves funds. */
export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const { address, chainId, isConnected, connector: active } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnectAsync } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const wallets = walletList(connectors);

  async function go(picked?: Connector) {
    setError(null);
    try {
      let addr = address;
      let chain = chainId;
      if (!isConnected || (picked && picked.uid !== active?.uid)) {
        if (!picked) throw new PlainError("Choose a wallet", "Pick one of the wallets listed above.");
        if (isConnected) await disconnectAsync();
        setBusy(`Waiting for ${picked.name}…`);
        // No chainId here: asking for Aevum during connect makes some wallets fail before the user sees anything.
        const r = await connectAsync({ connector: picked });
        addr = r.accounts[0];
        chain = r.chainId;
      }
      if (chain !== aevum.id) {
        setBusy("Approve adding or switching to Aevum Testnet in your wallet.");
        try {
          await switchChainAsync({ chainId: aevum.id });
        } catch (e) {
          if (explain(e).tone === "info") throw e;
          throw new PlainError(
            "Your wallet didn't switch to Aevum Testnet",
            "Switch to it (chain 44005) in your wallet and try again. If it can't add networks, use MetaMask, Rabby or Coinbase Wallet.",
          );
        }
      }
      setBusy("Preparing your sign-in…");
      const ch = await api<{ data: { message: string } }>("/v1/auth/challenge", { method: "POST", json: { address: addr, chainId: aevum.id } });
      setBusy("Sign the message in your wallet. This does not move funds.");
      const signature = await signMessageAsync({ message: ch.data.message });
      const v = await api<{ data: { csrfToken: string } }>("/v1/auth/verify", { method: "POST", json: { message: ch.data.message, signature } });
      setCsrf(v.data.csrfToken);
      onSignedIn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="panel p-6 sm:p-8 max-w-[560px]">
      <h1 className="text-h2">Sign in with your wallet</h1>
      <p className="text-ink-2 mt-2">Cuewright uses your Aevum Testnet wallet as your account. Signing in does not move funds. To start a job you also need test tUSD8; the <a className="link" href="/docs#wallet">wallet guide</a> shows where to get it.</p>

      {isConnected ? (
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" onClick={() => void go()} disabled={!!busy}>
            Sign in with {active?.name ?? "wallet"}
          </button>
          <button className="link text-small" onClick={() => void disconnectAsync()} disabled={!!busy}>
            Use a different wallet
          </button>
        </div>
      ) : wallets.length ? (
        <div className="mt-6">
          <p className="eyebrow">Choose a wallet</p>
          <ul className="mt-3 grid gap-2">
            {wallets.map((w) => {
              const limited = NO_CUSTOM_CHAINS.test(w.name);
              return (
                <li key={w.uid}>
                  <button
                    className="well card-hover w-full flex items-center gap-3 px-4 py-3 text-left disabled:opacity-50"
                    onClick={() => void go(w)}
                    disabled={!!busy}
                  >
                    {w.icon ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={w.icon} alt="" width={28} height={28} className="rounded-md shrink-0" />
                    ) : (
                      <span className="w-7 h-7 rounded-md bg-raise shrink-0" aria-hidden="true" />
                    )}
                    <span className="flex-1 min-w-0">
                      <span className="block font-medium truncate">{w.id === "injected" ? "Browser wallet" : w.name}</span>
                      {limited ? <span className="block text-[12px] text-hold">Does not support Aevum Testnet. Pick another wallet.</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="well p-4 mt-6 text-small">
          <p className="font-medium">No wallet found in this browser</p>
          <p className="text-ink-2 mt-1">
            On a computer, install <a className="link" href="https://metamask.io/download" target="_blank" rel="noreferrer">MetaMask</a> and reload this page. On a
            phone, open this page in your wallet app&apos;s own browser.
          </p>
        </div>
      )}

      <a className="link text-small inline-block mt-5" href="/demo">
        No wallet? Run the live demo
      </a>
      <div className="mt-3 min-h-[24px]" aria-live="polite">
        {busy ? <Spinner label={busy} /> : null}
      </div>
      {error ? <ErrorNote error={error} onRetry={isConnected ? () => void go() : undefined} /> : null}
    </div>
  );
}
