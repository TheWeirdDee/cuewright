"use client";

import { useEffect, useRef, type CSSProperties, type ElementType, type ReactNode } from "react";

/**
 * Scroll-triggered entrance, the CSS twin of ObsidianUI's `whileInView` sections: rise 16px, fade and unblur
 * over 500ms on cubic-bezier(.22,1,.36,1), once, when a third of the element is visible. Children can stagger
 * with `--d`. Without JavaScript or with reduced motion the content is simply shown.
 */
export function Reveal({
  as: Tag = "div",
  className,
  style,
  delay,
  children,
  ...rest
}: { as?: ElementType; className?: string; style?: CSSProperties; delay?: number; children: ReactNode } & Record<string, unknown>) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.dataset.in = "";
          io.disconnect();
        }
      },
      { threshold: 0.2, rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <Tag ref={ref} data-reveal="" className={className} style={delay ? ({ ...style, "--d": `${delay}ms` } as CSSProperties) : style} {...rest}>
      {children}
    </Tag>
  );
}
