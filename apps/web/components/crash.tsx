"use client";

import { useEffect } from "react";
import { ErrorNote } from "./ui";

/** Shown when a page fails to render. */
export function Crash({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  // After a new release, an open tab can ask for files that no longer exist; only a reload fixes that.
  const stale = /ChunkLoadError|Loading chunk|dynamically imported module/i.test(`${error.name} ${error.message}`);
  return (
    <div className="mx-auto max-w-[720px] px-5 pt-16 pb-24">
      <h1 className="text-h1">{stale ? "There's a newer version of this page" : "This page hit a problem"}</h1>
      <p className="text-ink-2 mt-3 mb-6">Your jobs and your budget aren&apos;t affected. They run on our servers and on Aevum, not on this page.</p>
      <ErrorNote
        title={stale ? "Reload to get the new version" : "We couldn't show this page"}
        message={error.digest ? `If it keeps happening, quote this reference: ${error.digest}` : stale ? undefined : "Try again, or reload the page."}
        onRetry={stale ? () => window.location.reload() : retry}
        retryLabel={stale ? "Reload" : "Try again"}
        action={{ href: "/", label: "Home page" }}
      />
    </div>
  );
}
