"use client";

import { useEffect, useRef } from "react";
import { gsap } from "gsap";

/** Native scrolling and keyboard navigation remain available throughout the entrance. */
export function useNavMotion(open: boolean, close: () => void, breakpoint: number) {
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || !menu.current) return;
    const panel = menu.current;
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(panel, { opacity: 0, y: -10 }, { opacity: 1, y: 0, duration: .35, ease: "power3.out", clearProps: "transform,opacity" });
      gsap.fromTo(panel.querySelectorAll("nav a, li a"), { opacity: 0, x: -14 }, { opacity: 1, x: 0, stagger: .035, duration: .4, ease: "power3.out", clearProps: "transform,opacity" });
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { close(); trigger.current?.focus(); }
    };
    const onClick = (event: MouseEvent) => {
      if ((event.target as HTMLElement).closest("a")) close();
    };
    const wide = window.matchMedia(`(min-width: ${breakpoint}px)`);
    const onWide = () => { if (wide.matches) close(); };
    window.addEventListener("keydown", onKey);
    panel.addEventListener("click", onClick);
    wide.addEventListener("change", onWide);
    return () => {
      media.revert();
      window.removeEventListener("keydown", onKey);
      panel.removeEventListener("click", onClick);
      wide.removeEventListener("change", onWide);
    };
  }, [open, close, breakpoint]);
  return { menu, trigger };
}
