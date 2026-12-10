import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { createPublicClient, getAddress, http, type PublicClient } from "viem";
import { ZodError } from "zod";
import { aevumChain } from "@cuewright/aevum";
import { connect } from "@cuewright/db";
import { AppError } from "@cuewright/shared";
import { callerAddress, rewriteSiteUrl } from "./client-ip.ts";
import { loadConfig, type Config } from "./config.ts";
import type { Ctx } from "./context.ts";
import { PrivateStorage } from "./storage.ts";
import { registerAuth } from "./auth.ts";
import { registerBuyerRoutes } from "./routes/buyer.ts";
import { registerProviderRoutes } from "./routes/provider.ts";
import { registerVerifierRoutes } from "./routes/verifier.ts";
import { registerPublicRoutes } from "./routes/public.ts";
import { registerIdentityRoutes } from "./routes/identity.ts";
import { registerDemoRoutes } from "./routes/demo.ts";
import { registerPreviewRoutes } from "./routes/preview.ts";
import { registerKeyRoutes } from "./routes/keys.ts";
import { Facilitator } from "./x402/facilitator.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    rateLimit?: keyof typeof LIMITS;
  }
}

/** Fixed-window limits per client IP. Single-instance deployment; counters live in memory. */
const LIMITS = {
  default: { max: 600, windowMs: 60_000 },
  auth: { max: 20, windowMs: 60_000 },
  demo: { max: 5, windowMs: 600_000 },
  upload: { max: 10, windowMs: 600_000 },
} as const;

const FIELD_NAMES: Record<string, string> = {
  capAtomic: "budget", providerIds: "workers", deadlineMinutes: "time limit", mediaId: "recording", name: "name", scopes: "permissions",
  expiresInDays: "expiry", sampleId: "recording", startMs: "start time", durationMs: "length", txHash: "transaction", signature: "signature",
};

/** Which details to fix, in words a visitor knows; the exact reasons stay in `details.fields` for developers. */
function plainFields(err: ZodError): string {
  const names = [...new Set(err.issues.map((i) => FIELD_NAMES[String(i.path[0] ?? "")]).filter((n) => n !== undefined))];
  return names.length ? `Check the ${names.join(" and the ")}, then try again.` : "Some details aren't valid. Check them and try again.";
}

