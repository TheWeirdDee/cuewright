"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Mark } from "./mark";

const NAV = [
  { href: "/evidence", label: "Evidence" },
  { href: "/preview", label: "Preview" },
  { href: "/docs", label: "Docs" },
];

const active = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

export function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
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
        <Link href="/" className="flex items-center gap-2.5 text-[20px] font-medium tracking-[-0.045em]" aria-label="Cuewright home">
          <Mark />
          Cuewright
        </Link>

        <nav aria-label="Main" className="max-sm:hidden flex items-center gap-1 rounded-full border border-line bg-chrome/80 p-1 backdrop-blur">
          {NAV.map((n) => {
            const on = active(path, n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                aria-current={on ? "page" : undefined}
                className={`relative rounded-full px-3.5 py-1.5 text-[13px] transition-colors duration-150 ${
                  on ? "bg-raise text-ink shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] border border-line-2" : "text-ink-2 hover:text-ink border border-transparent"
                }`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <Link href="/app/jobs/new" className="btn btn-primary h-9 px-4 text-[13px]">
            Start a job
          </Link>
          <button
            type="button"
            className="sm:hidden inline-flex h-9 w-9 items-center justify-center rounded-xl border border-line-2 bg-raise"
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
        <nav id="mobile-nav" aria-label="Mobile" className="sm:hidden border-t border-line px-5 pb-5 pt-3 intro">
          <ul className="grid gap-1">
            {[...NAV, { href: "/demo", label: "Run the live demo" }, { href: "/app", label: "Your jobs" }].map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={active(path, n.href) ? "page" : undefined}
                  className={`block rounded-xl px-3 py-3 text-body ${active(path, n.href) ? "bg-raise text-ink" : "text-ink-2"}`}
                >
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
