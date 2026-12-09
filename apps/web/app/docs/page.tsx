import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "API · Cuewright" };

const blocks: { title: string; body: string; code: string }[] = [
  {
    title: "Read the network",
    body: "Public, no key. Contract addresses, chain, and the token Cuewright settles in.",
    code: `curl -s $CUEWRIGHT/v1/network
curl -s $CUEWRIGHT/v1/providers`,
  },
  {
    title: "Read a finished run",
    body: "Every published run carries its snapshot and the on-chain events behind it. Subtitle files are public for licensed samples only.",
    code: `curl -s $CUEWRIGHT/v1/evidence/latest
curl -s $CUEWRIGHT/v1/evidence/<runId>
curl -s $CUEWRIGHT/v1/evidence/<runId>/files/srt`,
  },
  {
    title: "Create a job",
    body: "Authenticated with a workspace key that has jobs:write. Every write takes an Idempotency-Key; a retry with the same key and body returns the first response.",
    code: `curl -s -X POST $CUEWRIGHT/v1/jobs \\
  -H "authorization: Bearer $CUEWRIGHT_KEY" \\
  -H "idempotency-key: $(openssl rand -hex 16)" \\
  -H "content-type: application/json" \\
  -d '{"mediaId":"<mediaId>","capAtomic":"150000","providerIds":["<providerId>"]}'`,
  },
  {
    title: "Fund it",
    body: "Fetch the two typed-data payloads, sign both with the owner wallet (EIP-712), and post the signatures. The relayer submits one transaction and pays gas. Funding needs the owner's wallet session.",
    code: `POST /v1/jobs/<id>/funding-intent   → { mandate, tokenAuthorization, display }
POST /v1/jobs/<id>/fund              ← { ownerSignature, tokenSignature }`,
  },
  {
    title: "Follow it",
    body: "Poll the job or read its server-sent events. Amounts are strings of atomic units: 1 tUSD8 = 1000000.",
    code: `GET /v1/jobs/<id>
GET /v1/jobs/<id>/stream
GET /v1/jobs/<id>/receipts
GET /v1/jobs/<id>/artifacts/srt/download`,
  },
];

export default function Docs() {
  return (
    <div className="mx-auto max-w-[880px] px-5 pt-16 pb-24 grid gap-10">
      <div>
        <h1 className="text-h1">API</h1>
        <p className="text-ink-2 mt-3">
          JSON over HTTPS. <span className="mono">$CUEWRIGHT</span> is this site's address; the API is served under <span className="mono">/v1</span>. Errors return{" "}
          <span className="mono">{"{ error: { code, message }, requestId }"}</span>.
        </p>
      </div>
      {blocks.map((b) => (
        <section key={b.title} className="grid gap-3">
          <h2 className="text-h2">{b.title}</h2>
          <p className="text-small text-ink-2">{b.body}</p>
          <pre className="well mono p-4 overflow-x-auto">{b.code}</pre>
        </section>
      ))}
      <section id="verify" className="grid gap-3 scroll-mt-24">
        <h2 className="text-h2">Check a run yourself</h2>
        <p className="text-small text-ink-2">
          From a clone of the repository, with no key. It asks this site only for the run's on-chain job id, then recomputes every payment, refund and
          the balance equation <span className="mono">funded = paid + refunded + reserved</span> from Aevum, and flags anything on the evidence page the chain
          doesn't support. To skip the site entirely, pass <span className="mono">JOB_ID</span>, <span className="mono">SETTLEMENT_ADDRESS</span> and{" "}
          <span className="mono">FROM_BLOCK</span> instead.
        </p>
        <pre className="well mono p-4 overflow-x-auto">make judge-verify RUN_ID=&lt;runId&gt; CUEWRIGHT_URL=&lt;site address&gt;</pre>
      </section>
      <p className="text-small text-ink-2">
        Want to sell transcription? <Link className="link" href="/provider">Run a provider</Link>.
      </p>
    </div>
  );
}
