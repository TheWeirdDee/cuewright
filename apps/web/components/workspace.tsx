"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { api, setCsrf } from "@/lib/api";
import { useMe } from "@/lib/session";
import { addressUrl, shortHash } from "@/lib/format";
import { Mark } from "./mark";
import { useNavMotion } from "./nav-motion";

type Item = { href: string; label: string; icon: keyof typeof ICONS; exact?: boolean; external?: boolean };

const GROUPS: { title: string | null; items: Item[] }[] = [
  {
    title: null,
    items: [
      { href: "/app/jobs/new", label: "New subtitles", icon: "plus", exact: true },
      { href: "/app", label: "Your jobs", icon: "list" },
    ],
  },
  {
    title: "For developers",
    items: [
      { href: "/app/keys", label: "Agent keys", icon: "key" },
      { href: "/preview", label: "Paid preview (x402)", icon: "bolt" },
      { href: "/docs", label: "Docs", icon: "book" },
    ],
  },
  {
    title: "For providers",
    items: [
      { href: "/provider", label: "Run a worker", icon: "cpu" },
      { href: "/providers", label: "Provider list", icon: "users" },
    ],
  },
  {
    title: "Proof",
    items: [
      { href: "/demo", label: "Run the live demo", icon: "play" },
      { href: "/evidence", label: "Evidence", icon: "check" },
    ],
  },
];

const ICONS = {
  plus: "M9 3v12M3 9h12",
  list: "M3 5h12M3 9h12M3 13h8",
  key: "M11.5 3.5a3 3 0 1 1-2.6 4.5L3 14v1.5h2V14h1.5v-1.5H8l1.4-1.4A3 3 0 0 1 11.5 3.5z",
  bolt: "M10 2L4 10h4.5L8 16l6-8H9.5L10 2z",
  book: "M3 3.5h4.5A1.5 1.5 0 0 1 9 5v10a1.5 1.5 0 0 0-1.5-1.5H3V3.5zM15 3.5h-4.5A1.5 1.5 0 0 0 9 5v10a1.5 1.5 0 0 1 1.5-1.5H15V3.5z",
  cpu: "M5 5h8v8H5zM7.5 2v3M10.5 2v3M7.5 13v3M10.5 13v3M2 7.5h3M2 10.5h3M13 7.5h3M13 10.5h3",
  users: "M6.5 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM2 15c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M12 4a2.5 2.5 0 0 1 0 4.5M13.5 11c1.6.4 2.5 1.8 2.5 4",
  play: "M5 3.5v11l9-5.5-9-5.5z",
  check: "M3.5 9.5l3.5 3.5 7.5-8",
} as const;

function isActive(path: string, it: Item) {
  if (it.exact) return path === it.href;
  if (it.href === "/app") return path === "/app" || (path.startsWith("/app/jobs/") && path !== "/app/jobs/new");
  return path === it.href || path.startsWith(`${it.href}/`);
}

