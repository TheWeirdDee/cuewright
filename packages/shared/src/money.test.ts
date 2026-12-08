import { describe, expect, it } from "vitest";
import { AmountError, formatTusd8, parseAtomic, parseTusd8, priceForDuration } from "./money.ts";

describe("tUSD8 amounts", () => {
  it("parses exact decimals into atomic units", () => {
    expect(parseTusd8("0.2")).toBe(200_000n);
    expect(parseTusd8("0.045")).toBe(45_000n);
    expect(parseTusd8("1")).toBe(1_000_000n);
    expect(parseTusd8("0.000001")).toBe(1n);
  });
  it("rejects exponents, negatives, too many decimals", () => {
    for (const bad of ["1e3", "-1", "0.0000001", ".5", "01", "1.", "abc", ""]) {
      expect(() => parseTusd8(bad)).toThrow(AmountError);
    }
  });
  it("rejects unsafe atomic inputs", () => {
    expect(() => parseAtomic(1.5)).toThrow(AmountError);
    expect(() => parseAtomic("-5")).toThrow(AmountError);
    expect(() => parseAtomic((2n ** 256n).toString())).toThrow(AmountError);
  });
  it("formats with three to six decimals", () => {
    expect(formatTusd8(45_000n)).toBe("0.045 tUSD8");
    expect(formatTusd8(100_000n)).toBe("0.100 tUSD8");
    expect(formatTusd8(1n)).toBe("0.000001 tUSD8");
    expect(formatTusd8("1234567", { unit: false })).toBe("1.234567");
  });
  it("prices by core duration with a minimum", () => {
    expect(priceForDuration(60_000n, 5_000n, 20_000)).toBe(20_000n);
    expect(priceForDuration(60_000n, 5_000n, 1_000)).toBe(5_000n);
    expect(priceForDuration(1n, 0n, 1)).toBe(1n); // ceil
  });
});
