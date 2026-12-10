import { z } from "zod";
import { AEVUM_CHAIN_ID, AEVUM_EXPLORER_URL, AEVUM_RPC_URL, TUSD8_ADDRESS } from "@cuewright/aevum";

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

/** Validated at startup; the process refuses to start on a missing or inconsistent value. No fallbacks. */
export const configSchema = z.object({
  APP_ENV: z.enum(["development", "test", "hosted"]).default("development"),
  APP_URL: z.string().url(),
  API_PORT: z.coerce.number().int().default(8787),
  ALLOWED_ORIGINS: z.string().transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
  DATABASE_URL: z.string().min(1),
  STORAGE_DIR: z.string().min(1),
  SIGNED_URL_TTL_SEC: z.coerce.number().int().min(60).max(300).default(180),
  SESSION_SECRET: z.string().min(32),
  API_KEY_PEPPER: z.string().min(32),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/, "64 hex chars"),
  AEVUM_RPC_URL: z.string().url().default(AEVUM_RPC_URL),
  AEVUM_CHAIN_ID: z.coerce.number().int().refine((v) => v === AEVUM_CHAIN_ID, "Aevum Testnet only (44005)").default(AEVUM_CHAIN_ID),
  AEVUM_EXPLORER_URL: z.string().url().default(AEVUM_EXPLORER_URL),
  TUSD8_ADDRESS: addr.refine((v) => v.toLowerCase() === TUSD8_ADDRESS.toLowerCase(), "official tUSD8 only").default(TUSD8_ADDRESS),
  SETTLEMENT_ADDRESS: addr,
  PROVIDER_REGISTRY_ADDRESS: addr,
  DEPLOY_BLOCK: z.coerce.bigint(),
  DEPLOY_COMMIT: z.string().min(7),
  AGENT_ADDRESS: addr,
  VERIFIER_ADDRESS: addr,
  /** Which proxies may set the client address: "true" (all), "false", or the number of proxy hops. Hosted default: true. */
  TRUST_PROXY: z.string().regex(/^(true|false|\d+)$/).transform((v) => (v === "true" ? true : v === "false" ? false : Number(v))).optional(),
  /**
   * Shared with the website only. It calls the API under /_site/<secret>/v1, which proves the visitor address it reports
   * is genuine. Every other caller is limited by the address that really connected, whatever headers it sends.
   */
  SITE_PROXY_SECRET: z.preprocess((v) => v || undefined, z.string().regex(/^[0-9a-f]{32,}$/).optional()),
  SAMPLES_DIR: z.string().min(1),
  DEMO_ENABLED: z.enum(["true", "false"]).transform((v) => v === "true").default(true),
  DEMO_MAX_CAP_ATOMIC: z.coerce.bigint().default(150_000n),
  DEMO_SESSION_TTL_SEC: z.coerce.number().int().default(1800),
  DEMO_MAX_CONCURRENT: z.coerce.number().int().default(3),
  // Ceiling on demo runs started in any 24 hours, across all visitors, so the test-token pool can't be emptied.
  DEMO_DAILY_LIMIT: z.coerce.number().int().min(0).default(24),
  DEMO_ASSIGNMENT_TTL_SEC: z.coerce.number().int().min(20).max(300).default(45),
  MAX_UPLOAD_BYTES: z.coerce.number().int().default(524_288_000),
  CONFIRMATION_DEPTH: z.coerce.number().int().min(0).default(2),
  DEMO_POOL_ADDRESS: addr.optional(),
  /** ERC-8004 agentId of Cuewright's own procurement agent (scripts/ops/erc8004-register.ts). */
  CUEWRIGHT_AGENT_ERC8004_ID: z.coerce.number().int().min(0).optional(),
  RELAYER_ADDRESS: addr.optional(),
  X402_ENABLED: z.enum(["true", "false"]).transform((v) => v === "true").default(false),
  PREVIEW_PROVIDER_ADDRESS: addr.optional(),
  PREVIEW_PRICE_ATOMIC: z.coerce.bigint().default(10_000n),
  /** Ceiling on preview orders created in any 24 hours (each runs a real transcription). */
  PREVIEW_DAILY_LIMIT: z.coerce.number().int().min(0).default(60),
  /** Key of the self-hosted x402 facilitator (facilitator role). Its own gas pays for settlement. */
  X402_FACILITATOR_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /** Facilitator the preview resource settles through; defaults to this process's own facilitator routes. */
  X402_FACILITATOR_URL: z.string().url().optional(),
  PYTHON_BIN: z.string().default("python"),
  WORKERS_DIR: z.string().default("../../workers"),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ");
    throw new Error(`Invalid configuration:\n  ${issues}`);
  }
  return parsed.data;
}
