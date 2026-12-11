"use client";

import { useEffect } from "react";
import type Lenis from "lenis";

/**
 * Inertial page scrolling, as in ObsidianUI's SmoothScroll block (MIT): Lenis is loaded lazily, driven by
 * requestAnimationFrame, and switched off entirely when the visitor prefers reduced motion.
 * Inner scrollers opt out with data-lenis-prevent.
 */
export function SmoothScroll() {
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let disposed = false;
    let generation = 0;
    let instance: Lenis | null = null;
    let frame: number | null = null;

    const stop = () => {
      generation++;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      instance?.destroy();
      instance = null;
    };

    const update = async () => {
      stop();
      if (disposed || preference.matches || !pointer.matches) return;
      const current = generation;
      try {
        const LenisClass = (await import("lenis")).default;
        if (disposed || preference.matches || !pointer.matches || current !== generation) return;
        instance = new LenisClass({
          duration: 1.2,
          easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
          smoothWheel: true,
          anchors: { offset: -80 },
        });
        const raf = (time: number) => {
          if (disposed || !instance || current !== generation) return;
          instance.raf(time);
          frame = requestAnimationFrame(raf);
        };
        frame = requestAnimationFrame(raf);
      } catch {
        // Native scrolling stays in place if Lenis can't load.
      }
    };

    void update();
    preference.addEventListener("change", update);
    pointer.addEventListener("change", update);
    return () => {
      disposed = true;
      preference.removeEventListener("change", update);
      pointer.removeEventListener("change", update);
      stop();
    };
  }, []);

  return null;
}
