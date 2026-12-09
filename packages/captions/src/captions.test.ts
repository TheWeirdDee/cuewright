import { describe, expect, it } from "vitest";
import { absoluteWords, buildCues, csvField, parseSrt, parseVtt, toSrt, toVtt, validateCues, type SegmentResultInput } from "./index.ts";

const seg = (index: number, coreStartMs: number, coreEndMs: number, contextStartMs: number, words: [number, number, string][], isLast = false): SegmentResultInput => ({
  index,
  coreStartMs,
  coreEndMs,
  contextStartMs,
  isLast,
  words: words.map(([startMs, endMs, text]) => ({ startMs, endMs, text })),
});

describe("assembly", () => {
  it("keeps each boundary word exactly once by midpoint", () => {
    // Segment 0 core [0,10000); segment 1 core [10000,20000) with clip starting at 9250 (750 ms context).
    const a = seg(0, 0, 10_000, 0, [[9_000, 9_600, "hello."], [9_900, 10_300, "world"]]);
    const b = seg(1, 10_000, 20_000, 9_250, [[650, 1_050, "world"], [1_200, 1_600, "again."]], true);
    const words = absoluteWords([b, a]);
    expect(words.map((w) => w.text)).toEqual(["hello.", "world", "again."]);
    expect(words[1]!.segment).toBe(1);
    expect(words.every((w) => w.endMs > w.startMs)).toBe(true);
  });

  it("builds ordered, non-overlapping cues that roundtrip through SRT and VTT", () => {
    const words = absoluteWords([seg(0, 0, 8_000, 0, [[0, 400, "Fish"], [450, 900, "&"], [950, 1_400, "<chips>."], [3_000, 3_400, "Next"], [3_450, 3_900, "line."]], true)]);
    const cues = buildCues(words);
    expect(validateCues(cues, 8_000)).toEqual([]);
    const srt = toSrt(cues);
    expect(srt).toContain("00:00:00,000 --> ");
    expect(parseSrt(srt).map((c) => [c.startMs, c.endMs, c.text])).toEqual(cues.map((c) => [c.startMs, c.endMs, c.text]));
    const vtt = toVtt(cues);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("&amp; &lt;chips&gt;.");
    expect(parseVtt(vtt).map((c) => c.text)).toEqual(cues.map((c) => c.text));
  });

  it("flags invalid timing and overlap", () => {
    const problems = validateCues(
      [
        { index: 1, startMs: 0, endMs: 2_000, text: "a", segments: [] },
        { index: 2, startMs: 1_500, endMs: 1_400, text: "b", segments: [] },
      ],
      1_800,
    );
    expect(problems.map((p) => p.problem).sort()).toEqual(["INVALID_RANGE", "OUT_OF_MEDIA", "OVERLAP"]);
  });
});

describe("csv", () => {
  it("neutralises formula injection and quotes", () => {
    expect(csvField("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField(12n)).toBe("12");
  });
});

describe("length breaks", () => {
  it("splits a long sentence at its last clause boundary instead of orphaning the final word", () => {
    const text = "Mr. Quilter is the apostle of the middle classes, and we are glad to welcome his gospel.".split(" ");
    const words = text.map((t, i) => ({ startMs: i * 300, endMs: i * 300 + 250, text: t, segment: 0 }));
    const cues = buildCues(words);
    expect(cues.map((c) => c.text.replace(/\n/g, " "))).toEqual(["Mr. Quilter is the apostle of the middle classes,", "and we are glad to welcome his gospel."]);
  });
});