/** The signed-in workspace: its own sidebar instead of the marketing header and footer. */
export function Workspace({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { menu, trigger } = useNavMotion(open, close, 1024);
  useEffect(() => setOpen(false), [path]);

  const nav = (
    <nav aria-label="Workspace" className="flex flex-col gap-4">
      {GROUPS.map((g, gi) => (
        <div key={gi}>
          {g.title ? <p className="px-3 mb-1.5 text-[11px] uppercase tracking-[0.08em] text-ink-3">{g.title}</p> : null}
          <ul className="flex flex-col gap-0.5">
            {g.items.map((it) => {
              const on = isActive(path, it);
              return (
                <li key={it.href}>
                  <Link
                    href={it.href}
                    aria-current={on ? "page" : undefined}
                    className={`flex items-center gap-2.5 rounded-lg px-3 min-h-11 py-2 text-[16px] font-semibold tracking-[-0.025em] transition-colors duration-150 ${
                      on ? "bg-raise text-ink border border-line-2" : "text-ink-2 hover:text-ink hover:bg-surface border border-transparent"
                    }`}
                  >
                    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
                      <path d={ICONS[it.icon]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {it.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[280px_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside className="max-lg:hidden sticky top-0 h-dvh flex flex-col border-r border-line bg-chrome px-3 py-4">
        <Link href="/" className="flex items-center gap-2.5 px-3 h-10 text-[22px] font-bold tracking-[-0.045em]" aria-label="Cuewright home">
          <Mark /> Cuewright
        </Link>
        <div data-lenis-prevent className="mt-4 flex-1 min-h-0 overflow-y-auto">{nav}</div>
        <Account />
      </aside>

      {/* Mobile top bar */}
      <div className="lg:hidden sticky top-0 z-40 border-b border-line bg-black/80 backdrop-blur-xl">
        <div className="flex items-center justify-between h-16 px-4">
          <Link href="/" className="flex items-center gap-2 text-[21px] font-bold tracking-[-0.045em]">
            <Mark /> Cuewright
          </Link>
          <button
            type="button"
            ref={trigger}
            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line-2 bg-raise"
            aria-expanded={open}
            aria-controls="ws-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d={open ? "M4 4l10 10M14 4L4 14" : "M3 6h12M3 12h12"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {open ? (
          <div ref={menu} id="ws-nav" data-lenis-prevent className="mobile-menu border-t border-line px-3 pt-4 pb-6">
            {nav}
            <div className="mt-4">
              <Account />
            </div>
          </div>
        ) : null}
      </div>

      <div className="min-w-0 flex flex-col">
        <div className="border-b border-line bg-chrome/60 text-[12px] text-ink-3 px-4 sm:px-5 min-h-10 py-2 flex items-center gap-2 leading-5">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-hold" aria-hidden="true" />
          Aevum Testnet. Test tUSD8 only, no real money.
        </div>
        <div className="px-4 sm:px-6 pt-5 flex flex-wrap items-center gap-3" aria-label="Page navigation">
          {path !== "/app" ? <Link href="/app" className="inline-flex min-h-11 items-center gap-2 text-[15px] font-semibold text-ink-2 hover:text-ink"><span aria-hidden="true">&larr;</span> Back to your jobs</Link> : <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-[15px] font-semibold text-ink-2 hover:text-ink"><span aria-hidden="true">&larr;</span> Back to home</Link>}
        </div>
        <div className="flex-1 pb-16">{children}</div>
      </div>
    </div>
  );
}

function Account() {
  const me = useMe();
  const qc = useQueryClient();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  if (me.isError && !me.data) {
    return <p className="px-3 py-3 text-[13px] text-ink-3 border-t border-line">We couldn&apos;t check your sign-in. Trying again may help.</p>;
  }
  if (!me.data) {
    return <p className="px-3 py-3 text-[13px] text-ink-3 border-t border-line">Not signed in. Connect a wallet on any page to start.</p>;
  }
  const signOut = async () => {
    setFailed(false);
    try {
      await api("/v1/auth/logout", { method: "POST" });
    } catch {
      // Saying "signed out" while the session still works would be unsafe on a shared computer.
      return setFailed(true);
    }
    setCsrf(null);
    await qc.invalidateQueries();
    router.push("/app");
  };
  return (
    <div className="border-t border-line pt-3 px-3">
      <p className="text-[11px] uppercase tracking-[0.08em] text-ink-3">{me.data.isDemo ? "Demo test wallet" : "Signed in"}</p>
      <a className="mono text-[13px] text-ink hover:text-copper" href={addressUrl(me.data.wallet)} target="_blank" rel="noreferrer" title={me.data.wallet}>
        {shortHash(me.data.wallet)} ↗
      </a>
      <p className="text-[12px] text-ink-3 mt-0.5">Aevum Testnet · chain 44005</p>
      <button className="mt-2 min-h-11 text-[15px] font-semibold text-ink-2 hover:text-ink" onClick={() => void signOut()}>
        Sign out
      </button>
      {failed ? <p role="alert" className="text-[12px] text-fail mt-1">You&apos;re still signed in: we couldn&apos;t reach the server. Try again.</p> : null}
    </div>
  );
}
