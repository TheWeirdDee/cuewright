/**
 * tUSD8 amounts are integer atomic units (6 decimals). Never floats.
 * 1 tUSD8 = 1_000_000 atomic. Price 0.2 tUSD8 = 200_000 atomic.
 */
export const TUSD8_DECIMALS = 6;
const SCALE = 10n ** BigInt(TUSD8_DECIMALS);
const DECIMAL_RE = /^(0|[1-9]\d*)(\.\d{1,6})?$/;

export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AmountError";
  }
}

/** Parse a human decimal string ("0.045") into atomic units. Rejects exponents, negatives, >6 decimals. */
export function parseTusd8(value: string): bigint {
  const v = value.trim();
  if (!DECIMAL_RE.test(v)) throw new AmountError(`Invalid tUSD8 amount: ${JSON.stringify(value)}`);
  const [whole, frac = ""] = v.split(".");
  return BigInt(whole!) * SCALE + BigInt(frac.padEnd(TUSD8_DECIMALS, "0"));
}

/** Parse an atomic decimal string from JSON/DB. */
export function parseAtomic(value: string | bigint | number): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) throw new AmountError("Negative amount");
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new AmountError(`Unsafe atomic number: ${value}`);
    return BigInt(value);
  }
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new AmountError(`Invalid atomic amount: ${JSON.stringify(value)}`);
  const n = BigInt(value);
  if (n >= 2n ** 256n) throw new AmountError("Amount overflows uint256");
  return n;
}

/**
 * Format atomic units for display: at least three decimals, at most six, never a bare "$".
 * formatTusd8(45000n) === "0.045 tUSD8"
 */
export function formatTusd8(atomic: bigint | string, opts: { unit?: boolean } = {}): string {
  const a = typeof atomic === "string" ? parseAtomic(atomic) : atomic;
  const whole = a / SCALE;
  let frac = (a % SCALE).toString().padStart(TUSD8_DECIMALS, "0").replace(/0+$/, "");
  if (frac.length < 3) frac = frac.padEnd(3, "0");
  const s = `${whole.toString()}.${frac}`;
  return opts.unit === false ? s : `${s} tUSD8`;
}

/** Quote price: max(min, ceil(rate * coreDurationMs / 60000)). Silence/context padding are not billed twice. */
export function priceForDuration(ratePerMinuteAtomic: bigint, minAtomic: bigint, coreDurationMs: number): bigint {
  if (!Number.isInteger(coreDurationMs) || coreDurationMs <= 0) throw new AmountError("Duration must be positive ms");
  const num = ratePerMinuteAtomic * BigInt(coreDurationMs);
  const ceil = (num + 59_999n) / 60_000n;
  return ceil > minAtomic ? ceil : minAtomic;
}
