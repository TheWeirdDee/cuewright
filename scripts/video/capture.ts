// Genuine browser captures. Archive mode reads public evidence only; --live creates a sponsored testnet job.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const site = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const dir = resolve(process.env.VIDEO_CAPTURE_DIR || "../tmp/video/capture");
const live = process.argv.includes("--live");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
await mkdir(dir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, args: ["--hide-scrollbars", ...(process.env.CHROME_DNS_RULES ? [`--host-resolver-rules=${process.env.CHROME_DNS_RULES}`] : [])] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1.5 });
const marks: { name: string; at: string; file: string; url: string; boxes: Record<string, unknown> }[] = [];
let stopRecording: (() => Promise<void>) | undefined;
async function shot(name: string, selectors: Record<string, string> = {}) {
  const boxes: Record<string, unknown> = {};
  for (const [key, selector] of Object.entries(selectors)) {
    const el = await page.$(selector);
    boxes[key] = await el?.boundingBox();
  }
  const file = `${name}.png`;
  await page.screenshot({ path: resolve(dir, file) as `${string}.png` });
  marks.push({ name, at: new Date().toISOString(), file, url: page.url(), boxes });
  await writeFile(resolve(dir, "marks.json"), JSON.stringify(marks, null, 2));
  console.log(`Captured ${name}`);
}
async function focus(selector: string) {
  await page.$eval(selector, (el) => el.scrollIntoView({ block: "center" }));
  await pause(700);
}
async function json(path: string): Promise<any> {
  return page.evaluate(async (p) => {
    const r = await fetch(p, { credentials: "include" });
    if (!r.ok) throw new Error(`Read failed: HTTP ${r.status}`);
    return r.json();
  }, path);
}
try {
  await page.goto(`${site}/demo`, { waitUntil: "networkidle2" });
  await pause(1200);
  const network = await json("/v1/network");
  await writeFile(resolve(dir, "network.json"), JSON.stringify(network, null, 2));
  await shot("demo-start", { button: "button.btn-primary" });
  let runId = process.env.RUN_ID;
  if (live) {
    let status = await json("/v1/demo/status");
    for (let retry = 0; !status.data.ready && retry < 15; retry++) {
      console.log(`Waiting for recording readiness: ${status.data.reason || "services warming up"}`);
      await pause(8000);
      status = await json("/v1/demo/status");
    }
    if (!status.data.ready) throw new Error(status.data.reason || "Hosted demo is unavailable");
    if (!status.data.checks.verifier && process.env.ALLOW_OLDER_DEPLOYMENT !== "1") throw new Error("Recording gate: hosted API predates reviewed readiness checks. Deploy reviewed build or explicitly label the older deployment.");
    const cdp = await page.createCDPSession();
    const frames: { file: string; time: number }[] = [];
    const pending: Promise<void>[] = [];
    const epoch = Date.now();
    let lastFrame = 0;
    await mkdir(resolve(dir, "raw"), { recursive: true });
    cdp.on("Page.screencastFrame", (e) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId });
      if (Date.now() - lastFrame < 100) return;
      lastFrame = Date.now();
      const file = `raw/${String(frames.length).padStart(6, "0")}.jpg`;
      frames.push({ file, time: (Date.now() - epoch) / 1000 });
      pending.push(writeFile(resolve(dir, file), Buffer.from(e.data, "base64")));
    });

    stopRecording = async () => { await cdp.send("Page.stopScreencast"); await Promise.all(pending); await writeFile(resolve(dir, "raw-frames.json"), JSON.stringify(frames)); };
    await page.locator("button::-p-text(Run the live demo)").click();
    for (let i = 0; i < 120 && !/\/app\/jobs\/[\w-]+$/.test(new URL(page.url()).pathname); i++) await pause(2000);
    if (!/\/app\/jobs\/[\w-]+$/.test(new URL(page.url()).pathname)) { await shot("start-failed"); throw new Error("Demo did not navigate to its job"); }
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 88, everyNthFrame: 2 });
    const jobId = new URL(page.url()).pathname.split("/").at(-1)!;
    await writeFile(resolve(dir, "job-id.txt"), jobId);
    // Use the real demo control as soon as it becomes available. On fast CPUs a
    // worker can finish between orchestrator polls, so the automatic drill may miss it.
    const interruption = process.env.MANUAL_INTERRUPT === "1" ? (async () => {
      try {
        const button = await page.waitForSelector("button::-p-text(Pause Cuewright's test worker)", { timeout: 180_000 });
        await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.includes("Pause Cuewright's test worker") && !b.disabled), { timeout: 180_000, polling: 100 });
        await button!.click();
        await writeFile(resolve(dir, "operator-interruption.json"), JSON.stringify({ at: new Date().toISOString(), jobId, action: "Clicked the supported Pause Cuewright's test worker control" }, null, 2));
        console.log("Controlled interruption clicked on the real demo page");
      } catch { console.log("Automatic recovery drill remains active; no manual interruption was available"); }
    })() : Promise.resolve();
    const started = Date.now();
    let last = "";
    while (Date.now() - started < 10 * 60_000) {
      const { data: job } = await json(`/v1/jobs/${jobId}`);
      const state = JSON.stringify([job.status, job.attempts.map((a: any) => [a.segmentIndex, a.nonce, a.state, a.failureCode])]);
      if (state !== last) {
        await pause(1000);
        if (job.attempts.length && await page.$("#segments-h")) {
          await focus("#segments-h");
        }
        await shot(`live-${String(marks.length).padStart(2, "0")}`);
        await writeFile(resolve(dir, `state-${marks.length}.json`), JSON.stringify({ elapsedMs: Date.now() - started, job }, null, 2));
        console.log(`State ${job.status}: ${job.attempts.map((a: any) => `${a.segmentIndex + 1}/${a.nonce}:${a.state}`).join(" ")}`);
        last = state;
      }
      if (["COMPLETE", "CANCELLED", "EXPIRED", "FAILED"].includes(job.status)) {
        if (job.status !== "COMPLETE") throw new Error(`Recording job ended ${job.status}`);
        break;
      }
      await pause(1800);
    }
    const list = await json("/v1/evidence");
    const runs = Array.isArray(list.data) ? list.data : list.data.runs;
    runId = runs.find((r: any) => r.jobId === jobId || r.job_id === jobId)?.runId;
    if (!runId) {
      const latest = await json("/v1/evidence/latest");
      const evidence = await json(`/v1/evidence/${latest.data.runId}`);
      if (evidence.data.job.id !== jobId) throw new Error("Fresh run is not published yet; refusing to substitute another job");
      runId = latest.data.runId;
    }
  }
  if (!runId) runId = (await json("/v1/evidence/latest")).data.runId;
  const evidence = await json(`/v1/evidence/${runId}`);
  await writeFile(resolve(dir, "evidence.json"), JSON.stringify(evidence, null, 2));
  await writeFile(resolve(dir, "capture-kind.json"), JSON.stringify({ live, runId, capturedAt: new Date().toISOString(), deployCommit: network.data.deployCommit }, null, 2));
  await page.goto(`${site}/evidence/${runId}`, { waitUntil: "networkidle2" });
  await pause(1300);
  await shot("completed-overview");
  for (const [name, selector] of [["sections", "#segments-h"], ["money", "#money-h"], ["proof", "#proof-h"]]) {
    if (await page.$(selector!)) { await focus(selector!); await shot(name!, { focus: selector! }); }
  }
  const expired = evidence.data.job.attempts.find((a: any) => a.state === "EXPIRED");
  if (!expired) throw new Error("No expired attempt exists in this run");
  const selector = `button[aria-label^="Segment ${expired.segmentIndex + 1},"]`;
  if (await page.$(selector)) {
    await focus(selector); await page.click(selector); await pause(700); await shot("recovery-section", { section: selector });
    await page.evaluate(() => window.scrollBy(0, 260)); await pause(700); await shot("recovery-detail");
  }
  for (const type of ["srt", "txt"]) {
    const text = await page.evaluate(async (p) => {
      const r = await fetch(p); if (!r.ok) throw new Error(`Artifact HTTP ${r.status}`); return r.text();
    }, `/v1/evidence/${runId}/files/${type}`);
    await writeFile(resolve(dir, `subtitles.${type}`), text);
  }
  const job = evidence.data.job;
  const replacement = job.attempts.find((a: any) => a.segmentIndex === expired.segmentIndex && a.state === "ACCEPTED" && BigInt(a.nonce) > BigInt(expired.nonce));
  if (!replacement?.settleTx) throw new Error("No confirmed replacement payment");
  if (BigInt(job.accounting.funded) !== BigInt(job.accounting.paid) + BigInt(job.accounting.refunded) || BigInt(job.accounting.reserved) !== 0n) throw new Error("Accounting does not reconcile");
  for (const [name, hash] of [["replacement-explorer", replacement.settleTx], ["refund-explorer", job.accounting.closeTx]]) {
    await page.goto(`https://explorer-test.qday.info/tx/${hash}`, { waitUntil: "networkidle2", timeout: 60_000 });
    await pause(1800); await shot(name);
  }
  await writeFile(resolve(dir, "proof.json"), JSON.stringify({ runId, jobId: job.id, chainJobId: job.chainJobId, mainRun: live ? "fresh hosted capture" : "historical run, captured from public evidence", section: expired.segmentIndex + 1, expired, replacement, accounting: job.accounting, links: { app: site, evidence: `${site}/evidence/${runId}`, srt: `${site}/v1/evidence/${runId}/files/srt?download=1`, funding: `https://explorer-test.qday.info/tx/${job.accounting.fundingTx}`, replacement: `https://explorer-test.qday.info/tx/${replacement.settleTx}`, close: `https://explorer-test.qday.info/tx/${job.accounting.closeTx}` } }, null, 2));
} finally { await stopRecording?.(); await browser.close(); }
