import type { Metadata } from "next";
import { DemoStart } from "./start";

export const metadata: Metadata = { title: "Live demo" };

export default function DemoPage() {
  return (
    <div className="mx-auto max-w-[720px] px-5 pt-20 max-sm:pt-12">
      <div className="panel p-8 max-sm:p-5">
        <h1 className="text-h1 max-sm:text-[32px] max-sm:leading-[38px]">Run a live job</h1>
        <p className="text-ink-2 mt-3">
          A real subtitle job on Aevum Testnet with two of our own transcription workers. No sign-in and no wallet: you get your own funded test wallet for
          this session. Inference and payments are real.
        </p>
        <DemoStart />
      </div>
    </div>
  );
}
