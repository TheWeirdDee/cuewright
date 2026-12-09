/**
 * Drive the Cuewright MCP server as a real MCP client over stdio and print what each tool returns.
 *
 *   make mcp-smoke SITE=https://cuewright-six.vercel.app [CUEWRIGHT_API_KEY=cw_...] [BUY=1]
 *
 * With BUY=1 and a test-buyer keystore, it also prepares and buys one x402 preview through the MCP tools, then asks
 * again to show the second call doesn't pay.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE = (process.env.SITE || "https://cuewright-six.vercel.app").replace(/\/$/, "");
const env: Record<string, string> = { ...(process.env as Record<string, string>), CUEWRIGHT_URL: SITE };
if (process.env.BUY === "1") {
  if (process.env.TEST_BUYER_KEYSTORE) env.CUEWRIGHT_PREVIEW_PAYER_KEYSTORE = process.env.TEST_BUYER_KEYSTORE;
  if (process.env.KEYSTORE_PASSWORD_FILE) env.CUEWRIGHT_PREVIEW_PAYER_PASSWORD_FILE = process.env.KEYSTORE_PASSWORD_FILE;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--import", "tsx", join(root, "apps", "mcp", "src", "main.ts")],
  cwd: join(root, "apps", "mcp"),
  env,
  stderr: "inherit",
});
const client = new Client({ name: "cuewright-mcp-smoke", version: "0.1.0" });
await client.connect(transport);

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? "");
const short = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)}… (${s.length} chars)` : s);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = text(r);
  console.log(`\n> ${name} ${JSON.stringify(args)}${r.isError ? "  [error]" : ""}\n${short(t)}`);
  return { ok: !r.isError, t };
};

const tools = (await client.listTools()).tools;
console.log(`tools: ${tools.map((t) => t.name).join(", ")}`);
await call("cuewright_network");
await call("cuewright_providers");
await call("cuewright_samples");
await call("cuewright_latest_evidence");
const jobs = await call("cuewright_list_jobs", { limit: 3 });
if (!process.env.CUEWRIGHT_API_KEY) console.log("(no agent key: job tools answer UNAUTHENTICATED, as intended)");
else if (jobs.ok) {
  const first = (JSON.parse(jobs.t) as { id: string }[])[0];
  if (first) await call("cuewright_receipts", { jobId: first.id });
}

if (process.env.BUY === "1") {
  const samples = JSON.parse((await call("cuewright_samples")).t) as { id: string }[];
  const q = await call("cuewright_preview_quote", { sampleId: samples[0]!.id, startMs: 30_000, durationMs: 10_000 });
  const order = JSON.parse(q.t) as { id: string };
  await call("cuewright_buy_preview", { orderId: order.id });
  await call("cuewright_buy_preview", { orderId: order.id });
}
await client.close();
