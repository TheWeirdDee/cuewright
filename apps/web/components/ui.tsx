"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorFrom, request } from "@/lib/api";
import { explain } from "@/lib/errors";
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
          // The browser may block copying; the full value is in the tooltip either way.
          void navigator.clipboard?.writeText(value).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            },
            () => undefined,
          );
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

/**
 * Says what went wrong, what it means and what to do next. Announced to screen readers and scrolled into view, so a
 * failure never passes unnoticed. Give it the thrown `error`, or a `title` and `message` you wrote yourself.
 */
export function ErrorNote({
  error,
  title,
  message,
  onRetry,
  retryLabel = "Try again",
  action,
}: {
  error?: unknown;
  title?: string | undefined;
  message?: string | undefined;
  onRetry?: (() => void) | undefined;
  retryLabel?: string;
  action?: { href: string; label: string } | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const x = error ? explain(error) : null;
  const head = title ?? x?.title ?? "Something went wrong";
  const detail = message ?? x?.detail;
  const link = action ?? x?.link;
  const info = x?.tone === "info";
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [head, detail]);
  return (
    <div
      ref={ref}
      role={info ? "status" : "alert"}
      className={`rounded-[14px] border p-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 text-left ${info ? "border-line-2 bg-surface" : "border-fail/40 bg-fail/[0.07]"}`}
    >
      <div className="flex gap-2.5 min-w-0 flex-1 basis-[220px]">
        <Glyph tone={info ? "idle" : "fail"} className={`mt-[5px] ${info ? "text-ink-2" : "text-fail"}`} />
        <div className="min-w-0">
          <p className="font-medium break-words">{head}</p>
          {detail ? <p className="text-small text-ink-2 mt-0.5 break-words">{detail}</p> : null}
          {x?.requestId && x.tone === "fail" ? <p className="mono text-[12px] text-ink-3 mt-1 break-all">Reference {x.requestId}</p> : null}
        </div>
      </div>
      {onRetry || link ? (
        <div className="flex flex-wrap items-center gap-2">
          {link ? (
            link.href.startsWith("/") ? (
              <Link className="btn btn-secondary h-10" href={link.href}>
                {link.label}
              </Link>
            ) : (
              <a className="btn btn-secondary h-10" href={link.href} target="_blank" rel="noreferrer">
                {link.label}
              </a>
            )
          ) : null}
          {onRetry ? (
            <button type="button" className="btn btn-secondary h-10" onClick={onRetry}>
              {retryLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A download that says so when it fails, instead of opening a page of error text. */
export function DownloadButton({ href, children, className }: { href: string; children: ReactNode; className: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function go() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await request(href, {}, 60_000);
      if (!res.ok) throw await errorFrom(res);
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "subtitles.srt";
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <a
        className={className}
        href={href}
        aria-busy={busy}
        onClick={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        {busy ? "Downloading…" : children}
      </a>
      {error ? (
        <div className="basis-full max-w-[460px]">
          <ErrorNote error={error} onRetry={() => void go()} />
        </div>
      ) : null}
    </>
  );
}
