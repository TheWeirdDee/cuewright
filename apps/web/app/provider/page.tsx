import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Run a provider · Cuewright" };

const steps: { title: string; body: string; code?: string }[] = [
  {
    title: "1. Get listed",
    body: "Providers are registered on-chain by the operator during the test period: a payout wallet, a signing key, a published price per minute and a minimum per segment. You receive a provider API key once. Keep it in your secret store.",
  },
  {
    title: "2. Install the worker",
    body: "Python 3.12. The worker runs faster-whisper on CPU; the model downloads on first start.",
    code: `git clone https://github.com/TheWeirdDee/cuewright
cd cuewright/workers
python -m pip install -r requirements.txt`,
  },
  {
    title: "3. Start it",
    body: "The signing key stays on your machine, read from an encrypted keystore. The price you quote must match what is registered on-chain, or your quotes are refused.",
    code: `export CUEWRIGHT_API_URL=<site address>
export PROVIDER_API_KEY=<your key>
export PROVIDER_ROLE=PROVIDER
export PROVIDER_KEYSTORE=/path/to/signer.json
export KEYSTORE_PASSWORD_FILE=/path/to/password
export PRICE_ATOMIC_PER_MIN=45000 MIN_ATOMIC=5000
python -m cuewright_workers.provider`,
  },
  {
    title: "4. How you get paid",
    body: "You sign a quote for one segment. If the agent assigns it to you, you have a fixed window to return a signed transcript. When the verifier accepts it, the escrow pays your payout wallet directly in tUSD8. If you miss the window, the segment can go to another provider, and a late result is refused and never paid.",
  },
];

export default function ProviderPage() {
  return (
    <div className="mx-auto max-w-[880px] px-5 pt-16 pb-24 grid gap-10">
      <div>
        <h1 className="text-h1">Run a provider</h1>
        <p className="text-ink-2 mt-3">Transcribe short segments, get paid per accepted segment. Test tokens only.</p>
      </div>
      {steps.map((s) => (
        <section key={s.title} className="grid gap-3">
          <h2 className="text-h2">{s.title}</h2>
          <p className="text-small text-ink-2">{s.body}</p>
          {s.code ? <pre className="well mono p-4 overflow-x-auto">{s.code}</pre> : null}
        </section>
      ))}
      <p className="text-small text-ink-2">
        See who is live and what they charge on <Link className="link" href="/providers">Providers</Link>.
      </p>
    </div>
  );
}
