"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { gsap } from "gsap";

export function PageMotion() {
  const path = usePathname();
  useEffect(() => {
    const media = gsap.matchMedia();
    let observer: MutationObserver | undefined;
    media.add("(prefers-reduced-motion: no-preference)", () => {
      let animation: gsap.core.Tween | undefined;
      const reveal = () => {
        const heading = document.querySelector("#main h1");
        if (!heading) return;
        observer?.disconnect();
        animation = gsap.fromTo(heading, { y: 18, opacity: .25 }, { y: 0, opacity: 1, duration: .65, ease: "power3.out", clearProps: "transform,opacity" });
      };
      observer = new MutationObserver(reveal);
      observer.observe(document.querySelector("#main") || document.body, { childList: true, subtree: true });
      reveal();
      return () => { observer?.disconnect(); animation?.revert(); };
    });
    return () => { observer?.disconnect(); media.revert(); };
  }, [path]);
  return null;
}
