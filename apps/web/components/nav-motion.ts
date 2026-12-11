"use client";

import { useEffect, useRef } from "react";
import { gsap } from "gsap";

/** Native scrolling and keyboard navigation remain available throughout the entrance. */
export function useNavMotion(open: boolean, close: () => void, breakpoint: number, animated = true) {
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || !menu.current) return;
    const panel = menu.current;
    const fit = () => panel.style.setProperty("--menu-top", `${Math.max(0, panel.getBoundingClientRect().top)}px`);
    fit();
    window.addEventListener("resize", fit);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      if (!animated) return;
      gsap.fromTo(panel, { opacity: 0, y: -12 }, { opacity: 1, y: 0, duration: .45, ease: "power3.out", clearProps: "transform,opacity" });
      gsap.fromTo(panel.querySelectorAll("nav a"), { opacity: 0, y: 28, rotateX: -12 }, { opacity: 1, y: 0, rotateX: 0, stagger: .055, duration: .65, ease: "power4.out", clearProps: "transform,opacity" });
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
      window.removeEventListener("resize", fit);
      panel.style.removeProperty("--menu-top");
      window.removeEventListener("keydown", onKey);
      panel.removeEventListener("click", onClick);
      wide.removeEventListener("change", onWide);
    };
  }, [open, close, breakpoint, animated]);
  return { menu, trigger };
}
