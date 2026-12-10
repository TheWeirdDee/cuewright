"use client";

import { useState } from "react";

/** A code sample that scrolls inside its own box, with a copy button. */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <div className="well overflow-hidden min-w-0">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-1.5">
        <span className="text-[12px] text-ink-3">{label}</span>
        <button type="button" className="text-[12px] text-ink-2 hover:text-ink px-2 py-1 -mr-2" onClick={() => void copy()} aria-label={`Copy: ${label}`}>
          <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}</span>
        </button>
      </div>
      <pre className="mono p-4 overflow-x-auto" tabIndex={0}>
        {code}
      </pre>
    </div>
  );
}
