"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Mark } from "./mark";
import { useNavMotion } from "./nav-motion";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/evidence", label: "Evidence" },
  { href: "/preview", label: "Preview" },
  { href: "/docs", label: "Docs" },
];

const active = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

export function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { menu, trigger } = useNavMotion(open, close, 768);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  return (
    <header
      className={`sticky top-0 z-40 transition-[background-color,border-color,backdrop-filter] duration-200 border-b ${
        scrolled || open ? "bg-black/75 backdrop-blur-xl border-line" : "bg-transparent border-transparent"
      }`}
    >
      <div className="mx-auto max-w-[1180px] px-4 sm:px-5 h-16 flex items-center justify-between gap-4">
        <Link href="/" className="flex items-center gap-2.5 text-[22px] font-bold tracking-[-0.045em]" aria-label="Cuewright home">
          <Mark />
          Cuewright
        </Link>

        <nav aria-label="Main" className="max-md:hidden flex items-center gap-1 rounded-full border border-line bg-chrome/80 p-1 backdrop-blur">
          {NAV.map((n) => {
            const on = active(path, n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                aria-current={on ? "page" : undefined}
                className={`relative rounded-full px-4 py-2 text-[16px] font-semibold tracking-[-0.025em] transition-colors duration-150 ${
                  on ? "bg-raise text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] border border-line-2" : "text-ink-2 hover:text-ink border border-transparent"
                }`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <Link href="/app/jobs/new" className="max-sm:hidden btn btn-primary min-h-11 px-3 sm:px-4 text-[14px] font-semibold">
            Start a job
          </Link>
          <button
            type="button"
            ref={trigger}
            className="md:hidden inline-flex h-11 w-11 items-center justify-center rounded-xl border border-line-2 bg-raise"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="text-ink">
              <path d={open ? "M4 4l10 10M14 4L4 14" : "M3 6h12M3 12h12"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {open ? (
        <div ref={menu} id="mobile-nav" data-lenis-prevent className="mobile-menu md:hidden border-t border-line px-4 pb-6 pt-4">
        <p className="pt-3 pb-4 text-[11px] font-semibold uppercase tracking-[0.22em] text-ink-3">Explore Cuewright</p>
        <nav aria-label="Mobile">
          <ul className="grid">
            {[{ href: "/app/jobs/new", label: "Start a job" }, ...NAV, { href: "/demo", label: "Run the live demo" }, { href: "/app", label: "Your jobs" }].map((n, index) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={active(path, n.href) ? "page" : undefined}
                  className="public-menu-link text-ink"
                >
                  <span className="menu-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                  <span>{n.label}</span>
                  <svg className="menu-arrow shrink-0" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 19 19 5M5 5h14v14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        </div>
      ) : null}
    </header>
  );
}
