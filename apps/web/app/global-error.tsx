"use client";

/** The last resort, when even the page frame fails. It can't rely on any styles or components. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ background: "#000", color: "#fafafa", fontFamily: "system-ui, sans-serif", margin: 0, padding: "15vh 24px" }}>
        <main style={{ maxWidth: 560, margin: "0 auto" }}>
          <title>Something went wrong · Cuewright</title>
          <h1 style={{ fontSize: 32 }}>Cuewright hit a problem</h1>
          <p style={{ color: "#a1a1aa", lineHeight: 1.6 }}>Your jobs and your budget aren&apos;t affected. Try again, or reload the page.</p>
          <button type="button" onClick={reset} style={{ marginTop: 16, height: 44, padding: "0 20px", borderRadius: 12, border: 0, fontSize: 15, cursor: "pointer" }}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
