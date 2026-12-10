import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-[720px] px-5 pt-24 pb-24">
      <h1 className="text-h1">That page doesn&apos;t exist</h1>
      <p className="text-ink-2 mt-3">The link may be old or mistyped.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Link className="btn btn-primary" href="/">
          Go to the home page
        </Link>
        <Link className="btn btn-secondary" href="/app">
          See your jobs
        </Link>
        <Link className="btn btn-secondary" href="/demo">
          Run the live demo
        </Link>
      </div>
    </div>
  );
}
