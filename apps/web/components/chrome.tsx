import Link from "next/link";
import { Mark } from "./mark";
export { Header } from "./nav";

const REPO = "https://github.com/TheWeirdDee/cuewright";
const SETTLEMENT = "https://explorer-test.qday.info/address/0x89B73619781bcf965C932fee7EFd8454aF271bB7";

export function TestnetBanner() {
  return (
    <div className="border-b border-line bg-chrome text-center text-[13px] leading-5 text-ink-3 py-2 px-5">
      <span className="inline-flex items-center gap-2">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-hold" aria-hidden="true" />
        Aevum Testnet. Test tUSD8 only, no real money.
      </span>
    </div>
  );
}

const FOOT: { title: string; links: { href: string; label: string; external?: boolean }[] }[] = [
  {
    title: "Product",
    links: [
      { href: "/app/jobs/new", label: "Start a job" },
      { href: "/demo", label: "Run the live demo" },
      { href: "/evidence", label: "Evidence" },
    ],
  },
  {
    title: "Build",
    links: [
      { href: "/docs", label: "Docs" },
      { href: "/provider", label: "Run a transcription worker" },
      { href: "/providers", label: "Providers" },
    ],
  },
  {
    title: "Source",
    links: [
      { href: REPO, label: "GitHub", external: true },
      { href: SETTLEMENT, label: "Settlement contract", external: true },
    ],
  },
];

/** Footer after ObsidianUI's: brand column, link columns, and a large blurred wordmark fading in from the top. */
export function Footer() {
  return (
    <footer className="mt-16 sm:mt-20 border-t border-line bg-chrome overflow-hidden">
      <div className="mx-auto max-w-[1180px] px-5 pt-12 sm:pt-14 grid gap-10 grid-cols-2 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div className="col-span-2 md:col-span-1">
          <Link href="/" className="inline-flex items-center gap-2.5 text-[20px] font-medium tracking-[-0.04em]">
            <Mark /> Cuewright
          </Link>
          <p className="text-small text-ink-3 mt-3 max-w-[300px]">
            Subtitles bought one segment at a time. Each worker is paid only for accepted work.
          </p>
          <p className="mt-4 inline-flex items-center gap-2 text-[13px] text-ink-3">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-hold" aria-hidden="true" />
            Aevum Testnet. Test tUSD8 only, no real money.
          </p>
        </div>
        {FOOT.map((col) => (
          <nav key={col.title} aria-label={col.title} className={col.title === "Source" ? "max-md:col-span-2" : undefined}>
            <p className="eyebrow mb-3">{col.title}</p>
            <ul className="grid gap-2 text-small text-ink-2">
              {col.links.map((l) => (
                <li key={l.href}>
                  {l.external ? (
                    <a className="hover:text-ink transition-colors" href={l.href} target="_blank" rel="noreferrer">
                      {l.label}
                    </a>
                  ) : (
                    <Link className="hover:text-ink transition-colors" href={l.href}>
                      {l.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="footer-wordmark mt-10 -mb-[0.18em]" aria-hidden="true">
        cuewright
      </div>
    </footer>
  );
}
