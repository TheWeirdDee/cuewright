import { formatTusd8 } from "@cuewright/shared/money";

export const EXPLORER = process.env.NEXT_PUBLIC_EXPLORER_URL ?? "https://explorer-test.qday.info";

export const tusd8 = (atomic: string | number | bigint | null | undefined) =>
  atomic === null || atomic === undefined ? "—" : formatTusd8(BigInt(atomic));

export const shortHash = (h: string) => (h.length > 12 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h);

export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const addressUrl = (a: string) => `${EXPLORER}/address/${a}`;

export function clock(ms: number): string {
  // Truncate like the server-side messages do, so 53.6 s reads 0:53 everywhere.
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const range = (startMs: number, endMs: number) => `${clock(startMs)}–${clock(endMs)}`;

export function timeOfDay(iso: string | Date): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" }) + " UTC";
}

export function dateLabel(iso: string | Date): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
