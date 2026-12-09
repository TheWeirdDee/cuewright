"use client";

import { usePathname } from "next/navigation";

/** The marketing header and footer belong to the public site; the /app workspace has its own navigation. */
export function SiteOnly({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return path === "/app" || path.startsWith("/app/") ? null : <>{children}</>;
}
