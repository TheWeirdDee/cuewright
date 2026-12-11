import puppeteer from "puppeteer-core";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
const OUT = resolve(process.env.SHOTS || "../tmp/layout-shots") + "/";
await mkdir(OUT, { recursive: true });
const b = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
for (const [w, h] of [[360, 780], [768, 1000], [1280, 850]] as const)
  for (const path of ["/", "/demo", "/docs", "/evidence", "/evidence/run_2ad3c394aff0", "/preview", "/providers", "/provider", "/app", "/app/jobs/new", "/app/keys", "/nope"]) {
    const p = await b.newPage();
    const errs: string[] = [];
    p.on("pageerror", (e) => errs.push(String(e)));
    await p.setViewport({ width: w, height: h });
    await p.goto((process.env.SITE || "http://localhost:3105") + path, { waitUntil: "networkidle2", timeout: 60000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    const r = await p.evaluate(`(() => {
      const named = (e) => (e.textContent || "").trim() || e.getAttribute("aria-label") || e.getAttribute("title") || e.querySelector("img[alt],svg[aria-label],title");
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        h1: document.querySelectorAll("h1").length,
        unnamed: [...document.querySelectorAll("a,button")].filter((e) => e.offsetParent && !named(e)).map((e) => e.outerHTML.slice(0, 80)),
        inputs: [...document.querySelectorAll("input,select,textarea")].filter((e) => e.offsetParent && !(e.labels && e.labels.length) && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby")).map((e) => e.outerHTML.slice(0, 80)),
        noAlt: document.querySelectorAll("img:not([alt])").length,
        dupIds: [...document.querySelectorAll("[id]")].map((e) => e.id).filter((x, i, a) => a.indexOf(x) !== i),
      };
    })()`) as Record<string, unknown>;
    console.log(w, path, JSON.stringify(r), errs.join("|"));
    if (path === "/demo" || path.startsWith("/evidence/")) {
      const el = await p.$("section[aria-labelledby=proof-h]");
      if (el) await el.screenshot({ path: (OUT + "proof" + path.replace(/\W/g, "").slice(0, 8) + w + ".png") as `${string}.png` });
      else console.log("NO PROOF", path, w);
    }
    await p.close();
  }
await b.close();
