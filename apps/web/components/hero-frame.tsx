"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";

/** Framed hero with a cursor-following spotlight. Writes CSS variables directly, one update per frame, no re-renders. */
export function HeroFrame({ children, watermark, className = "" }: { children: ReactNode; watermark?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const frame = useRef<number | null>(null);
  const pos = useRef({ x: 0, y: 0 });
  const still = useRef(false);

  useEffect(() => {
    still.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);

  const move = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (still.current || !ref.current) return;
    pos.current = { x: e.clientX, y: e.clientY };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${pos.current.x - r.left}px`);
      el.style.setProperty("--my", `${pos.current.y - r.top}px`);
    });
  }, []);

  return (
    <div ref={ref} onMouseMove={move} className={`hero-frame ${className}`}>
      <div className="hero-rules" aria-hidden="true" />
      <div className="hero-grain" aria-hidden="true" />
      {watermark ? (
        <span className="hero-watermark" aria-hidden="true">
          {watermark}
        </span>
      ) : null}
      <div className="relative z-10">{children}</div>
    </div>
  );
}
