"use client";

import { useState, type ReactNode } from "react";
import { shortHash, txUrl } from "@/lib/format";

export type Tone = "paid" | "hold" | "fail" | "work" | "idle";

const TONE_CLASS: Record<Tone, string> = {
  paid: "text-paid",
  hold: "text-hold",
  fail: "text-fail",
  work: "text-ink",
  idle: "text-ink-2",
};

/** 14px glyphs: every status pairs colour with a word and a shape. */
export function Glyph({ tone, className = "" }: { tone: Tone; className?: string }) {
  const common = { width: 14, height: 14, viewBox: "0 0 14 14", "aria-hidden": true, className: `shrink-0 ${className}` } as const;
  switch (tone) {
    case "paid":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="6.25" fill="currentColor" />
          <path d="M4.2 7.2l1.9 1.9 3.8-4" stroke="#000" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "hold":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" fill="none" />
          <path d="M7 4v3.2l2 1.3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        </svg>
      );
    case "fail":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="6.25" fill="currentColor" />
          <path d="M4.8 4.8l4.4 4.4M9.2 4.8l-4.4 4.4" stroke="#000" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "work":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" fill="none" />
          <circle cx="7" cy="7" r="2.25" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.75" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2.5" fill="none" />
        </svg>
      );
  }
}

export function Status({ tone, children, className = "" }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-small font-medium ${TONE_CLASS[tone]} ${className}`}>
      <Glyph tone={tone} />
      {children}
    </span>
  );
}

/** First 6 and last 4 characters; copy on click; full value in the tooltip and the accessible name. */
export function Hash({ value, href, label }: { value: string; href?: string | false; label?: string }) {
  const [copied, setCopied] = useState(false);
  const link = href === false ? null : (href ?? (value.length === 66 ? txUrl(value) : null));
  return (
    <span className="inline-flex items-center gap-1.5">
      {link ? (
        <a className="mono link" href={link} target="_blank" rel="noreferrer" title={value} aria-label={`${label ?? "Transaction"} ${value}, opens explorer`}>
          {shortHash(value)}
        </a>
      ) : (
        <span className="mono" title={value} aria-label={`${label ?? "Value"} ${value}`}>
          {shortHash(value)}
        </span>
      )}
      <button
        type="button"
        className="text-ink-3 hover:text-ink transition-colors duration-150"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
        aria-label={copied ? "Copied" : `Copy ${label ?? "value"}`}
        title={copied ? "Copied" : "Copy"}
      >
        <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
          {copied ? (
            <path d="M3 7.5l2.5 2.5L11 4.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
          ) : (
            <>
              <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.3" fill="none" />
              <path d="M9.5 2.5h-6a1 1 0 00-1 1v6" stroke="currentColor" strokeWidth="1.3" fill="none" />
            </>
          )}
        </svg>
      </button>
    </span>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-small text-ink-2">
      <svg width="14" height="14" viewBox="0 0 14 14" className="animate-spin" aria-hidden="true">
        <circle cx="7" cy="7" r="5.5" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" fill="none" />
        <path d="M12.5 7A5.5 5.5 0 007 1.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>
      {label}
    </span>
  );
}

export function ErrorNote({ message, requestId, onRetry }: { message: string; requestId?: string | undefined; onRetry?: () => void }) {
  return (
    <div role="alert" className="panel p-4 flex items-start justify-between gap-4">
      <div>
        <Status tone="fail">{message}</Status>
        {requestId ? <p className="mono text-ink-3 mt-1">Reference {requestId}</p> : null}
      </div>
      {onRetry ? (
        <button className="btn btn-secondary h-9" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}
