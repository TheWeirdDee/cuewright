/** Turn accepted per-segment results into absolute, validated cues. */

export interface Word {
  startMs: number;
  endMs: number;
  text: string;
  confidence?: number;
}

export interface SegmentResultInput {
  index: number;
  /** Core interval in absolute ms (from manifest samples / 16). */
  coreStartMs: number;
  coreEndMs: number;
  /** Absolute ms at which the delivered clip (with context padding) starts. */
  contextStartMs: number;
  words: Word[];
  isLast: boolean;
}

export interface Cue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  segments: number[];
}

export const CUE_RULES = { maxLineChars: 42, maxLines: 2, minMs: 1000, maxMs: 7000, gapBreakMs: 700 } as const;

/** Map relative words to absolute time and keep each word only in the segment whose core interval holds its midpoint. */
export function absoluteWords(results: SegmentResultInput[]): (Word & { segment: number })[] {
  const out: (Word & { segment: number })[] = [];
  for (const r of [...results].sort((a, b) => a.index - b.index)) {
    for (const w of r.words) {
      const start = r.contextStartMs + w.startMs;
      const end = r.contextStartMs + w.endMs;
      const mid = (start + end) / 2;
      const inCore = mid >= r.coreStartMs && (mid < r.coreEndMs || (r.isLast && mid <= r.coreEndMs));
      if (!inCore) continue;
      out.push({
        startMs: Math.max(r.coreStartMs, Math.round(start)),
        endMs: Math.min(r.coreEndMs, Math.round(end)),
        text: w.text,
        ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
        segment: r.index,
      });
    }
  }
  return out;
}

const SENTENCE_END = /[.!?…]["')\]]?$/;

/** Group words into readable cues: ≤2 lines of ≤42 graphemes, 1–7 s, break on sentence end or long gap. */
export function buildCues(words: (Word & { segment: number })[]): Cue[] {
  const cues: Cue[] = [];
  const maxChars = CUE_RULES.maxLineChars * CUE_RULES.maxLines;
  let cur: (Word & { segment: number })[] = [];
  const flush = () => {
    if (!cur.length) return;
    const text = wrap(cur.map((w) => w.text).join(" "));
    cues.push({
      index: cues.length + 1,
      startMs: cur[0]!.startMs,
      endMs: Math.max(cur[cur.length - 1]!.endMs, cur[0]!.startMs + 1),
      text,
      segments: [...new Set(cur.map((w) => w.segment))],
    });
    cur = [];
  };
  for (const w of words) {
    if (cur.length) {
      const prev = cur[cur.length - 1]!;
      const nextLen = graphemes(cur.map((x) => x.text).join(" ") + " " + w.text);
      const tooLong = nextLen > maxChars || w.endMs - cur[0]!.startMs > CUE_RULES.maxMs;
      const gap = w.startMs - prev.endMs > CUE_RULES.gapBreakMs;
      const sentence = SENTENCE_END.test(prev.text) && prev.endMs - cur[0]!.startMs >= CUE_RULES.minMs;
      if (tooLong || gap || sentence) flush();
    }
    cur.push(w);
  }
  flush();
  // Extend short cues toward 1 s without overlapping the next cue.
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    const limit = i + 1 < cues.length ? cues[i + 1]!.startMs : Number.MAX_SAFE_INTEGER;
    if (c.endMs - c.startMs < CUE_RULES.minMs) c.endMs = Math.min(c.startMs + CUE_RULES.minMs, limit);
  }
  return cues;
}

function graphemes(s: string): number {
  return [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length;
}

/** Break text into at most two balanced lines on word boundaries. */
export function wrap(text: string): string {
  if (graphemes(text) <= CUE_RULES.maxLineChars) return text;
  const words = text.split(" ");
  let best = text;
  let bestScore = Number.MAX_SAFE_INTEGER;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    const score = Math.abs(graphemes(a) - graphemes(b)) + (graphemes(a) > CUE_RULES.maxLineChars || graphemes(b) > CUE_RULES.maxLineChars ? 1000 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = `${a}\n${b}`;
    }
  }
  return best;
}

export interface CueProblem {
  index: number;
  problem: "INVALID_RANGE" | "OVERLAP" | "OUT_OF_MEDIA" | "EMPTY_TEXT";
}

export function validateCues(cues: Cue[], mediaDurationMs: number): CueProblem[] {
  const problems: CueProblem[] = [];
  cues.forEach((c, i) => {
    if (!(Number.isInteger(c.startMs) && Number.isInteger(c.endMs)) || c.startMs < 0 || c.endMs <= c.startMs) {
      problems.push({ index: c.index, problem: "INVALID_RANGE" });
    }
    if (c.endMs > mediaDurationMs) problems.push({ index: c.index, problem: "OUT_OF_MEDIA" });
    if (!c.text.trim()) problems.push({ index: c.index, problem: "EMPTY_TEXT" });
    const next = cues[i + 1];
    if (next && next.startMs < c.endMs) problems.push({ index: c.index, problem: "OVERLAP" });
  });
  return problems;
}
