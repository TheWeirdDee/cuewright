"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** The address this page is served from, for copy-paste commands. Renders a placeholder on the server. */
export function SiteOrigin() {
  const origin = useSyncExternalStore(noop, () => window.location.origin, () => "<site address>");
  return <>{origin}</>;
}
