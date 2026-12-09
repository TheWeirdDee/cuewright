import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-[720px] px-5 pt-24">
      <h1 className="text-h1">That page doesn&apos;t exist.</h1>
      <p className="mt-4">
        <Link className="link" href="/app">
          Back to your jobs
        </Link>
      </p>
    </div>
  );
}
