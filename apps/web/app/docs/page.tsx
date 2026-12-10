import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { CodeBlock } from "@/components/code-block";

export const metadata: Metadata = { title: "Docs" };

const SITE = "https://cuewright-six.vercel.app";
const REPO = "https://github.com/TheWeirdDee/cuewright";
const FAUCET = "https://faucet.qday.info/en";
const EXPLORER = "https://explorer-test.qday.info/address/";

interface Guide {
  id: string;
  title: string;
  body: ReactNode;
}
interface Group {
  id: string;
  title: string;
  guides: Guide[];
}

const Ext = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="link" href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
);
const M = ({ children }: { children: ReactNode }) => <code className="mono text-ink break-words">{children}</code>;
const P = ({ children }: { children: ReactNode }) => <p className="text-small text-ink-2">{children}</p>;
const Lead = ({ label, children }: { label: string; children: ReactNode }) => (
  <P>
    <strong className="text-ink font-medium">{label}</strong> {children}
  </P>
);
const Need = ({ children }: { children: ReactNode }) => <Lead label="You need:">{children}</Lead>;
const Result = ({ children }: { children: ReactNode }) => <Lead label="You should see:">{children}</Lead>;
const Next = ({ href, children }: { href: string; children: ReactNode }) => (
  <p className="text-small">
    <span className="text-ink-3">Next: </span>
    <a className="link" href={href}>
      {children}
    </a>
  </p>
);
const Steps = ({ items }: { items: ReactNode[] }) => (
  <ol className="list-decimal pl-5 grid gap-1.5 text-small text-ink-2 marker:text-ink-3">
    {items.map((x, i) => (
      <li key={i}>{x}</li>
    ))}
  </ol>
);
const Table = ({ head, rows }: { head: string[]; rows: ReactNode[][] }) => (
  <div className="panel overflow-x-auto" tabIndex={0}>
    <table className="w-full text-small">
      <thead className="text-ink-2">
        <tr>
          {head.map((h) => (
            <th key={h} scope="col" className="text-left font-medium px-4 py-2.5">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-t border-line align-top">
            {r.map((c, j) => (
              <td key={j} className={`px-4 py-2.5 ${j ? "text-ink-2" : ""}`}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
const Address = ({ value }: { value: string }) => (
  <a className="mono link whitespace-nowrap" href={`${EXPLORER}${value}`} target="_blank" rel="noreferrer">
    {value}
  </a>
);

const GROUPS: Group[] = [
  {
    id: "use",
    title: "Use Cuewright",
    guides: [
      {
        id: "wallet",
        title: "Set up a wallet and test tokens",
        body: (
          <>
            <Need>a browser wallet that can add a custom network, such as MetaMask or Rabby.</Need>
            <Steps
              items={[
                <>Connect on <Link className="link" href="/app/jobs/new">Start a job</Link>. The site offers to add Aevum Testnet for you.</>,
                <>Get tUSD8, the test token that pays for jobs, from the <Ext href={FAUCET}>QDay faucet</Ext>. QDay sets the faucet limits.</>,
                <>Get a little tQDAY from the same faucet only if you might cancel a job or revoke the agent. Starting a job costs you no gas.</>,
              ]}
            />
            <Lead label="How much tUSD8?">
              Enough for the budget you set, which is locked when the job starts. You usually spend less, and the rest comes back. For example, one 79-second
              run locked 0.150, spent 0.074529 and returned 0.075471.
            </Lead>
            <CodeBlock
              label="Network settings, if you add it by hand"
              code={`Network name   Aevum Testnet
Chain ID       44005
RPC URL        https://rpc-test.qday.info
Currency       tQDAY
Explorer       https://explorer-test.qday.info
tUSD8 token    0x456569838f1d43009A91ebA4263147Afd7233483  (6 decimals)`}
            />
            <Next href="#start-job">Start a subtitle job</Next>
          </>
        ),
      },
      {
        id: "start-job",
        title: "Start a subtitle job",
        body: (
          <>
            <Need>a wallet with tUSD8, and either the sample or a recording you have permission to use (MP3, WAV, M4A or MP4).</Need>
            <Steps
              items={[
                <>Open <Link className="link" href="/app/jobs/new">Start a job</Link> and sign in. Signing in doesn&apos;t move funds.</>,
                <>Pick the sample or upload a recording.</>,
                <>Check the expected cost, then set the most you can spend.</>,
                <>
                  Choose who accepts each section. <strong>Automatic</strong>: Cuewright&apos;s verifier checks it. <strong>I approve each section</strong>: you
                  get 10 minutes to decide on each one, and sections you miss or reject are redone.
                </>,
                <>Approve in your wallet. You sign twice: once for the job&apos;s limits, once for the budget. Cuewright pays the gas.</>,
              ]}
            />
            <Result>the job page, with each section moving from assigned to paid.</Result>
            <Next href="#download">Track a job and download subtitles</Next>
          </>
        ),
      },
      {
        id: "download",
        title: "Track a job and download subtitles",
        body: (
          <>
            <P>
              The job page shows finished sections, what has been paid, what is still held, and a receipt for every payment. When every section is in, download
              the SRT or VTT file at the top.
            </P>
            <P>
              If a worker stops answering, its time runs out on chain and it is paid nothing. Another worker takes the section, until the attempt limit or the
              deadline is reached.
            </P>
            <Next href="#cancel">Pause, cancel or get a refund</Next>
          </>
        ),
      },
      {
        id: "cancel",
        title: "Pause, cancel or get a refund",
        body: (
          <>
            <Table
              head={["Action", "What happens", "Gas"]}
              rows={[
                ["Pause job", "No new sections are assigned. Work in progress may still finish and be paid.", "None"],
                ["Revoke agent", "The agent can't assign or settle anything more. The budget stays locked until you cancel or the job expires.", "You pay tQDAY"],
                ["Cancel and refund", "The job closes and the unspent budget returns to your wallet. Sections already paid stay paid.", "You pay tQDAY"],
              ]}
            />
            <P>You don&apos;t need to do anything for a normal refund: the unspent budget comes back when a job finishes or expires.</P>
          </>
        ),
      },
    ],
  },
  {
    id: "build",
    title: "Build with Cuewright",
    guides: [
      {
        id: "quickstart",
        title: "API quickstart",
        body: (
          <>
            <Need>a terminal with curl (Git Bash on Windows). No account or key.</Need>
            <CodeBlock label="Run once per terminal" code={`export CUEWRIGHT=${SITE}\ncurl -s $CUEWRIGHT/v1/health`} />
            <Result>
              JSON that starts with <M>{`{"data":{"status":"ok"`}</M>.
            </Result>
            <P>
              Amounts are whole numbers sent as text: <M>&quot;1000000&quot;</M> is 1 tUSD8.
            </P>
            <Next href="#agents">Give an agent a key</Next>
          </>
        ),
      },
      {
        id: "network",
        title: "Read the network and workers",
        body: (
          <>
            <P>
              Public, no key. Use this instead of hard-coding addresses. A worker&apos;s <M>id</M> is what you pass as a provider ID.
            </P>
            <CodeBlock label="Network and workers" code={`curl -s $CUEWRIGHT/v1/network\ncurl -s $CUEWRIGHT/v1/providers`} />
          </>
        ),
      },
      {
        id: "agents",
        title: "Give an agent a key and draft a job",
        body: (
          <>
            <Need>
              a key from <Link className="link" href="/app/keys">Agent keys</Link>, after signing in with your wallet.
            </Need>
            <P>
              <M>jobs:read</M> can see jobs, receipts and subtitles. <M>jobs:draft</M> can import a sample and draft a job. No key can sign, fund a job or move
              tokens. Keys last at most 30 days and stop working as soon as you revoke them.
            </P>
            <CodeBlock
              label="1. Import the sample and find the workers"
              code={`export CUEWRIGHT_KEY=cw_your_key
curl -s -X POST $CUEWRIGHT/v1/samples/librispeech-1272-128104/import \\
  -H "authorization: Bearer $CUEWRIGHT_KEY"
curl -s $CUEWRIGHT/v1/providers`}
            />
            <CodeBlock
              label="2. Draft the job with the IDs from step 1"
              code={`export MEDIA_ID=your_media_id PROVIDER_ID=your_provider_id
export IDEMPOTENCY_KEY=$(openssl rand -hex 16)
curl -s -X POST $CUEWRIGHT/v1/jobs \\
  -H "authorization: Bearer $CUEWRIGHT_KEY" \\
  -H "idempotency-key: $IDEMPOTENCY_KEY" \\
  -H "content-type: application/json" \\
  -d "{\\"mediaId\\":\\"$MEDIA_ID\\",\\"capAtomic\\":\\"120000\\",\\"providerIds\\":[\\"$PROVIDER_ID\\"]}"`}
            />
            <Result>
              a <M>jobId</M> and an <M>approveUrl</M>. Nothing is spent until the owner opens that link and signs.
            </Result>
            <Next href="#idempotency">Retry safely</Next>
          </>
        ),
      },
      {
        id: "idempotency",
        title: "Retry safely",
        body: (
          <P>
            Drafting a job (<M>POST /v1/jobs</M>) and funding one (<M>POST /v1/jobs/:id/fund</M>) require an <M>Idempotency-Key</M> header of 16 to 128
            characters. To retry, send the <strong>same key and the same body</strong>: you get the first response back and nothing runs twice. Make a new key
            only for a new job. Other calls don&apos;t need one.
          </P>
        ),
      },
      {
        id: "fund",
        title: "Fund a subtitle job",
        body: (
          <>
            <P>Only the owner can fund a job, and the site does this for you. To build it yourself, there are two ways:</P>
            <Steps
              items={[
                <>
                  <strong>Wallet:</strong> sign the job mandate and a tUSD8 transfer authorization (both EIP-712). Cuewright&apos;s relayer sends the
                  transaction and pays gas.
                </>,
                <>
                  <strong>Smart account (ERC-4337):</strong> draft with <M>ownerAccount</M>, then have a session key send one operation that approves and funds
                  the job. The server checks the result on chain. Full example:{" "}
                  <Ext href={`${REPO}/blob/main/scripts/aa/session-job.ts`}>session-job.ts</Ext>.
                </>,
              ]}
            />
            <CodeBlock
              label="Endpoints"
              code={`# Wallet
POST /v1/jobs/<id>/funding-intent    returns { mandate, tokenAuthorization, display }
POST /v1/jobs/<id>/fund              send { ownerSignature, tokenSignature } + Idempotency-Key

# Smart account
POST /v1/jobs                        send { ..., "ownerAccount": "0x<account>" } + Idempotency-Key
POST /v1/jobs/<id>/confirm-funding   send { "txHash": "0x<handleOps transaction>" }`}
            />
          </>
        ),
      },
      {
        id: "follow",
        title: "Follow a job from code",
        body: (
          <>
            <P>
              Set <M>JOB_ID</M> to the <M>jobId</M> you got when drafting.
            </P>
            <CodeBlock
              label="Status, live events, receipts and subtitles"
              code={`export JOB_ID=your_job_id
curl -s $CUEWRIGHT/v1/jobs/$JOB_ID -H "authorization: Bearer $CUEWRIGHT_KEY"
curl -sN $CUEWRIGHT/v1/jobs/$JOB_ID/stream -H "authorization: Bearer $CUEWRIGHT_KEY"
curl -s $CUEWRIGHT/v1/jobs/$JOB_ID/receipts -H "authorization: Bearer $CUEWRIGHT_KEY"
curl -sL -o subtitles.srt $CUEWRIGHT/v1/jobs/$JOB_ID/artifacts/srt/download \\
  -H "authorization: Bearer $CUEWRIGHT_KEY"`}
            />
          </>
        ),
      },
      {
        id: "sdk",
        title: "TypeScript SDK",
        body: (
          <>
            <Need>
              Node 24, pnpm and an agent key with <M>jobs:draft</M>. The SDK isn&apos;t on npm yet, so run it from a clone.
            </Need>
            <CodeBlock
              label="1. Install"
              code={`git clone ${REPO}
cd cuewright
corepack enable && pnpm install --frozen-lockfile
export CUEWRIGHT=${SITE} CUEWRIGHT_KEY=cw_your_key`}
            />
            <CodeBlock
              label="2. Save as apps/mcp/draft.ts"
              code={`import { CuewrightClient } from "@cuewright/sdk";

const cw = new CuewrightClient({ baseUrl: process.env.CUEWRIGHT!, apiKey: process.env.CUEWRIGHT_KEY });
const { mediaId } = await cw.importSample("librispeech-1272-128104");
const providerIds = (await cw.providers()).map((p) => p.id);
const draft = await cw.draftJob({ mediaId, capAtomic: "120000", providerIds });
console.log("Ask the owner to approve:", draft.approveUrl);`}
            />
            <CodeBlock label="3. Run" code={`cd apps/mcp && npx tsx draft.ts`} />
          </>
        ),
      },
      {
        id: "mcp",
        title: "MCP server for AI agents",
        body: (
          <>
            <Need>the clone from the SDK guide. Replace the path and key below: JSON doesn&apos;t expand shell variables.</Need>
            <CodeBlock
              label="Your MCP client's config"
              code={`{
  "mcpServers": {
    "cuewright": {
      "command": "npx",
      "args": ["tsx", "/full/path/to/cuewright/apps/mcp/src/main.ts"],
      "env": {
        "CUEWRIGHT_URL": "${SITE}",
        "CUEWRIGHT_API_KEY": "cw_your_key"
      }
    }
  }
}`}
            />
            <P>
              An agent can read jobs and receipts and draft a job for you to approve. It holds no owner key, so it can&apos;t fund one. It can buy paid previews
              only if you also give it a test wallet, up to a limit you set.
            </P>
          </>
        ),
      },
      {
        id: "x402",
        title: "Buy a subtitle preview over x402",
        body: (
          <>
            <P>
              A separate purchase from a job: subtitles for up to 15 seconds of the sample, at a fixed price, with no account. Try it in the browser on{" "}
              <Link className="link" href="/preview">Preview</Link>, or from code:
            </P>
            <CodeBlock
              label="Order a preview and see the price"
              code={`curl -s -X POST $CUEWRIGHT/v1/preview/orders -H "content-type: application/json" \\
  -d '{"sampleId":"librispeech-1272-128104","startMs":0,"durationMs":15000}'
export ORDER_ID=your_order_id
curl -si $CUEWRIGHT/v1/preview/orders/$ORDER_ID/resource`}
            />
            <Result>
              <M>402</M> with a <M>payment-required</M> header holding the x402 v2 terms.
            </Result>
            <P>
              Sign those terms with your wallet and repeat the request with a <M>payment-signature</M> header. Sending the same payment again returns the same
              preview without charging twice, and it can&apos;t pay for a different order. The SDK&apos;s <M>buyPreview</M> does this for you; see{" "}
              <Ext href={`${REPO}/blob/main/scripts/x402/preview-buy.ts`}>preview-buy.ts</Ext>. Cuewright runs its own x402 facilitator.
            </P>
          </>
        ),
      },
    ],
  },
  {
    id: "worker",
    title: "Run a worker",
    guides: [
      {
        id: "run-worker",
        title: "Become a worker",
        body: (
          <P>
            Workers transcribe short sections and are paid in tUSD8 for each accepted one. Joining is by invitation during the testnet. The{" "}
            <Link className="link" href="/provider">worker guide</Link> covers access, setup and payment.
          </P>
        ),
      },
    ],
  },
  {
    id: "proof",
    title: "Verify a run",
    guides: [
      {
        id: "evidence",
        title: "Read a finished run",
        body: (
          <>
            <P>
              The easiest way is to <Link className="link" href="/evidence">open a completed run</Link>. It has the subtitles, the timeline and every receipt, and
              needs no wallet. From code:
            </P>
            <CodeBlock
              label="Latest run"
              code={`curl -s $CUEWRIGHT/v1/evidence/latest
export RUN_ID=your_run_id
curl -s $CUEWRIGHT/v1/evidence/$RUN_ID
curl -s $CUEWRIGHT/v1/evidence/$RUN_ID/files/srt`}
            />
          </>
        ),
      },
      {
        id: "verify",
        title: "Check a run yourself",
        body: (
          <>
            <Need>Node 24, pnpm and make. No key or wallet.</Need>
            <CodeBlock
              label="Check a run against the chain"
              code={`git clone ${REPO}
cd cuewright
corepack enable && pnpm install --frozen-lockfile
make judge-verify RUN_ID=run_2ad3c394aff0 CUEWRIGHT_URL=${SITE}`}
            />
            <Result>
              a list of checks ending in <M>All checks passed.</M>
            </Result>
            <P>
              It recomputes every payment and refund from Aevum and compares them with the evidence page. This checks the money. It doesn&apos;t judge how good
              the subtitles are, so read those yourself.
            </P>
          </>
        ),
      },
    ],
  },
  {
    id: "reference",
    title: "Reference and troubleshooting",
    guides: [
      {
        id: "addresses",
        title: "Contract addresses",
        body: (
          <>
            <Table
              head={["Contract", "Address on Aevum Testnet"]}
              rows={[
                ["JobSettlement (escrow)", <Address key="a" value="0x89B73619781bcf965C932fee7EFd8454aF271bB7" />],
                ["ProviderRegistry", <Address key="a" value="0x91B2bC113fdCED6B0DCC91a3734D1302d1Eb3714" />],
                ["ScopedAccountFactory (ERC-4337)", <Address key="a" value="0x82B44d83AF98EfD14aC02D224cd06A6CFFED7110" />],
                ["EntryPoint v0.7", <Address key="a" value="0x0000000071727De22E5E9d8BAf0edAc6f37da032" />],
                ["ERC-8004 identity registry", <Address key="a" value="0xD0Ec886B9C1B55577f9306647110C3b2fc371192" />],
                ["ERC-8004 reputation registry", <Address key="a" value="0x2d039ce8f0c528118876780423Bb56FA43101c47" />],
                ["tUSD8", <Address key="a" value="0x456569838f1d43009A91ebA4263147Afd7233483" />],
              ]}
            />
            <P>
              Cuewright deployed the two ERC-8004 registries; they are not an official QDay service. Don&apos;t use smart accounts from the retired factory{" "}
              <M>0x2C81…9D68</M>.
            </P>
          </>
        ),
      },
      {
        id: "statuses",
        title: "Job statuses",
        body: (
          <Table
            head={["Status", "Meaning"]}
            rows={[
              [<M key="m">QUOTED</M>, "Drafted and waiting for the owner to approve. Nothing is spent."],
              [<M key="m">FUNDING_PENDING</M>, "Approved. Waiting for the budget to be locked on chain."],
              [<M key="m">ACTIVE</M>, "Workers are transcribing."],
              [<M key="m">PAUSED</M>, "No new sections are being assigned."],
              [<M key="m">COMPLETE</M>, "Every section is paid, and the rest is refunded."],
              [<M key="m">CANCELLED</M>, "The owner stopped it. Unspent budget is refunded."],
              [<M key="m">EXPIRED</M>, "It ran out of time. Any unspent budget is refunded."],
            ]}
          />
        ),
      },
      {
        id: "errors",
        title: "Common problems",
        body: (
          <>
            <Table
              head={["Problem", "What to do"]}
              rows={[
                ["Wallet won't switch to Aevum", "Use a wallet that supports custom networks, such as MetaMask or Rabby. Phantom doesn't."],
                ["Not enough tUSD8", <>Lower the budget, or get more from the <Ext href={FAUCET}>faucet</Ext>.</>],
                ["The approval expired", "Nothing was spent. Open the job's approval page again for a fresh one."],
                ["Too many requests (429)", <>Wait, then try again. If there is a <M>retry-after</M> header, it says how many seconds.</>],
                ["Upload was rejected", "Use an MP3, WAV, M4A or MP4 file that plays on your device."],
                ["Demo is unavailable", <>Try again in a few minutes, or <Link className="link" href="/evidence">open a completed run</Link>.</>],
              ]}
            />
            <P>
              API errors look like <M>{"{ error: { code, message, retryable } }"}</M> and carry an <M>x-request-id</M> header. Include that ID when you report a
              problem.
            </P>
          </>
        ),
      },
      {
        id: "privacy",
        title: "Privacy and limits",
        body: (
          <ul className="list-disc pl-5 grid gap-1.5 text-small text-ink-2">
            <li>Your uploads are private and are deleted automatically after the date shown on the job. You can delete them sooner yourself.</li>
            <li>On-chain receipts are public and permanent. They never contain your audio or subtitles.</li>
            <li>This is a testnet. tUSD8 has no value, and the contracts have had no outside audit.</li>
            <li>Cuewright runs both workers and the verifier today, so you trust it to judge quality. The check is whether two speech models agree: it catches bad work, not every wrong word. For anything important, choose “I approve each section”. The contract enforces budgets and payments.</li>
          </ul>
        ),
      },
    ],
  },
];

function DocsLinks() {
  return (
    <ul className="grid gap-5">
      {GROUPS.map((g) => (
        <li key={g.id}>
          <a className="eyebrow hover:text-ink" href={`#${g.id}`}>
            {g.title}
          </a>
          <ul className="grid mt-1.5">
            {g.guides.map((x) => (
              <li key={x.id}>
                <a className="block py-1 text-[13px] leading-5 text-ink-2 hover:text-ink" href={`#${x.id}`}>
                  {x.title}
                </a>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

export default function Docs() {
  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-16 pb-24 lg:grid lg:grid-cols-[230px_minmax(0,1fr)] lg:gap-14">
      <aside className="max-lg:hidden">
        <nav aria-label="Docs" className="sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pb-6" data-lenis-prevent>
          <DocsLinks />
        </nav>
      </aside>
      <div className="min-w-0 max-w-[820px] grid gap-14 [&>*]:min-w-0">
        <header id="start" className="scroll-mt-24">
          <h1 className="text-h1">Docs</h1>
          <p className="text-ink-2 mt-3">Turn a recording into subtitles, build on the API, or check a finished job&apos;s payments.</p>
          <div className="grid sm:grid-cols-2 gap-4 mt-8">
            <Link href="/evidence" className="panel card-hover p-5 block">
              <span className="font-medium">Open a completed run</span>
              <span className="block text-small text-ink-2 mt-1">See real subtitles, payments and a refund. No wallet needed.</span>
            </Link>
            <a href="#wallet" className="panel card-hover p-5 block">
              <span className="font-medium">Create your first job</span>
              <span className="block text-small text-ink-2 mt-1">Needs a browser wallet and test tUSD8. You get an SRT file back.</span>
            </a>
          </div>
          <details className="lg:hidden panel mt-6 p-4">
            <summary className="cursor-pointer font-medium">All guides</summary>
            <nav aria-label="Docs sections" className="mt-4">
              <DocsLinks />
            </nav>
          </details>
        </header>
        {GROUPS.map((g) => (
          <section key={g.id} id={g.id} aria-labelledby={`${g.id}-h`} className="scroll-mt-24 border-t border-line pt-10 [&>*]:min-w-0">
            <h2 id={`${g.id}-h`} className="text-[30px] leading-9 font-semibold tracking-[-0.03em]">
              {g.title}
            </h2>
            <div className="grid gap-12 mt-8 [&>*]:min-w-0">
              {g.guides.map((x) => (
                <article key={x.id} id={x.id} className="grid gap-3 scroll-mt-24 [&>*]:min-w-0">
                  <h3 className="text-[19px] leading-7 font-medium">
                    <a className="hover:text-copper" href={`#${x.id}`}>
                      {x.title}
                    </a>
                  </h3>
                  {x.body}
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
