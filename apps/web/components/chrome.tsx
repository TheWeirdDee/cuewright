import Link from "next/link";

export function TestnetBanner() {
  return (
    <div className="bg-surface border-b border-line text-center text-small text-ink-2 py-1.5 px-5">
      Aevum Testnet. Test tUSD8 only, no real money.
    </div>
  );
}

const NAV = [
  { href: "/demo", label: "Live demo" },
  { href: "/providers", label: "Providers" },
  { href: "/evidence", label: "Evidence" },
  { href: "/docs", label: "Docs" },
];

export function Header() {
  return (
    <header className="border-b border-line">
      <div className="mx-auto max-w-[1120px] px-5 h-16 flex items-center justify-between gap-6">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-[-0.01em]" aria-label="Cuewright home">
          <Mark />
          Cuewright
        </Link>
        <nav aria-label="Main" className="flex items-center gap-5 text-small text-ink-2">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className="hover:text-ink transition-colors duration-150 max-sm:hidden">
              {n.label}
            </Link>
          ))}
          <Link href="/app" className="btn btn-secondary h-9 px-3.5 text-small">
            Open app
          </Link>
        </nav>
      </div>
    </header>
  );
}

/** Wordmark glyph: a cue bar split into segments, one filled. */
function Mark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <rect x="1" y="7" width="6" height="8" rx="1.5" fill="#0E0F11" />
      <rect x="8.5" y="7" width="6" height="8" rx="1.5" fill="none" stroke="#0E0F11" strokeWidth="1.5" />
      <rect x="16" y="7" width="5" height="8" rx="1.5" fill="#B4572A" />
    </svg>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-line mt-20">
      <div className="mx-auto max-w-[1120px] px-5 py-8 flex flex-wrap items-center justify-between gap-4 text-small text-ink-2">
        <p>Aevum Testnet. Test tUSD8 only, no real money.</p>
        <nav aria-label="Footer" className="flex gap-5">
          <a className="hover:text-ink" href="https://github.com/TheWeirdDee/cuewright" target="_blank" rel="noreferrer">
            GitHub
          </a>
          <Link className="hover:text-ink" href="/evidence">
            Evidence
          </Link>
          <Link className="hover:text-ink" href="/docs">
            Docs
          </Link>
          <Link className="hover:text-ink" href="/provider">
            Run a transcription worker
          </Link>
        </nav>
      </div>
    </footer>
  );
}
