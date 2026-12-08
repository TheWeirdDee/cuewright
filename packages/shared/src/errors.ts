/** Stable API error codes. Contract reverts map onto the same codes (see packages/aevum/src/errors.ts). */
export const ERROR_CODES = {
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  STALE_ASSIGNMENT: 409,
  STATE_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  ALREADY_SETTLED: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA: 415,
  VALIDATION_FAILED: 422,
  BUDGET_EXCEEDED: 422,
  QUOTE_EXPIRED: 422,
  DEADLINE_INVALID: 422,
  NO_PROVIDER: 422,
  PAYMENT_REQUIRED: 402,
  RATE_LIMITED: 429,
  CHAIN_UNAVAILABLE: 503,
  PROVIDER_UNAVAILABLE: 503,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

const RETRYABLE: ReadonlySet<ErrorCode> = new Set(["RATE_LIMITED", "CHAIN_UNAVAILABLE", "PROVIDER_UNAVAILABLE", "IDEMPOTENCY_IN_PROGRESS"]);

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_CODES[code];
    this.retryable = RETRYABLE.has(code);
    this.details = details;
  }

  toJSON(requestId: string) {
    return {
      error: { code: this.code, message: this.message, retryable: this.retryable, ...(this.details ? { details: this.details } : {}) },
      requestId,
    };
  }
}
