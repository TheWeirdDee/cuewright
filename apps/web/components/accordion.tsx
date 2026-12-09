"use client";

import { useId, useState, type ReactNode } from "react";

/**
 * Single-open accordion after ObsidianUI's landing FAQ (MIT): the plus turns into a cross, the panel opens in
 * 250ms and closes in 150ms, and the open item is framed by dotted guide lines that run past its edges.
 */
export function Accordion({ items }: { items: { q: string; a: ReactNode }[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const base = useId();
  return (
    <div className="faq-items">
      {items.map((it, i) => {
        const on = open === i;
        return (
          <div key={it.q} className="faq-item" data-state={on ? "open" : "closed"}>
            <span className="faq-guides" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            <h3 className="m-0 font-normal">
              <button
                type="button"
                id={`${base}-t${i}`}
                aria-expanded={on}
                aria-controls={`${base}-p${i}`}
                className="faq-trigger"
                onClick={() => setOpen(on ? null : i)}
              >
                <span>{it.q}</span>
                <svg className="faq-plus" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M9 3v12M3 9h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
            </h3>
            <div id={`${base}-p${i}`} role="region" aria-labelledby={`${base}-t${i}`} className="faq-panel" inert={!on}>
              <div className="overflow-hidden">
                <div className="faq-answer">{it.a}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
