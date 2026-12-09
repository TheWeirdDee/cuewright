// Checks the local toolchain and the Aevum Testnet endpoints Cuewright depends on. Reads only; needs no key.
import { execFileSync } from "node:child_process";
import { createPublicClient, erc20Abi, http } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_RPC_URL, TUSD8_ADDRESS } from "@cuewright/aevum";

let bad = 0;
const line = (ok: boolean, what: string, detail: string) => {
  if (!ok) bad++;
  console.log(`${ok ? "✓" : "✗"} ${what.padEnd(16)} ${detail}`);
};
const version = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim().split("\n")[0]!;
  } catch {
    return null;
  }
};

const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
line(major > 22 || (major === 22 && minor >= 12), "node", process.versions.node);
// pnpm is a .cmd shim on Windows; read its version from the environment it sets for scripts it runs.
const pnpm = /pnpm\/(\S+)/.exec(process.env.npm_config_user_agent ?? "")?.[1] ?? null;
line(!!pnpm, "pnpm", pnpm ?? "run this through `make doctor` (pnpm not detected)");
for (const [name, cmd, args] of [
  ["forge", process.env.FORGE ?? "forge", ["--version"]],
  ["python", process.env.PYTHON_BIN ?? "python", ["--version"]],
  ["faster-whisper", process.env.PYTHON_BIN ?? "python", ["-c", "import faster_whisper; print(faster_whisper.__version__)"]],
  ["ffmpeg (PyAV)", process.env.PYTHON_BIN ?? "python", ["-c", "import av; print(av.__version__)"]],
] as const) {
  const v = version(cmd, [...args]);
  line(!!v, name, v ?? "not found");
}

const rpc = process.env.AEVUM_RPC_URL ?? AEVUM_RPC_URL;
const chain = createPublicClient({ transport: http(rpc, { timeout: 15_000 }) });
try {
  const id = await chain.getChainId();
  line(id === AEVUM_CHAIN_ID, "aevum rpc", `${rpc} chain ${id}, head ${await chain.getBlockNumber()}`);
  const [sym, dec] = await Promise.all([
    chain.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "symbol" }),
    chain.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "decimals" }),
  ]);
  line(sym === "tUSD8" && dec === 6, "tUSD8", `${TUSD8_ADDRESS} ${sym}, ${dec} decimals`);
} catch (e) {
  line(false, "aevum rpc", `${rpc} unreachable: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
}

console.log(bad === 0 ? "\nReady." : `\n${bad} problem(s).`);
process.exitCode = bad === 0 ? 0 : 1;
