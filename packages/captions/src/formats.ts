import type { Cue } from "./assemble.ts";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function stamp(ms: number, sep: "," | "."): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.startMs, ",")} --> ${stamp(c.endMs, ",")}\n${c.text}\n`).join("\n");
}

const vttEscape = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function toVtt(cues: Cue[]): string {
  return `WEBVTT\n\n${cues.map((c, i) => `${i + 1}\n${stamp(c.startMs, ".")} --> ${stamp(c.endMs, ".")}\n${vttEscape(c.text)}\n`).join("\n")}`;
}

export function toTxt(cues: Cue[]): string {
  return cues.map((c) => `[${stamp(c.startMs, ".")}] ${c.text.replace(/\n/g, " ")}`).join("\n") + "\n";
}

const TIME_RE = /^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/;

function parseStamp(s: string): number {
  const m = TIME_RE.exec(s.trim());
  if (!m) throw new Error(`Invalid timestamp: ${s}`);
  return Number(m[1]) * 3_600_000 + Number(m[2]) * 60_000 + Number(m[3]) * 1000 + Number(m[4]);
}

function parseBlocks(body: string, unescape: (t: string) => string): Cue[] {
  const blocks = body.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const [a, b] = lines[ti]!.split("-->").map((x) => x.trim().split(/\s+/)[0]!);
    cues.push({ index: cues.length + 1, startMs: parseStamp(a!), endMs: parseStamp(b!), text: unescape(lines.slice(ti + 1).join("\n")), segments: [] });
  }
  return cues;
}

export function parseSrt(text: string): Cue[] {
  return parseBlocks(text, (t) => t);
}

export function parseVtt(text: string): Cue[] {
  const t = text.replace(/^﻿/, "");
  if (!t.startsWith("WEBVTT")) throw new Error("Missing WEBVTT header");
  return parseBlocks(t.slice(t.indexOf("\n")), (x) => x.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
}

/** CSV field with formula-injection protection (= + - @ and leading control characters). */
export function csvField(v: string | number | bigint | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (fields: (string | number | bigint | null | undefined)[]) => fields.map(csvField).join(",");
