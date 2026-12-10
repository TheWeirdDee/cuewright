import type { Metadata } from "next";
import { HeroFrame } from "@/components/hero-frame";
import { LatestProof } from "./latest";
import { DemoStart } from "./start";

export const metadata: Metadata = { title: "Live demo" };

const SEE = [
  { t: "A test wallet is funded for you", d: "From Cuewright's demo pool, so you need no wallet and no sign-in." },
  { t: "Two workers bid for each segment", d: "The agent assigns each short segment to a signed quote, with a deadline on Aevum." },
  { t: "We stop one of them on purpose", d: "Its assignment expires on-chain and its late result is refused. Nothing is paid for it." },
  { t: "The other worker is paid instead", d: "Finished segments stay paid. Unused budget returns to the demo pool when the job closes." },
];

export default function DemoPage() {
  return (
    <div className="mx-auto max-w-[1180px] px-3 sm:px-5">
      <HeroFrame watermark="live" className="mt-3">
        <div className="grid lg:grid-cols-[1.05fr_1fr] gap-12 px-6 sm:px-12 pt-14 pb-24 sm:pb-36 [&>*]:min-w-0">
          <div>
            <span className="pill intro">
              <span className="live-dot" aria-hidden="true" />
              Aevum Testnet · real inference, real payments
            </span>
            <h1 className="text-display max-sm:text-[44px] mt-6 intro" style={{ "--d": "60ms" } as React.CSSProperties}>
              Run a live job
            </h1>
            <p className="text-[17px] leading-[28px] text-ink-2 mt-5 max-w-[520px] intro" style={{ "--d": "120ms" } as React.CSSProperties}>
              A real subtitle job with two of our own transcription workers. It takes about three minutes, and every payment links to its transaction.
            </p>
            <div className="intro" style={{ "--d": "180ms" } as React.CSSProperties}>
              <DemoStart />
            </div>
          </div>

          <ol className="relative grid gap-3 self-start intro" style={{ "--d": "240ms" } as React.CSSProperties} aria-label="What you'll see">
            <span className="absolute left-[19px] top-6 bottom-6 w-px bg-gradient-to-b from-copper/60 via-line-2 to-transparent" aria-hidden="true" />
            {SEE.map((s, i) => (
              <li key={s.t} className="relative flex gap-4 panel card-hover p-4 pl-3 intro" style={{ "--d": `${300 + i * 80}ms` } as React.CSSProperties}>
                <span className="relative z-10 mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line-2 bg-raise mono text-[12px] text-ink-2">
                  {i + 1}
                </span>
                <div>
                  <p className="font-medium">{s.t}</p>
                  <p className="text-small text-ink-2 mt-1">{s.d}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </HeroFrame>
      <LatestProof />
    </div>
  );
}
