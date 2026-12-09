"use client";

import { useEffect, useRef, useState } from "react";
import type { SegmentView } from "@/lib/segments";
import { range, tusd8 } from "@/lib/format";
import { Glyph } from "./ui";

const TONE_BORDER = { paid: "border-paid", hold: "border-hold", fail: "border-fail", work: "border-ink", idle: "border-line" } as const;
const TONE_TEXT = { paid: "text-paid", hold: "text-hold", fail: "text-fail", work: "text-ink", idle: "text-ink-2" } as const;

/** Counts an amount up once when it first appears (skipped under reduced motion). */
function CountUp({ atomic }: { atomic: string }) {
  const target = Number(atomic);
  const [shown, setShown] = useState(target);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    started.current = true;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 420);
      setShown(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return <span className="mono">{tusd8(shown)}</span>;
}

function Waveform({ peaks }: { peaks: [number, number][] }) {
  if (!peaks.length) return null;
  const w = peaks.length;
  const path = peaks.map(([lo, hi], i) => `M${i} ${20 - hi * 18}V${20 - lo * 18}`).join("");
  return (
    <svg className="absolute inset-0 w-full h-full" viewBox={`0 0 ${w} 40`} preserveAspectRatio="none" aria-hidden="true">
      <path d={path} stroke="#E4E4E0" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function SegmentTimeline({
  views,
  durationMs,
  peaks,
  selected,
  onSelect,
  ttlSec,
}: {
  views: SegmentView[];
  durationMs: number;
  peaks: [number, number][];
  selected: number | null;
  onSelect: (i: number) => void;
  ttlSec: number;
}) {
  const now = Date.now() / 1000;
  return (
    <div>
      <div className="overflow-x-auto">
        <div className="relative min-w-[720px]">
          <div className="absolute inset-x-0 top-0 h-[96px] pointer-events-none">
            <Waveform peaks={peaks} />
          </div>
          <ol className="relative flex gap-1.5" aria-label="Segments">
            {views.map((v) => {
              const pct = (v.segment.durationMs / Math.max(1, durationMs)) * 100;
              const isSel = selected === v.segment.index;
              const older = v.attempts.filter((a) => a.attempt !== v.current);
              return (
                <li key={v.segment.index} style={{ flexBasis: `${pct}%` }} className="min-w-0 flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSelect(v.segment.index)}
                    aria-pressed={isSel}
                    aria-label={`Segment ${v.segment.index + 1}, ${range(v.segment.startMs, v.segment.endMs)}, ${v.label}${v.current ? `, ${v.current.provider.name}` : ""}`}
                    className={`relative h-[96px] w-full text-left rounded-[8px] border px-2.5 py-2 transition-colors duration-150 overflow-hidden
                      ${TONE_BORDER[v.tone]} ${v.tone === "paid" ? "bg-paid text-white [animation:fill-in_420ms_ease-out]" : "bg-white/80"}
                      ${isSel ? "outline outline-1 outline-offset-2 outline-copper" : ""}`}
                  >
                    <span className={`block mono ${v.tone === "paid" ? "text-white/80" : "text-ink-2"}`}>{range(v.segment.startMs, v.segment.endMs)}</span>
                    <span className={`mt-1 flex items-center gap-1.5 text-small font-medium ${v.tone === "paid" ? "text-white" : TONE_TEXT[v.tone]}`}>
                      <Glyph tone={v.tone} className={v.tone === "paid" ? "text-white" : ""} />
                      <span className="truncate">{v.label}</span>
                    </span>
                    {v.current ? (
                      <span className={`block text-small truncate ${v.tone === "paid" ? "text-white/90" : "text-ink-2"}`}>{v.current.provider.name}</span>
                    ) : null}
                    {v.paidAtomic ? (
                      <span className="block text-small text-white">
                        <CountUp atomic={v.paidAtomic} />
                      </span>
                    ) : null}
                    {v.stalled && v.current ? (
                      <span
                        className="absolute left-0 bottom-0 h-[3px] w-full bg-hold origin-left"
                        style={{
                          animation: `drain ${Math.max(0, v.current.chainDeadline - now)}s linear forwards`,
                          transform: `scaleX(${Math.max(0, Math.min(1, (v.current.chainDeadline - now) / Math.max(1, ttlSec)))})`,
                        }}
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                  {older.length ? (
                    <ul className="flex flex-col gap-1" aria-label={`Earlier attempts on segment ${v.segment.index + 1}`}>
                      {older.map((o) => (
                        <li key={o.attempt.id} className="rounded-[8px] border border-line px-2.5 py-1.5 text-small text-ink-2">
                          <span className="block truncate">{o.attempt.provider.name}</span>
                          <span className={`flex items-center gap-1.5 ${TONE_TEXT[o.tone]}`}>
                            <Glyph tone={o.tone} />
                            <span className={o.superseded ? "line-through decoration-1" : ""}>{o.label}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      {/* Accessible list alternative (also the mobile view below the scrollable timeline). */}
      <ul className="sr-only" aria-live="polite">
        {views.map((v) => (
          <li key={v.segment.index}>
            Segment {v.segment.index + 1}, {range(v.segment.startMs, v.segment.endMs)}: {v.label}
            {v.current ? `, ${v.current.provider.name}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
