"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { ErrorNote, Spinner } from "./ui";

/** In place of content the server couldn't load, so an outage never reads as "there is nothing here". */
export function Unavailable({ what }: { what: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return busy ? (
    <Spinner label="Trying again…" />
  ) : (
    <ErrorNote title={`We couldn't load ${what}`} message="The service may be restarting. Try again in a minute." onRetry={() => start(() => router.refresh())} />
  );
}
