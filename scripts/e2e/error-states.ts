// What a visitor sees when things go wrong, checked in a real browser at phone and desktop width.
//
// Every answer from the API is replaced with a chosen failure, so nothing real is created, signed or spent. Each case
// checks that the page says what happened in plain words, offers a next step, never shows raw technical text, and
// never scrolls sideways.
//
// Env: SITE (default http://localhost:3000), CHROME, CHROME_ARGS (extra flags separated by ;), SHOTS=<dir> for
//      screenshots, ONLY=<part of a case name>.
import { mkdir } from "node:fs/promises";
import puppeteer, { type HTTPRequest, type Page } from "puppeteer-core";

const SITE = (process.env.SITE || "http://localhost:3000").replace(/\/$/, "");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const WALLET = "0x2bEFE49dfcdFA89d3B4273D6AdB744006d9E960f";

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | "drop" | "pass";
type Api = (path: string, req: HTTPRequest) => Answer | undefined;

const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
const fail = (status: number, code: string, message: string, headers: Record<string, string> = {}): Answer => ({ status, body: { error: { code, message }, requestId: "req_test123" }, headers });
const down: Answer = { status: 502, body: "Bad gateway" };
const ME = ok({ wallet: WALLET, workspaceId: "w", csrfToken: "csrf", isDemo: false, provider: null });
const SAMPLES = ok([{ id: "s1", title: "A sample talk", fileName: "a.wav", durationMs: 60_000, license: "CC BY 4.0", attribution: "x", sourceUrl: "https://example.org" }]);
const WORKER = { id: "p1", slug: "cuewright-a", display_name: "Worker A", price_atomic_per_min: "45000", min_atomic: "5000", online: true, paused: false };
const MEDIA = { id: "m1", file_name: "a.wav", status: "READY", reject_reason: null, duration_ms: 60_000, source_id: "s1", segments: [{ index: 0, startMs: 0, endMs: 30_000 }, { index: 1, startMs: 30_000, endMs: 60_000 }] };
const JOB = {
  id: "j1", title: "a.wav", status: "ACTIVE", language: "en", chainJobId: `0x${"1".repeat(64)}`, settlement: WALLET, owner: WALLET, agent: WALLET, verifier: WALLET, fundingMode: "gasless",
  capAtomic: "120000", assignmentTtlSec: 120, deadlineAt: new Date(Date.now() + 3600e3).toISOString(), mediaId: "m1", mediaDurationMs: 60_000, source: null, isDemo: false, accounting: null,
  segments: [{ index: 0, startMs: 0, endMs: 30_000, durationMs: 30_000, state: "PROCESSING", activeNonce: "1", maxAtomic: "30000" }], attempts: [], lateResults: [], receipts: [], artifacts: [{ id: "a", type: "SRT", version: 1, sha256: "x" }],
};
const CHECKS = {
  pool: { ok: true }, relayer: { ok: true }, agent: { ok: true }, verifier: { ok: true }, daily: { ok: true, used: 0, max: 24 }, indexer: { ok: true },
  workers: [{ slug: "cuewright-a", name: "Worker A", ok: true }, { slug: "cuewright-b", name: "Worker B", ok: true }], capacity: { ok: true, active: 0, max: 3 },
};
const demoStatus = (ready: boolean, reason: string | null = null, checks: object = {}) => ok({ ready, reason, assignmentTtlSec: 45, capAtomic: "150000", checks: { ...CHECKS, ...checks } });

interface Case {
  name: string;
  path: string;
  api: Api;
  /** Text that must appear. */
  see: string[];
  /** Text that must not appear. */
  not?: string[];
  act?: (page: Page) => Promise<void>;
  wallet?: "reject" | "pending";
}

const click = async (page: Page, text: string) => {
  await page.waitForFunction((t) => Array.from(document.querySelectorAll("#main button, #main a, main button, main a")).some((b) => b.textContent?.includes(t) && !(b as HTMLButtonElement).disabled), { timeout: 15_000 }, text);
  await page.evaluate((t) => (Array.from(document.querySelectorAll("#main button, #main a, main button, main a")).find((b) => b.textContent?.includes(t) && !(b as HTMLButtonElement).disabled) as HTMLElement).click(), text);
};
const sees = (page: Page, text: string, timeout = 20_000) => page.waitForFunction((t) => document.body.innerText.replace(/\s+/g, " ").includes(t), { timeout }, text);

