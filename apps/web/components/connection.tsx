"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** A quiet banner while the browser is offline or the service can't be reached. It clears itself on recovery. */
export function ConnectionBanner() {
  const qc = useQueryClient();
  const [offline, setOffline] = useState(false);
  const [down, setDown] = useState(false);

  useEffect(() => {
    setOffline(!navigator.onLine);
    let misses = 0;
    const on = () => {
      setOffline(false);
      void qc.invalidateQueries();
    };
    const off = () => setOffline(true);
    const reach = (e: Event) => {
      // One miss can be a blip; two in a row is worth mentioning.
      misses = (e as CustomEvent<boolean>).detail ? 0 : misses + 1;
      setDown(misses >= 2);
    };
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    window.addEventListener("cw:reachable", reach);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      window.removeEventListener("cw:reachable", reach);
    };
  }, [qc]);

  // While the service is down, keep checking whether it's back, then reload what the page shows.
  useEffect(() => {
    if (!down || offline) return;
    const t = setInterval(() => {
      void fetch("/v1/network", { cache: "no-store" }).then(
        (r) => {
          if (!r.ok) return;
          window.dispatchEvent(new CustomEvent("cw:reachable", { detail: true }));
          void qc.invalidateQueries();
        },
        () => undefined,
      );
    }, 5000);
    return () => clearInterval(t);
  }, [down, offline, qc]);

  return (
    <div role="status" aria-live="polite" className="fixed inset-x-0 bottom-0 z-50 flex justify-center px-3 pb-3 pointer-events-none">
      {offline || down ? (
        <p className="pointer-events-auto rounded-xl border border-hold/40 bg-chrome px-4 py-3 text-small max-w-[560px]">
          <span className="font-medium text-hold">{offline ? "You're offline." : "We can't reach Cuewright right now."}</span>{" "}
          <span className="text-ink-2">
            {offline ? "This page updates itself when you're back online." : "We keep trying. Jobs already running carry on without this page."}
          </span>
        </p>
      ) : null}
    </div>
  );
}
