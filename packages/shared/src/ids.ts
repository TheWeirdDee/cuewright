import { createHash, randomBytes, randomUUID } from "node:crypto";

export const uuid = (): string => randomUUID();

/** CSPRNG bytes32 as 0x-prefixed lower-case hex. Used for chain job IDs, salts and nonces. */
export const randomBytes32 = (): `0x${string}` => `0x${randomBytes(32).toString("hex")}`;

export const sha256Hex = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** Canonical lower-case address for storage and comparison. */
export const canonicalAddress = (a: string): `0x${string}` => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`Invalid address: ${a}`);
  return a.toLowerCase() as `0x${string}`;
};

/**
 * Deterministic JSON (sorted object keys, no whitespace). Used to hash results and request bodies.
 * Rejects non-finite numbers and bigint (callers stringify money first).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number in canonical JSON");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new Error(`Unsupported value in canonical JSON: ${typeof value}`);
}

/** Hash shown to users: first 6 and last 4 characters. */
export const shortHash = (h: string): string => (h.length > 12 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h);

export const formatTimeRange = (startMs: number, endMs: number): string => `${clock(startMs)}–${clock(endMs)}`;

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}
