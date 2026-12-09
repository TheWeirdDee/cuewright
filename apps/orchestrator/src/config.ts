import { z } from "zod";
import { AEVUM_CHAIN_ID, AEVUM_EXPLORER_URL, AEVUM_RPC_URL, TUSD8_ADDRESS } from "@cuewright/aevum";

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

/** Orchestrator settings. Role keys are read separately through @cuewright/settlement and never logged. */
export const configSchema = z.object({
  APP_ENV: z.enum(["development", "test", "hosted"]).default("development"),
  DATABASE_URL: z.string().min(1),
  STORAGE_DIR: z.string().min(1),
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  AEVUM_RPC_URL: z.string().url().default(AEVUM_RPC_URL),
  AEVUM_CHAIN_ID: z.coerce.number().int().refine((v) => v === AEVUM_CHAIN_ID, "Aevum Testnet only (44005)").default(AEVUM_CHAIN_ID),
  AEVUM_EXPLORER_URL: z.string().url().default(AEVUM_EXPLORER_URL),
  TUSD8_ADDRESS: addr.refine((v) => v.toLowerCase() === TUSD8_ADDRESS.toLowerCase(), "official tUSD8 only").default(TUSD8_ADDRESS),
  SETTLEMENT_ADDRESS: addr,
  CONFIRMATION_DEPTH: z.coerce.number().int().min(0).default(2),
  PYTHON_BIN: z.string().default("python"),
  WORKERS_DIR: z.string().min(1),
  QUOTE_TTL_SEC: z.coerce.number().int().min(15).max(300).default(60),
  /** Time allowed for the assign transaction to confirm before the provider's working window starts. */
  ASSIGN_MARGIN_SEC: z.coerce.number().int().min(5).max(120).default(25),
  TICK_MS: z.coerce.number().int().min(500).default(2000),
  RECONCILE_MS: z.coerce.number().int().min(500).default(3000),
  DEMO_ENABLED: z.enum(["true", "false"]).transform((v) => v === "true").default(true),
  /** Public site address; ERC-8004 feedbackURIs point here. Feedback is skipped when unset. */
  APP_URL: z.string().url().optional(),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n  ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n  ")}`);
  }
  return parsed.data;
}