const signedIn = (rest: Api): Api => (p, r) => (p === "/v1/me" ? ME : rest(p, r));
const INTENT = (() => {
  const message = { owner: WALLET, cap: "120000", mandateExpiry: String(Math.floor(Date.now() / 1000) + 900) };
  const p = { domain: { name: "Cuewright", version: "1", chainId: 44005, verifyingContract: WALLET }, types: { JobMandate: [{ name: "owner", type: "address" }, { name: "cap", type: "uint256" }, { name: "mandateExpiry", type: "uint64" }] }, primaryType: "JobMandate", message };
  return ok({ mandate: p, tokenAuthorization: p, display: { buying: "Subtitles for a.wav", mostYouCanSpend: "0.120 tUSD8", canBePaid: ["Worker A"], ends: new Date(Date.now() + 900e3).toISOString(), gas: "None" } });
})();

let dynamic = 0;
const cases: Case[] = [
  { name: "jobs: service down is not signed out", path: "/app", api: () => down, see: ["went wrong on our side", "Try again"], not: ["Sign in with your wallet"] },
  { name: "jobs: no connection", path: "/app", api: () => "drop", see: ["We can't reach Cuewright", "Try again"], not: ["Sign in with your wallet"] },
  { name: "jobs: list fails", path: "/app", api: signedIn(() => fail(500, "INTERNAL", "x")), see: ["We couldn't load your jobs", "safe"], not: ["No jobs yet"] },
  { name: "new job: samples and workers fail", path: "/app/jobs/new", api: signedIn(() => fail(503, "CHAIN_UNAVAILABLE", "x")), see: ["couldn't load the sample recordings", "Choose a recording to continue"] },
  {
    name: "new job: bad budget explained", path: "/app/jobs/new",
    api: signedIn((p) => (p === "/v1/samples" ? SAMPLES : p === "/v1/providers" ? ok([WORKER]) : p.includes("/import") ? ok({ mediaId: "m1" }) : p.startsWith("/v1/media") ? ok(MEDIA) : undefined)),
    act: async (page) => {
      await click(page, "A sample talk");
      await page.waitForSelector("input[inputmode=decimal]");
      await page.click("input[inputmode=decimal]", { count: 3 });
      await page.type("input[inputmode=decimal]", "abc");
    },
    see: ["Enter the budget as a number"],
  },
  {
    name: "new job: rate limited", path: "/app/jobs/new",
    api: signedIn((p) => (p === "/v1/samples" ? SAMPLES : p === "/v1/providers" ? ok([WORKER]) : p.includes("/import") ? fail(429, "RATE_LIMITED", "Too many requests. Try again shortly.", { "retry-after": "40" }) : undefined)),
    act: (page) => click(page, "A sample talk"),
    see: ["Please wait a moment", "Try again in 40 seconds"],
  },
  {
    name: "new job: not a recording", path: "/app/jobs/new",
    api: signedIn((p) => (p === "/v1/samples" ? SAMPLES : p === "/v1/providers" ? ok([WORKER]) : undefined)),
    act: async (page) => {
      await page.waitForSelector("input[type=file]");
      await page.click("input[type=checkbox]");
      await page.evaluate(() => {
        const input = document.querySelector("input[type=file]") as HTMLInputElement;
        const dt = new DataTransfer();
        dt.items.add(new File(["hello"], "notes.pdf", { type: "application/pdf" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
    see: ["That isn't a recording", "MP3, WAV, M4A or MP4"],
  },
  {
    name: "new job: upload refused", path: "/app/jobs/new",
    api: signedIn((p) => (p === "/v1/samples" ? SAMPLES : p === "/v1/providers" ? ok([WORKER]) : p === "/v1/uploads" ? fail(413, "PAYLOAD_TOO_LARGE", "Your workspace is out of storage (2 GB). Delete a recording you no longer need, then try again.") : undefined)),
    act: async (page) => {
      await page.waitForSelector("input[type=file]");
      await page.click("input[type=checkbox]");
      await page.evaluate(() => {
        const input = document.querySelector("input[type=file]") as HTMLInputElement;
        const dt = new DataTransfer();
        dt.items.add(new File(["hello"], "talk.mp3", { type: "audio/mpeg" }));
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
    see: ["out of storage"],
  },
  { name: "approve: already approved", path: "/app/jobs/j1/approve", api: signedIn((p) => (p.includes("funding-intent") ? fail(409, "STATE_CONFLICT", "x") : undefined)), see: ["already approved", "Open the job"] },
  {
    name: "approve: declined in the wallet", path: "/app/jobs/j1/approve", wallet: "reject",
    api: signedIn((p) => (p.includes("funding-intent") ? INTENT : undefined)),
    act: async (page) => {
      await sees(page, "Approve payment");
      await click(page, "Approve 0.120");
    },
    see: ["You declined in your wallet", "Check the job status"],
  },
  { name: "job: not yours", path: "/app/jobs/j1", api: signedIn(() => fail(404, "NOT_FOUND", "That job doesn't exist.")), see: ["We couldn't find this job", "Your jobs"] },
  { name: "job: first load fails", path: "/app/jobs/j1", api: signedIn(() => fail(500, "INTERNAL", "x")), see: ["couldn't load this job", "keeps running"] },
  {
    name: "job: connection lost keeps the page", path: "/app/jobs/j1",
    api: signedIn((p) => (dynamic > 0 ? "drop" : p === "/v1/jobs/j1" ? ok(JOB) : p.includes("/events") || p.includes("/reviews") ? ok([]) : undefined)),
    act: async (page) => {
      await sees(page, "Sections of the recording");
      dynamic = 1;
    },
    see: ["Live updates have stopped", "Sections of the recording"],
  },
  {
    name: "job: page crash is caught", path: "/app/jobs/j1",
    api: signedIn((p) => (p === "/v1/jobs/j1" ? ok({ ...JOB, segments: null }) : ok([]))),
    see: ["This page hit a problem", "aren't affected", "Try again"],
  },
  {
    name: "job: download fails", path: "/app/jobs/j1",
    api: signedIn((p) => (p === "/v1/jobs/j1" ? ok(JOB) : p.includes("/download") ? fail(404, "NOT_FOUND", "Subtitles appear once segments are accepted.") : p.includes("/events") || p.includes("/reviews") ? ok([]) : undefined)),
    act: (page) => click(page, "Download SRT"),
    see: ["Subtitles appear once segments are accepted"],
  },
  { name: "keys: list fails", path: "/app/keys", api: signedIn(() => fail(500, "INTERNAL", "Something went wrong on our side, so we can't confirm whether this finished.")), see: ["Something went wrong on our side", "Try again"] },
  { name: "demo: not ready says why", path: "/demo", api: (p) => (p === "/v1/demo/status" ? demoStatus(false, "All 3 demo slots are in use. One usually frees up within a few minutes.", { capacity: { ok: false, active: 3, max: 3 } }) : fail(404, "NOT_FOUND", "x")), see: ["A live run isn't available right now", "demo slots are in use", "Check now"] },
  {
    name: "demo: comes back by itself", path: "/demo",
    api: (p) => (p === "/v1/demo/status" ? demoStatus(dynamic++ > 0, "Worker A is offline.") : fail(404, "NOT_FOUND", "x")),
    act: async (page) => {
      await sees(page, "Worker A is offline");
      await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.includes("Run the live demo") && !b.disabled), { timeout: 15_000 });
    },
    see: ["Run the live demo"], not: ["isn't available right now"],
  },
  {
    name: "demo: funding fails", path: "/demo",
    api: (p, r) => (p === "/v1/demo/status" ? demoStatus(true) : p === "/v1/demo/sessions" && r.method() === "POST" ? ok({ csrf: "c" }) : p === "/v1/demo/session" ? (dynamic++ ? ok({ status: "FAILED", jobId: null, expiresAt: new Date(Date.now() + 9e5).toISOString() }) : fail(401, "UNAUTHENTICATED", "x")) : fail(404, "NOT_FOUND", "x")),
    act: (page) => click(page, "Run the live demo"),
    see: ["We couldn't fund your test wallet", "Nothing was started", "Try again"],
  },
  {
    name: "demo: unfinished session is resumed", path: "/demo",
    api: (p) => (p === "/v1/demo/status" ? demoStatus(false, "All 3 demo slots are in use.") : p === "/v1/demo/session" ? ok({ status: "READY", jobId: null, expiresAt: new Date(Date.now() + 9e5).toISOString() }) : fail(404, "NOT_FOUND", "x")),
    see: ["Continue your demo"], not: ["isn't available right now"],
  },
  { name: "demo: status unreachable", path: "/demo", api: () => "drop", see: ["We can't reach Cuewright"] },
  {
    name: "preview: busy", path: "/preview",
    api: (p) => (p === "/v1/preview" ? ok({ enabled: true, network: "eip155:44005", asset: WALLET, payTo: WALLET, price: { atomic: "10000", display: "0.010 tUSD8" }, facilitator: { kind: "self-hosted", url: "x", signer: WALLET }, samples: [{ id: "s1", title: "A sample talk", durationMs: 60_000, license: "CC BY 4.0" }] }) : fail(503, "PROVIDER_UNAVAILABLE", "The preview transcriber is busy. Nothing was charged; try again in a few seconds.")),
    act: (page) => click(page, "Prepare preview"),
    see: ["transcriber is busy", "Try again"],
  },
  {
    name: "sign-in: wallet request already open", path: "/app", wallet: "pending",
    api: () => fail(401, "UNAUTHENTICATED", "Sign in to continue."),
    act: (page) => click(page, "Test Wallet"),
    see: ["Your wallet is waiting for you"],
  },
  { name: "sign-in: no wallet installed", path: "/app", api: () => fail(401, "UNAUTHENTICATED", "Sign in to continue."), act: (page) => sees(page, "Sign in with your wallet").then(() => undefined), see: ["Sign in with your wallet", "Run the live demo"] },
  { name: "unknown page", path: "/nothing-here", api: () => undefined, see: ["That page doesn't exist", "Run the live demo"] },
];

const walletScript = (mode: "reject" | "pending", address: string) => `(() => {
  const mode = ${JSON.stringify(mode)};
  const err = (code, m) => Object.assign(new Error(m), { code });
  const provider = {
    request: async ({ method }) => {
      if (method === "eth_chainId") return "0xabe5";
      if (method === "eth_accounts") return mode === "pending" ? [] : [${JSON.stringify(address)}];
      if (method === "eth_requestAccounts" || method === "wallet_requestPermissions") {
        if (mode === "pending") throw err(-32002, "Request of type 'wallet_requestPermissions' already pending for origin. Please wait.");
        return [${JSON.stringify(address)}];
      }
      throw err(4001, "MetaMask Tx Signature: User denied transaction signature.");
    },
    on: () => provider, removeListener: () => provider,
  };
  const info = Object.freeze({ uuid: "6f1e2c8a-0b7e-4f0e-9d33-5c3a1e2f7b11", name: "Test Wallet", rdns: "dev.cuewright.test", icon: "data:image/svg+xml;base64,PHN2Zy8+" });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
  ${mode === "reject" ? `try { localStorage.setItem("wagmi.recentConnectorId", '"dev.cuewright.test"'); localStorage.removeItem("wagmi.dev.cuewright.test.disconnected"); localStorage.setItem("wagmi.store", JSON.stringify({ state: { connections: { __type: "Map", value: [["x", { accounts: [${JSON.stringify(address)}], chainId: 44005, connector: { id: "dev.cuewright.test", name: "Test Wallet", type: "injected", uid: "x" } }]] }, chainId: 44005, current: "x" }, version: 3 })); } catch {}` : ""}
})();`;

// Anything a visitor should never read.
const RAW = /TypeError|undefined|\[object|Failed to fetch|NetworkError|viem|Request Arguments|Details:|0x[0-9a-f]{200}|ECONNREFUSED|Unexpected token|stack/;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-first-run", ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(";") : [])] });
if (process.env.SHOTS) await mkdir(process.env.SHOTS, { recursive: true });
let bad = 0;
let ran = 0;
for (const c of cases) {
  if (process.env.ONLY && !c.name.includes(process.env.ONLY)) continue;
  for (const [label, width, height] of [["phone", 390, 844], ["desktop", 1280, 900]] as const) {
    ran++;
    dynamic = 0;
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    const problems: string[] = [];
    try {
      await page.setViewport({ width, height, isMobile: label === "phone", hasTouch: label === "phone" });
      if (c.wallet) await page.evaluateOnNewDocument(walletScript(c.wallet, WALLET));
      await page.setRequestInterception(true);
      page.on("request", (r) => {
        const u = new URL(r.url());
        if (!u.pathname.startsWith("/v1/")) return void r.continue();
        const a = c.api(u.pathname, r) ?? fail(404, "NOT_FOUND", "Not found.");
        if (a === "pass") return void r.continue();
        if (a === "drop") return void r.abort("connectionrefused");
        const text = typeof a.body === "string";
        void r.respond({ status: a.status, contentType: text ? "text/html" : "application/json", headers: a.headers ?? {}, body: text ? (a.body as string) : JSON.stringify(a.body) });
      });
      await page.goto(`${SITE}${c.path}`, { waitUntil: "domcontentloaded" });
      await c.act?.(page);
      for (const t of c.see) await sees(page, t).catch(() => problems.push(`missing "${t}"`));
      await new Promise((r) => setTimeout(r, 400));
      const state = await page.evaluate(() => ({ text: document.body.innerText, wide: document.documentElement.scrollWidth - window.innerWidth }));
      for (const t of c.not ?? []) if (state.text.includes(t)) problems.push(`should not say "${t}"`);
      const raw = RAW.exec(state.text);
      if (raw) problems.push(`raw text shown: "${raw[0]}"`);
      if (state.wide > 1) problems.push(`scrolls sideways by ${state.wide}px`);
    } catch (e) {
      problems.push(e instanceof Error ? e.message.split("\n")[0]! : String(e));
    }
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${c.name.replace(/[^a-z0-9]+/gi, "-")}-${label}.png` as `${string}.png` }).catch(() => undefined);
    console.log(`${problems.length ? "FAIL" : "ok  "}  ${c.name} (${label})${problems.length ? `: ${problems.join("; ")}` : ""}`);
    if (problems.length) bad++;
    await ctx.close();
  }
}
await browser.close();
console.log(`${ran - bad} of ${ran} passed`);
process.exit(bad ? 1 : 0);
