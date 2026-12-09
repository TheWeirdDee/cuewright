// End-to-end buyer flow through a real browser and a real wallet signature path.
//
// Opens the site in Chrome with an injected EIP-1193 wallet that announces itself over EIP-6963, the
// same discovery MetaMask, Rabby and Coinbase Wallet use. Every signature is produced by the test-buyer
// key and every chain read goes to Aevum Testnet, so the run funds and settles a real job.
//
// Env: SITE (default https://cuewright-six.vercel.app), CHROME (path to Chrome), TEST_BUYER_KEYSTORE +
//      KEYSTORE_PASSWORD_FILE or TEST_BUYER_PRIVATE_KEY, AEVUM_RPC_URL, BUDGET (default 0.12), HEADFUL=1.
import puppeteer, { type Page } from "puppeteer-core";
import { createPublicClient, createWalletClient, hexToString, http, isHex, type Hex } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_RPC_URL, aevumChain, explorerTx } from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";

const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BUDGET = process.env.BUDGET || "0.12";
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
      return wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : undefined });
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

async function main() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: process.env.HEADFUL ? false : true, args: ["--window-size=1280,900"] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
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
    await page.locator("::-p-text(1. Recording)").setTimeout(90_000).wait();
    log("signed in with the wallet (SIWE)");

    await page.locator("button.panel.card-hover").setTimeout(30_000).click();
    log("imported the licensed sample; waiting for it to be prepared");
    await page.locator("::-p-text(2. Providers)").setTimeout(240_000).wait();
    const budget = await page.$("input.field.mono");
    if (!budget) throw new Error("budget field missing");
    await budget.click({ count: 3 });
    await budget.type(BUDGET);
    await clickText(page, "Review payment");
    await page.waitForFunction(() => location.pathname.endsWith("/approve"), { timeout: 60_000 });
    const jobId = new URL(page.url()).pathname.split("/")[3]!;
    log(`job ${jobId}: reviewing the payment`);

    await page.locator("button.btn-primary::-p-text(Approve)").setTimeout(60_000).click();
    await page.waitForFunction(() => !location.pathname.endsWith("/approve"), { timeout: 180_000 });
    log("approved: mandate and token authorization signed, relayer funding");

    let last = "";
    for (let i = 0; i < 120; i++) {
      const job = (await page.evaluate(async (id) => (await fetch(`/v1/jobs/${id}`, { credentials: "include" })).json(), jobId)) as {
        data: { status: string; segments: { state: string }[]; accounting: { paid: string; refunded: string; fundingTx: string | null; closeTx: string | null } | null };
      };
      const d = job.data;
      const line = `${d.status} ${d.segments.map((s) => s.state[0]).join("")} paid=${d.accounting?.paid ?? "-"}`;
      if (line !== last) log(line);
      last = line;
      if (["COMPLETE", "EXPIRED", "CANCELLED", "FAILED"].includes(d.status)) {
        if (d.accounting?.fundingTx) log(`funding  ${explorerTx(d.accounting.fundingTx)}`);
        if (d.accounting?.closeTx) log(`close    ${explorerTx(d.accounting.closeTx)}`);
        log(`wallet requests signed: ${signed.join("; ")}`);
        if (d.status !== "COMPLETE") process.exitCode = 1;
        return;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error("job did not finish in 10 minutes");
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
