// Browser checks for the demo-wallet dead end, short mobile menus and native scrolling.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const site = process.env.SITE || "http://localhost:3105";
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const shots = process.env.SHOTS || "../tmp/nav-shots";
await mkdir(shots, { recursive: true });
try {
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 900]] as const) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(String(e)));
    await page.setViewport({ width, height, isMobile: width < 1024, hasTouch: width < 1024 });
    await page.setRequestInterception(true);
    page.on("request", r => {
      const path = new URL(r.url()).pathname;
      if (!path.startsWith("/v1/")) return void r.continue();
      const data = path === "/v1/me" ? { wallet: "0x2bEFE49dfcdFA89d3B4273D6AdB744006d9E960f", workspaceId: "test", csrfToken: "test", isDemo: true, provider: null } : [];
      void r.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
    });
    await page.goto(`${site}/app/keys`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector("h1");
    assert.match(await page.$eval("h1", e => e.textContent || ""), /own wallet/);
    assert(await page.$('a[href="/app"]'), "return route exists");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "workspace overflow");
    await page.screenshot({ path: `${shots}/keys-${width}.png`, fullPage: true });
    if (width < 1024) {
      await page.click('button[aria-controls="ws-nav"]');
      await page.waitForSelector("#ws-nav");
      await new Promise(r => setTimeout(r, 700));
      const bounds = await page.$eval("#ws-nav", el => {
        el.scrollTop = el.scrollHeight;
        return { bottom: el.getBoundingClientRect().bottom, height: el.clientHeight, scroll: el.scrollTop, total: el.scrollHeight, viewport: innerHeight };
      });
      assert(bounds.bottom <= bounds.viewport + 1, "menu fits viewport");
      assert(bounds.total <= bounds.height || bounds.scroll > 0, "menu scrolls to account controls");
      await page.screenshot({ path: `${shots}/menu-${width}.png` });
      await page.keyboard.press("Escape");
      assert.equal(await page.$("#ws-nav"), null);
      assert(await page.$eval('button[aria-controls="ws-nav"]', el => el === document.activeElement), "Escape restores focus");
      await page.click('button[aria-controls="ws-nav"]');
      await page.click('#ws-nav a[href="/app/keys"]');
      assert.equal(await page.$("#ws-nav"), null, "same-page selection closes menu");
      assert(!await page.evaluate(() => document.documentElement.classList.contains("lenis")), "touch uses native scrolling");
    }
    await page.goto(`${site}/docs`, { waitUntil: "domcontentloaded", timeout: 60000 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "public page overflow");
    if (width < 1024) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const cdp = await page.createCDPSession();
      const x = Math.round(width / 2), y = Math.round(height * .8);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * height * .05 }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await new Promise(r => setTimeout(r, 350));
      assert(await page.evaluate(() => scrollY > 0), "touch swipe scrolls the page");
      await cdp.detach();
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert(await page.evaluate(() => scrollY > 0), "page can scroll");
    if (width < 768) {
      await page.click('button[aria-controls="mobile-nav"]');
      await page.waitForSelector("#mobile-nav");
      await new Promise(r => setTimeout(r, 1200));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "open public menu has no horizontal overflow");
      await page.screenshot({ path: `${shots}/public-menu-${width}.png` });
      const fits = await page.$eval("#mobile-nav", el => el.getBoundingClientRect().bottom <= innerHeight + 1);
      assert(fits, "public menu fits viewport");
      await page.keyboard.press("Escape");
    }
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await page.goto(`${site}/app/keys`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector("h1");
    assert.equal(await page.$eval("h1", el => getComputedStyle(el).opacity), "1", "reduced motion leaves content visible");
    assert.deepEqual(errors, []);
    console.log(`PASS navigation ${width}x${height}`);
    await page.close();
  }
} finally { await browser.close(); }
