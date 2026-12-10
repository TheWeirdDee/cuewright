"use client";

import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useMe, type Me } from "@/lib/session";
import { ErrorNote, Spinner } from "./ui";
import { SignIn } from "./wallet";

/** Shows its children to a signed-in visitor. An outage says so, and never looks like being signed out. */
export function RequireUser({ children }: { children: (me: Me) => ReactNode }) {
  const me = useMe();
  const qc = useQueryClient();
  if (me.data) return <>{children(me.data)}</>;
  if (me.isLoading) return <Spinner label="Loading…" />;
  if (me.isError) return <ErrorNote error={me.error} onRetry={() => void me.refetch()} />;
  return <SignIn onSignedIn={() => void qc.invalidateQueries()} />;
}