export async function buildApp(cfg: Config, deps?: Partial<Ctx>): Promise<{ app: FastifyInstance; ctx: Ctx }> {
  const ctx: Ctx = {
    cfg,
    sql: deps?.sql ?? connect(cfg.DATABASE_URL, { app: "cuewright-api" }),
    storage: deps?.storage ?? new PrivateStorage(cfg.STORAGE_DIR, cfg.SESSION_SECRET, cfg.SIGNED_URL_TTL_SEC),
    chain: deps?.chain ?? (createPublicClient({ chain: aevumChain(cfg.AEVUM_RPC_URL), transport: http(cfg.AEVUM_RPC_URL, { timeout: 15_000, retryCount: 2 }) }) as PublicClient),
  };

  const app = Fastify({
    logger: {
      level: cfg.APP_ENV === "test" ? "warn" : "info",
      // Never log credentials, cookies, signatures or raw bodies.
      redact: ["req.headers.authorization", "req.headers.cookie", "req.headers[\"x-csrf-token\"]", "res.headers[\"set-cookie\"]"],
    },
    // Behind the website's secret path only the nearest proxy is believed, so a caller can't choose its own address.
    trustProxy: (cfg.SITE_PROXY_SECRET ? 1 : (cfg.TRUST_PROXY ?? cfg.APP_ENV === "hosted")) as boolean,
    rewriteUrl: (req) => rewriteSiteUrl(req, cfg.SITE_PROXY_SECRET),
    bodyLimit: 1_048_576,
    disableRequestLogging: true,
    genReqId: () => `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
  });

  // Database bigints (nonces, block numbers) serialise as decimal strings.
  app.setReplySerializer((payload) => JSON.stringify(payload, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

  await app.register(cookie);
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || cfg.ALLOWED_ORIGINS.includes(origin)),
    credentials: true,
    allowedHeaders: ["content-type", "authorization", "x-csrf-token", "idempotency-key", "x-file-name", "x-rights-ack", "payment-signature", "x-payment"],
    exposedHeaders: ["payment-required", "payment-response", "x-request-id"],
  });

  // Uploads stream the raw bytes straight to private storage.
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
  app.addContentTypeParser(/^(audio|video)\/[a-z0-9.+-]+$/i, (_req, payload, done) => done(null, payload));

  const windows = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of windows) if (v.resetAt < now) windows.delete(k);
  }, 60_000).unref();
  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-request-id", req.id);
    const name = req.routeOptions.config?.rateLimit ?? "default";
    const limit = LIMITS[name];
    const key = `${name}:${callerAddress(req)}`;
    const now = Date.now();
    const w = windows.get(key);
    if (!w || w.resetAt < now) {
      windows.set(key, { count: 1, resetAt: now + limit.windowMs });
      return;
    }
    w.count += 1;
    if (w.count > limit.max) {
      reply.header("retry-after", Math.ceil((w.resetAt - now) / 1000));
      throw new AppError("RATE_LIMITED", "Too many requests. Try again shortly.");
    }
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send(err.toJSON(req.id));
    if (err instanceof ZodError) {
      const fields = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      return reply.code(422).send({ error: { code: "VALIDATION_FAILED", message: plainFields(err), retryable: false, details: { fields } }, requestId: req.id });
    }
    // A malformed id in the URL can't match anything.
    if ((err as { code?: string }).code === "22P02") return reply.code(404).send(new AppError("NOT_FOUND", "Not found.").toJSON(req.id));
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode === 413 || e.code === "FST_ERR_CTP_BODY_TOO_LARGE" || e.message === "PAYLOAD_TOO_LARGE") {
      return reply.code(413).send(new AppError("PAYLOAD_TOO_LARGE", "This file is too large.").toJSON(req.id));
    }
    if (e.statusCode === 415 || e.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.code(415).send(new AppError("UNSUPPORTED_MEDIA", "Unsupported content type.").toJSON(req.id));
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: { code: "BAD_REQUEST", message: "We couldn't read that request. Reload the page and try again.", retryable: false }, requestId: req.id });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send(new AppError("INTERNAL", "Something went wrong on our side, so we can't confirm whether this finished. Check the job or your wallet before trying again.").toJSON(req.id));
  });

  app.setNotFoundHandler((req, reply) => reply.code(404).send(new AppError("NOT_FOUND", "Not found.").toJSON(req.id)));

  registerAuth(app, ctx);
  registerPublicRoutes(app, ctx);
  registerIdentityRoutes(app, ctx);
  registerBuyerRoutes(app, ctx);
  registerProviderRoutes(app, ctx);
  registerVerifierRoutes(app, ctx);
  registerDemoRoutes(app, ctx);
  registerKeyRoutes(app, ctx);
  const facilitator = cfg.X402_FACILITATOR_PRIVATE_KEY && cfg.PREVIEW_PROVIDER_ADDRESS
    ? new Facilitator(ctx.chain, cfg.AEVUM_RPC_URL, cfg.X402_FACILITATOR_PRIVATE_KEY as `0x${string}`, [getAddress(cfg.PREVIEW_PROVIDER_ADDRESS)])
    : null;
  registerPreviewRoutes(app, ctx, facilitator);
  return { app, ctx };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!);
if (isMain) {
  const cfg = loadConfig();
  const { app, ctx } = await buildApp(cfg);
  const close = async () => {
    await app.close();
    await ctx.sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  await app.listen({ port: cfg.API_PORT, host: cfg.APP_ENV === "hosted" ? "::" : "127.0.0.1" });
}
