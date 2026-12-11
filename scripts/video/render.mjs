import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../..");
const envText = readFileSync(resolve(root, ".env.video"), "utf8");
const runtime = process.env.VIDEO_RUNTIME || envText.match(/^VIDEO_RUNTIME=(.+)$/m)?.[1]?.trim();
if (!runtime) throw new Error("Set VIDEO_RUNTIME to an existing Remotion workspace");
const require = createRequire(resolve(runtime, "package.json"));
const { bundle } = require("@remotion/bundler");
const { selectComposition, renderMedia, renderStill } = require("@remotion/renderer");
const out = resolve(root, "out/video"); mkdirSync(out, { recursive: true });
const props = JSON.parse(readFileSync(resolve(root, process.env.VIDEO_PROPS_FILE || "tmp/video/props.json"), "utf8"));
const serveUrl = await bundle({ entryPoint: resolve(root, "scripts/video/Root.tsx"), outDir: resolve(root, "tmp/video/bundle"), publicDir: resolve(root, "tmp/video/public"), enableCaching: false, webpackOverride: (config) => ({ ...config, resolve: { ...config.resolve, alias: { ...config.resolve?.alias, react: resolve(runtime, "node_modules/react"), "react-dom": resolve(runtime, "node_modules/react-dom"), remotion: resolve(runtime, "node_modules/remotion") } } }) });
const options = { serveUrl, inputProps: props, browserExecutable: process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe", logLevel: "warn" };
const composition = await selectComposition({ ...options, id: "CuewrightDemo" });
if (process.argv.includes("--stills")) {
  for (const sec of [3, 22, 48, 70, 97, 119, 145, 156]) {
    await renderStill({ ...options, composition, frame: sec * 30, output: resolve(out, `preview-${sec}.png`) });
    console.log(`Preview ${sec}s`);
  }
} else {
  let last = -1;
  await renderMedia({ ...options, composition, codec: "h264", crf: 17, audioCodec: "aac", audioBitrate: "192k", pixelFormat: "yuv420p", outputLocation: resolve(out, "cuewright-demo.mp4"), concurrency: 3, timeoutInMilliseconds: 120000, onProgress: ({ progress }) => { const pct = Math.floor(progress * 100 / 5) * 5; if (pct !== last) { last = pct; console.log(`Render ${pct}%`); } } });
  console.log("Finished: out/video/cuewright-demo.mp4");
}
