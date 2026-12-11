// End-to-end buyer flow through a real browser and a real wallet signature path.
//
// Opens the site in Chrome with an injected EIP-1193 wallet that announces itself over EIP-6963, the
// same discovery MetaMask, Rabby and Coinbase Wallet use. Every signature is produced by the test-buyer
// key and every chain read goes to Aevum Testnet, so the run funds and settles a real job.
//
// Env: SITE (default https://cuewright-six.vercel.app), CHROME (path to Chrome), TEST_BUYER_KEYSTORE +
//      KEYSTORE_PASSWORD_FILE or TEST_BUYER_PRIVATE_KEY, AEVUM_RPC_URL, BUDGET (default 0.12), HEADFUL=1,
//      CHROME_ARGS (extra Chrome flags, separated by ;),
//      OWNER_ACTIONS=1 to revoke the agent and cancel mid-job instead of waiting for completion,
//      REVIEW=1 to choose "I approve each section": reject the first section shown, check that a stale or repeated
//      decision is refused, approve every other version (including the replacement), then download the SRT.
//      UPLOAD=<path> uploads that recording instead of importing the licensed sample.
//      DELETE_CHECK=1 after completion collects every signed link and download, deletes the recording and its
//      subtitles from the job page, and checks that each link and file is gone while the receipts remain.
import puppeteer, { type Page } from "puppeteer-core";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createPublicClient, createWalletClient, hexToString, http, isHex, type Hex } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_RPC_URL, aevumChain, explorerTx } from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";

const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BUDGET = process.env.BUDGET || "0.12";
/** OWNER_ACTIONS=1: after the first payment, revoke the agent and cancel from the job page (needs tQDAY for gas). */
const OWNER_ACTIONS = process.env.OWNER_ACTIONS === "1";
const REVIEW = process.env.REVIEW === "1";
const UPLOAD = process.env.UPLOAD || "";
const DELETE_CHECK = process.env.DELETE_CHECK === "1";
/** DELETE_ONLY=<jobId>: sign in and run only the deletion check on a job of the test buyer that has already closed. */
const DELETE_ONLY = process.env.DELETE_ONLY || "";
const VIDEO_CAPTURE_DIR = process.env.VIDEO_CAPTURE_DIR;
async function videoShot(page: Page, name: string) {
  if (!VIDEO_CAPTURE_DIR) return;
  await mkdir(VIDEO_CAPTURE_DIR, { recursive: true });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: resolve(VIDEO_CAPTURE_DIR, `${name}.png`) as `${string}.png` });
}
const chain = aevumChain(process.env.AEVUM_RPC_URL || AEVUM_RPC_URL);
const account = loadRoleAccount("test-buyer");
const rpc = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, account, transport: http() });
const chainHex = `0x${AEVUM_CHAIN_ID.toString(16)}`;
const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);
const signed: string[] = [];

/** The wallet's request handler, run in Node. The page only ever sees signatures and public data. */
async function handle(method: string, params: unknown[]): Promise<unknown> {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [account.address];
    case "eth_chainId":
      return chainHex;
    case "net_version":
      return String(AEVUM_CHAIN_ID);
    case "wallet_switchEthereumChain":
    case "wallet_addEthereumChain":
      return null;
    case "wallet_requestPermissions":
    case "wallet_getPermissions":
      return [{ parentCapability: "eth_accounts" }];
    case "personal_sign": {
      const [msg] = params as [Hex | string];
      signed.push("personal_sign (sign-in message)");
      return account.signMessage({ message: isHex(msg) ? hexToString(msg) : msg });
    }
    case "eth_signTypedData_v4": {
      const typed = JSON.parse(params[1] as string) as { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> };
      const { EIP712Domain: _drop, ...types } = typed.types;
      signed.push(`eth_signTypedData_v4 ${typed.primaryType} (${String(typed.domain.name)})`);
      return account.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message } as Parameters<typeof account.signTypedData>[0]);
    }
    case "eth_sendTransaction": {
      const [tx] = params as [{ to: Hex; data?: Hex; value?: Hex }];
      signed.push(`eth_sendTransaction to ${tx.to}`);
      return wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : undefined } as Parameters<typeof wallet.sendTransaction>[0]);
    }
    default:
      return rpc.request({ method, params } as never);
  }
}

