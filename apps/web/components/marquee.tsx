"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A slow, endless row, built like ObsidianUI's testimonials marquee (MIT): the set is rendered twice in a
 * max-content track and shifted by half its width, it runs only while on screen, pauses on hover or focus,
 * fades into blurred edges, and becomes a static wrapped list for reduced motion.
 */
export function Marquee({ items, label, seconds = 80, reverse = false }: { items: ReactNode[]; label: string; seconds?: number; reverse?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e) el.dataset.running = String(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className="marquee" data-running="false" style={{ "--marquee-duration": `${seconds}s` } as React.CSSProperties} data-reverse={reverse || undefined}>
      <div className="marquee-track">
        <ul className="marquee-set" aria-label={label}>
          {items.map((it, i) => (
            <li key={i}>{it}</li>
          ))}
        </ul>
        <ul className="marquee-set" aria-hidden="true" inert>
          {items.map((it, i) => (
            <li key={i}>{it}</li>
          ))}
        </ul>
      </div>
      <span className="marquee-edge marquee-edge-l" aria-hidden="true" />
      <span className="marquee-edge marquee-edge-r" aria-hidden="true" />
    </div>
  );
}