const PROVIDER = `(() => {
  const listeners = {};
  const provider = {
    isCuewrightE2E: true,
    request: async ({ method, params }) => {
      const out = JSON.parse(await window.__cwWallet(method, JSON.stringify(params ?? [])));
      if (out.error) { const e = new Error(out.error.message); e.code = out.error.code; throw e; }
      return out.result;
    },
    on: (ev, fn) => { (listeners[ev] ||= []).push(fn); return provider; },
    removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); return provider; },
  };
  const info = Object.freeze({ uuid: "6f1e2c8a-0b7e-4f0e-9d33-5c3a1e2f7b10", name: "Cuewright E2E Wallet", rdns: "dev.cuewright.e2e",
    icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiPjxyZWN0IHdpZHRoPSIxIiBoZWlnaHQ9IjEiIGZpbGw9IiNmMDhhNTIiLz48L3N2Zz4=" });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();`;

async function clickText(page: Page, text: string, timeout = 60_000) {
  await page.locator(`::-p-text(${text})`).setTimeout(timeout).click();
}

/** Collect every way to reach the recording and its text, delete from the job page, then try each again. */
async function deletionCheck(page: Page, jobId: string) {
  const get = (url: string) =>
    page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: "include" });
      const t = await r.text();
      return { status: r.status, bytes: t.length, body: t };
    }, url);
  const snap = JSON.parse(await page.evaluate(async (id) => JSON.stringify(await (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json()), jobId)) as {
    data: { mediaId: string; receipts: unknown[] };
  };
  const mediaId = snap.data.mediaId;
  const receiptsBefore = snap.data.receipts.length;
  const audio = JSON.parse((await get(`/v1/media/${mediaId}/audio-url`)).body) as { data: { url: string } };
  const arts = JSON.parse(
    await page.evaluate(async (id) => JSON.stringify(await (await fetch(`/v1/jobs/${id}/artifacts`, { credentials: "include" })).json()), jobId),
  ) as { data: { type: string; download: { url: string } }[] };
  const targets: [string, string][] = [
    ["signed link to the recording", audio.data.url],
    ...arts.data.map((a) => [`signed link to ${a.type}`, a.download.url] as [string, string]),
    ["SRT download", `/v1/jobs/${jobId}/artifacts/SRT/download`],
    ["VTT download", `/v1/jobs/${jobId}/artifacts/VTT/download`],
    ["waveform", `/v1/jobs/${jobId}/waveform`],
  ];
  const details = async () => JSON.parse((await get(`/v1/media/${mediaId}`)).body) as { data: { status: string; file_name: string } };
  const d0 = await details();
  log(`before: recording record → ${d0.data.status}, "${d0.data.file_name}"`);
  for (const [name, url] of targets) {
    const r = await get(url);
    log(`before: ${name} → ${r.status} (${r.bytes} bytes)`);
    if (r.status !== 200) process.exitCode = 1;
  }
  const cuesBefore = JSON.parse((await get(`/v1/jobs/${jobId}/cues`)).body) as { data: { original: unknown } };
  log(`before: subtitle text on the job page → ${cuesBefore.data.original ? "present" : "missing"}`);

  log("owner: Delete recording and subtitles (job page)");
  await page.reload({ waitUntil: "networkidle2" });
  await page.locator("button::-p-text(Delete recording and subtitles)").setTimeout(30_000).click();
  await page.locator("button::-p-text(Yes, delete everything)").setTimeout(10_000).click();
  await page.locator("::-p-text(Links handed out earlier no longer work.)").setTimeout(60_000).wait();

  for (const [name, url] of targets) {
    const r = await get(url);
    const gone = r.status === 404 || r.status === 403;
    log(`after:  ${name} → ${r.status} ${gone ? "gone" : "STILL AVAILABLE"}`);
    if (!gone) process.exitCode = 1;
  }
  const d1 = await details();
  const named = d1.data.file_name === d0.data.file_name;
  log(`after:  recording record → ${d1.data.status}, ${named ? "ORIGINAL NAME STILL STORED" : `name replaced ("${d1.data.file_name}")`}`);
  if (d1.data.status !== "DELETED" || named) process.exitCode = 1;
  const cuesAfter = JSON.parse((await get(`/v1/jobs/${jobId}/cues`)).body) as { data: { original: unknown; revision: unknown } };
  log(`after:  subtitle text on the job page → ${cuesAfter.data.original || cuesAfter.data.revision ? "STILL PRESENT" : "gone"}`);
  if (cuesAfter.data.original || cuesAfter.data.revision) process.exitCode = 1;
  const after = JSON.parse(await page.evaluate(async (id) => JSON.stringify(await (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json()), jobId)) as {
    data: { title: string; receipts: unknown[] };
  };
  log(`after:  job title "${after.data.title}", on-chain receipts ${after.data.receipts.length} of ${receiptsBefore} still listed`);
  if (after.data.receipts.length !== receiptsBefore) process.exitCode = 1;
  const again = await page.evaluate(async (id) => {
    const me = await (await fetch("/v1/me", { credentials: "include" })).json();
    const r = await fetch(`/v1/jobs/${id}/data`, { method: "DELETE", credentials: "include", headers: { "x-csrf-token": me.data.csrfToken } });
    return { status: r.status, body: await r.json() };
  }, jobId);
  log(`check: deleting again → ${again.status} alreadyDeleted=${again.body?.data?.alreadyDeleted}`);
}

async function main() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: process.env.HEADFUL ? false : true, args: ["--window-size=1280,900", ...(process.env.CHROME_ARGS || "").split(";").filter(Boolean)] });
  try {
    const page = await browser.newPage();
    await page.setViewport(VIDEO_CAPTURE_DIR ? { width: 1440, height: 900, deviceScaleFactor: 1.5 } : { width: 1280, height: 900 });
    await page.exposeFunction("__cwWallet", async (method: string, paramsJson: string) => {
      try {
        return JSON.stringify({ result: await handle(method, JSON.parse(paramsJson) as unknown[]) });
      } catch (e) {
        return JSON.stringify({ error: { code: (e as { code?: number }).code ?? -32603, message: (e as Error).message } });
      }
    });
    await page.evaluateOnNewDocument(PROVIDER);
    page.on("pageerror", (e) => log(`page error: ${(e as Error).message}`));

    log(`buyer ${account.address}`);
    await page.goto(`${SITE}/app/jobs/new`, { waitUntil: "networkidle2" });
    log("wallet picker: choosing Cuewright E2E Wallet");
    await clickText(page, "Cuewright E2E Wallet");
    if (DELETE_ONLY) {
      await page.locator("::-p-text(1. Choose audio)").setTimeout(90_000).wait();
      await page.goto(`${SITE}/app/jobs/${DELETE_ONLY}`, { waitUntil: "networkidle2" });
      await deletionCheck(page, DELETE_ONLY);
      return;
    }
    await page.locator("::-p-text(1. Choose audio)").setTimeout(90_000).wait();
    log("signed in with the wallet (SIWE)");

    if (UPLOAD) {
      await page.locator("::-p-text(I have permission to process this recording.)").setTimeout(30_000).click();
      const input = await page.waitForSelector('input[type="file"]:not([disabled])', { timeout: 15_000 });
      await (input as unknown as { uploadFile(p: string): Promise<void> }).uploadFile(UPLOAD);
      log(`uploaded ${UPLOAD.split(/[\/]/).pop()}; waiting for it to be prepared`);
    } else {
      await page.locator("button.well.card-hover").setTimeout(30_000).click();
      log("imported the licensed sample; waiting for it to be prepared");
    }
    await page.locator("::-p-text(Workers who may transcribe it)").setTimeout(240_000).wait();
    if (REVIEW) {
      await clickText(page, "I approve each section");
      log("review mode: I approve each section");
    }
    const budget = await page.$("input.field.mono");
    if (!budget) throw new Error("budget field missing");
    await budget.click({ count: 3 });
    await budget.type(BUDGET);
    await clickText(page, "Continue to approval");
    await page.waitForFunction(() => location.pathname.endsWith("/approve"), { timeout: 60_000 });
    const jobId = new URL(page.url()).pathname.split("/")[3]!;
    log(`job ${jobId}: reviewing the payment`);
    await page.locator("button.btn-primary::-p-text(Approve)").setTimeout(60_000).wait();
    await videoShot(page, "owner-approval");

    await page.locator("button.btn-primary::-p-text(Approve)").setTimeout(60_000).click();
    await page.waitForFunction(() => !location.pathname.endsWith("/approve"), { timeout: 180_000 });
    log("approved: mandate and token authorization signed, relayer funding");

    let last = "";
    let stage: "run" | "revoked" | "cancelling" = "run";
    let rejected: { resultId: string; commitment: string; segmentIndex: number } | null = null;
    const approved = new Set<string>();
    for (let i = 0; i < (REVIEW ? 450 : 120); i++) {
      if (REVIEW) {
        const reviews = (await page.evaluate(async (id) => (await fetch(`/v1/jobs/${id}/reviews`, { credentials: "include" })).json(), jobId)) as {
          data: { resultId: string; commitment: string; segmentIndex: number; attempt: number; status: string; textAvailable: boolean; cues: { text: string }[] }[];
        };
        for (const r of reviews.data.filter((x) => x.status === "PENDING" && x.textAvailable)) {
          const label = `Section ${r.segmentIndex + 1}, attempt ${r.attempt}`;
          const decision = !rejected ? "Reject" : "Approve and pay";
          if (decision === "Approve and pay" && approved.has(r.resultId)) continue;
          // Click the real button on the card the owner sees.
          const card = await page.waitForSelector(`article[aria-label="${label}"]`, { timeout: 15_000 });
          const btn = await card!.waitForSelector(`::-p-text(${decision})`, { timeout: 5_000 });
          await btn!.click();
          log(`owner: ${decision === "Reject" ? "rejected" : "approved"} ${label} (${r.cues.length} cues, commitment ${r.commitment.slice(0, 10)}…)`);
          if (decision === "Reject") {
            rejected = r;
            await new Promise((res) => setTimeout(res, 1500));
            const post = (body: unknown) =>
              page.evaluate(async (args) => {
                const me = await (await fetch("/v1/me", { credentials: "include" })).json();
                const res = await fetch(`/v1/jobs/${args.id}/segments/${args.idx}/review`, {
                  method: "POST", credentials: "include",
                  headers: { "content-type": "application/json", "x-csrf-token": me.data.csrfToken },
                  body: JSON.stringify(args.body),
                });
                return { status: res.status, body: await res.json() };
              }, { id: jobId, idx: r.segmentIndex, body });
            const again = await post({ resultId: r.resultId, commitment: r.commitment, decision: "REJECT" });
            log(`check: repeating the rejection → ${again.status} recorded=${again.body?.data?.recorded}`);
            if (again.status !== 200 || again.body?.data?.recorded !== false) throw new Error("repeated decision was not idempotent");
            const flip = await post({ resultId: r.resultId, commitment: r.commitment, decision: "APPROVE" });
            log(`check: approving the rejected version → ${flip.status} ${flip.body?.error?.message ?? ""}`);
            if (flip.status !== 409) throw new Error("approving a rejected version was not refused");
            const wrong = await post({ resultId: r.resultId, commitment: `0x${"0".repeat(64)}`, decision: "REJECT" });
            log(`check: decision with a different commitment → ${wrong.status === 200 && wrong.body?.data?.recorded === false ? "already recorded, unchanged" : wrong.status}`);
          } else approved.add(r.resultId);
        }
      }
      // Tolerate the API being briefly unreachable (a restart drill restarts it mid-job).
      const raw = await page
        .evaluate(async (id) => {
          const r = await fetch(`/v1/jobs/${id}`, { credentials: "include" });
          return r.ok ? r.json() : { unavailable: r.status };
        }, jobId)
        .catch((e: Error) => ({ unavailable: e.message }));
      if ("unavailable" in raw) {
        if (last !== "unavailable") log(`API unavailable (${String(raw.unavailable)}); still polling`);
        last = "unavailable";
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }
      const job = raw as {
        data: { status: string; pauseReason?: string | null; segments: { state: string }[]; accounting: { paid: string; refunded: string; state: string; fundingTx: string | null; closeTx: string | null } | null };
      };
      const d = job.data;
      const line = `${d.status}${d.pauseReason ? `(${d.pauseReason})` : ""} ${d.segments.map((s) => s.state[0]).join("")} paid=${d.accounting?.paid ?? "-"} chain=${d.accounting?.state ?? "-"}`;
      if (line !== last) log(line);
      last = line;
      if (OWNER_ACTIONS && stage === "run" && d.segments.some((s) => s.state === "SETTLED")) {
        log("owner: revoking the agent from the job page");
        await page.locator("button::-p-text(Revoke agent on Aevum)").setTimeout(30_000).click();
        await videoShot(page, "owner-revoke-confirmation");
        await page.locator("button.btn-primary::-p-text(Revoke agent)").setTimeout(30_000).click();
        await page.locator("::-p-text(Revocation sent.)").setTimeout(120_000).wait();
        stage = "revoked";
      }
      if (OWNER_ACTIONS && stage === "revoked" && d.pauseReason === "agent_revoked") {
        log("owner: agent revoked on chain; cancelling for a refund");
        await videoShot(page, "owner-revoked");
        if (VIDEO_CAPTURE_DIR) {
          const snapshot = await page.evaluate(async (id) => (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json(), jobId);
          await writeFile(resolve(VIDEO_CAPTURE_DIR, "revoked.json"), JSON.stringify(snapshot, null, 2));
        }
        await page.reload({ waitUntil: "networkidle2" });
        await page.locator("button::-p-text(Cancel and refund)").setTimeout(30_000).click();
        await page.locator("button.btn-accent::-p-text(Cancel and refund)").setTimeout(30_000).click();
        await page.locator("::-p-text(Cancellation sent.)").setTimeout(120_000).wait();
        stage = "cancelling";
      }
      if (["COMPLETE", "EXPIRED", "CANCELLED", "FAILED"].includes(d.status)) {
        if (VIDEO_CAPTURE_DIR) {
          await videoShot(page, "owner-final");
          const snapshot = await page.evaluate(async (id) => (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json(), jobId);
          await writeFile(resolve(VIDEO_CAPTURE_DIR, "owner.json"), JSON.stringify({ jobId, signed, snapshot }, null, 2));
        }
        if (d.accounting?.fundingTx) log(`funding  ${explorerTx(d.accounting.fundingTx)}`);
        if (d.accounting?.closeTx) log(`close    ${explorerTx(d.accounting.closeTx)}`);
        log(`refunded ${d.accounting?.refunded ?? "-"} atomic`);
        log(`wallet requests signed: ${signed.join("; ")}`);
        if (d.status !== (OWNER_ACTIONS ? "CANCELLED" : "COMPLETE")) process.exitCode = 1;
        if (DELETE_CHECK && d.status === "COMPLETE") await deletionCheck(page, jobId);
        if (REVIEW && d.status === "COMPLETE") {
          const snap = (await page.evaluate(async (id) => (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json(), jobId)) as {
            data: { attempts: { segmentIndex: number; nonce: string; state: string; provider: { name: string }; settleTx: string | null }[]; receipts: { event: string; segmentIndex: number | null; nonce: string | null }[] };
          };
          const settled = snap.data.receipts.filter((x) => x.event === "SegmentSettled");
          for (const a of snap.data.attempts.filter((x) => x.segmentIndex === rejected?.segmentIndex)) {
            const paid = settled.some((x) => x.segmentIndex === a.segmentIndex && String(x.nonce) === String(a.nonce));
            log(`section ${a.segmentIndex + 1} attempt ${a.nonce} by ${a.provider.name}: ${a.state}, ${paid ? "paid on chain" : "not paid on chain"}${a.settleTx ? ` ${explorerTx(a.settleTx)}` : ""}`);
          }
          const perSeg = new Map<number, number>();
          for (const x of settled) perSeg.set(x.segmentIndex!, (perSeg.get(x.segmentIndex!) ?? 0) + 1);
          log(`SegmentSettled per section: ${[...perSeg.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k + 1}:${v}`).join(" ")}`);
          if ([...perSeg.values()].some((v) => v !== 1)) process.exitCode = 1;
          const srt = (await page.evaluate(async (id) => {
            const r = await fetch(`/v1/jobs/${id}/artifacts/SRT/download`, { credentials: "include" });
            return { status: r.status, text: await r.text() };
          }, jobId)) as { status: number; text: string };
          const cues = srt.text.split(/\r?\n\r?\n/).filter((b) => b.includes("-->")).length;
          log(`SRT download: HTTP ${srt.status}, ${cues} cues`);
          if (srt.status !== 200 || cues === 0) process.exitCode = 1;
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    throw new Error(`job did not finish in ${REVIEW ? 30 : 8} minutes`);
  } catch (e) {
    const page = (await browser.pages()).at(-1);
    if (page) {
      const text = await page.evaluate(() => document.querySelector("main")?.innerText ?? "").catch(() => "");
      log(`failed at ${page.url()}
--- page ---
${text.slice(0, 1500)}
---`);
      await page.screenshot({ path: process.env.FAIL_SHOT || "wallet-flow-failure.png" }).catch(() => {});
    }
    log(`wallet requests signed: ${signed.join("; ") || "none"}`);
    throw e;
  } finally {
    await browser.close();
  }
}

await main();
