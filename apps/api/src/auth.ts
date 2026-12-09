import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getAddress } from "viem";
import { createSiweMessage, parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { AppError, canonicalAddress } from "@cuewright/shared";
import type { Ctx, Principal } from "./context.ts";
import { hmacHex, randomToken } from "./crypto.ts";

const SESSION_COOKIE = "cw_session";
const SESSION_MAX_MS = 24 * 3600_000;
const SESSION_IDLE_MS = 12 * 3600_000;

export const hashToken = (ctx: Ctx, token: string) => hmacHex(ctx.cfg.API_KEY_PEPPER, token);

/** Ensure a user has a personal workspace and return its id. */
export async function ensureWorkspace(ctx: Ctx, userId: string, name: string): Promise<string> {
  const rows = await ctx.sql<{ workspace_id: string }[]>`select workspace_id from memberships where user_id = ${userId} and role = 'OWNER' order by created_at limit 1`;
  if (rows[0]) return rows[0].workspace_id;
  return ctx.sql.begin(async (tx) => {
    const [ws] = await tx<{ id: string }[]>`insert into workspaces (name) values (${name}) returning id`;
    await tx`insert into memberships (workspace_id, user_id, role) values (${ws!.id}, ${userId}, 'OWNER')`;
    return ws!.id;
  });
}

export async function createSession(ctx: Ctx, reply: FastifyReply, userId: string): Promise<{ csrf: string }> {
  const token = randomToken();
  const csrf = randomToken(18);
  const now = Date.now();
  await ctx.sql`insert into sessions (token_hash, user_id, csrf_token, expires_at, idle_expires_at)
    values (${hashToken(ctx, token)}, ${userId}, ${csrf}, ${new Date(now + SESSION_MAX_MS)}, ${new Date(now + SESSION_IDLE_MS)})`;
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: ctx.cfg.APP_ENV === "hosted",
    path: "/",
    maxAge: SESSION_MAX_MS / 1000,
  });
  return { csrf };
}

export function registerAuth(app: FastifyInstance, ctx: Ctx) {
  // Resolve the caller on every request: session cookie, or Bearer API key.
  app.addHook("onRequest", async (req) => {
    const bearer = req.headers.authorization?.match(/^Bearer\s+(cw_[A-Za-z0-9_-]+)$/)?.[1];
    if (bearer) {
      req.principal = await principalFromKey(ctx, bearer);
      return;
    }
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) req.principal = await principalFromSession(ctx, token);
  });

  // Cookie-authenticated mutations need a matching CSRF token and an allowed Origin.
  app.addHook("preHandler", async (req) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
    if (req.principal?.kind !== "user") return;
    const origin = req.headers.origin;
    if (origin && !ctx.cfg.ALLOWED_ORIGINS.includes(origin)) throw new AppError("FORBIDDEN", "Origin not allowed.");
    if (req.headers["x-csrf-token"] !== req.principal.csrf) throw new AppError("FORBIDDEN", "Missing or invalid CSRF token.");
  });

  app.post("/v1/auth/challenge", { config: { rateLimit: "auth" } }, async (req) => {
    const body = req.body as { address?: string; chainId?: number };
    if (!body?.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) throw new AppError("BAD_REQUEST", "A wallet address is required.");
    if (body.chainId !== ctx.cfg.AEVUM_CHAIN_ID) throw new AppError("VALIDATION_FAILED", "Switch to Aevum Testnet to continue.");
    const url = new URL(ctx.cfg.APP_URL);
    const nonce = randomToken(12).replace(/[^A-Za-z0-9]/g, "").slice(0, 16).padEnd(8, "0");
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    const message = createSiweMessage({
      address: getAddress(body.address),
      chainId: ctx.cfg.AEVUM_CHAIN_ID,
      domain: url.host,
      uri: url.origin,
      nonce,
      version: "1",
      statement: "Sign in to Cuewright. This signature does not move funds.",
      issuedAt: new Date(),
      expirationTime: expiresAt,
    });
    await ctx.sql`insert into auth_challenges (nonce, address, chain_id, domain, uri, message, expires_at)
      values (${nonce}, ${canonicalAddress(body.address)}, ${ctx.cfg.AEVUM_CHAIN_ID}, ${url.host}, ${url.origin}, ${message}, ${expiresAt})`;
    return { data: { message, nonce, expiresAt: expiresAt.toISOString() } };
  });

  app.post("/v1/auth/verify", async (req, reply) => {
    const { message, signature } = (req.body ?? {}) as { message?: string; signature?: `0x${string}` };
    if (!message || !signature) throw new AppError("BAD_REQUEST", "Message and signature are required.");
    const parsed = parseSiweMessage(message);
    if (!parsed.nonce || !parsed.address) throw new AppError("BAD_REQUEST", "Malformed sign-in message.");
    // Single-use: claim the challenge atomically before verifying.
    const [ch] = await ctx.sql<{ message: string; address: string; domain: string }[]>`
      update auth_challenges set used_at = now()
      where nonce = ${parsed.nonce} and used_at is null and expires_at > now()
      returning message, address, domain`;
    if (!ch || ch.message !== message) throw new AppError("UNAUTHENTICATED", "This sign-in request expired. Try again.");
    const valid =
      validateSiweMessage({ message: parsed, domain: ch.domain, nonce: parsed.nonce }) &&
      parsed.chainId === ctx.cfg.AEVUM_CHAIN_ID &&
      (await ctx.chain.verifySiweMessage({ message, signature }).catch(() => false));
    if (!valid) throw new AppError("UNAUTHENTICATED", "Nothing was signed and nothing was spent.");
    const wallet = canonicalAddress(parsed.address);
    const [user] = await ctx.sql<{ id: string }[]>`
      insert into users (wallet_address, chain_id) values (${wallet}, ${ctx.cfg.AEVUM_CHAIN_ID})
      on conflict (chain_id, wallet_address) do update set status = 'active' returning id`;
    await ensureWorkspace(ctx, user!.id, "Personal");
    const { csrf } = await createSession(ctx, reply, user!.id);
    return { data: { wallet: getAddress(wallet), csrfToken: csrf } };
  });

  app.post("/v1/auth/logout", async (req, reply) => {
    if (req.principal?.sessionId) await ctx.sql`update sessions set revoked_at = now() where id = ${req.principal.sessionId}`;
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { data: { ok: true } };
  });

  app.get("/v1/me", async (req) => {
    const p = requireUser(req);
    const provider = await ctx.sql<{ id: string; slug: string }[]>`select id, slug from providers where owner_wallet = ${p.wallet!}`;
    return {
      data: {
        wallet: getAddress(p.wallet!),
        workspaceId: p.workspaceId,
        csrfToken: p.csrf,
        isDemo: Boolean(p.isDemo),
        provider: provider[0] ?? null,
      },
    };
  });
}

async function principalFromSession(ctx: Ctx, token: string): Promise<Principal | undefined> {
  const rows = await ctx.sql<{ id: string; user_id: string; csrf_token: string; wallet_address: string; kind: string; workspace_id: string | null }[]>`
    select s.id, s.user_id, s.csrf_token, u.wallet_address, u.kind,
      (select workspace_id from memberships m where m.user_id = u.id and m.role = 'OWNER' order by created_at limit 1) as workspace_id
    from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${hashToken(ctx, token)} and s.revoked_at is null and s.expires_at > now() and s.idle_expires_at > now()`;
  const s = rows[0];
  if (!s) return undefined;
  await ctx.sql`update sessions set idle_expires_at = least(expires_at, now() + interval '12 hours') where id = ${s.id}`;
  return {
    kind: "user",
    userId: s.user_id,
    wallet: s.wallet_address,
    ...(s.workspace_id ? { workspaceId: s.workspace_id } : {}),
    scopes: ["jobs:read", "jobs:write", "owner"],
    sessionId: s.id,
    csrf: s.csrf_token,
    isDemo: s.kind === "demo",
  };
}

async function principalFromKey(ctx: Ctx, token: string): Promise<Principal | undefined> {
  const rows = await ctx.sql<{ id: string; workspace_id: string | null; provider_id: string | null; service: string | null; scopes: string[] }[]>`
    update api_keys set last_used_at = now()
    where token_hash = ${hashToken(ctx, token)} and revoked_at is null and (expires_at is null or expires_at > now())
    returning id, workspace_id, provider_id, service, scopes`;
  const k = rows[0];
  if (!k) return undefined;
  if (k.provider_id) return { kind: "provider", providerId: k.provider_id, scopes: k.scopes };
  if (k.service) return { kind: "service", service: k.service as "verifier" | "ops", scopes: k.scopes };
  return { kind: "apikey", workspaceId: k.workspace_id!, scopes: k.scopes };
}

export function requireUser(req: FastifyRequest): Principal & { userId: string; workspaceId: string } {
  const p = req.principal;
  if (!p || p.kind !== "user" || !p.userId || !p.workspaceId) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  return p as Principal & { userId: string; workspaceId: string };
}

/** Buyer access by session or by a workspace API key holding the scope. */
export function requireWorkspace(req: FastifyRequest, scope: "jobs:read" | "jobs:write"): Principal & { workspaceId: string } {
  const p = req.principal;
  if (!p || (p.kind !== "user" && p.kind !== "apikey") || !p.workspaceId) throw new AppError("UNAUTHENTICATED", "Sign in or use an API key.");
  if (!p.scopes.includes(scope)) throw new AppError("FORBIDDEN", `This key lacks the ${scope} scope.`);
  return p as Principal & { workspaceId: string };
}

/**
 * Who may draft a job: a signed-in owner, or an agent key with the jobs:draft scope acting for its workspace owner.
 * A draft moves no money: funding needs the owner's own wallet signatures on the approve page.
 */
export async function requireDrafter(ctx: Ctx, req: FastifyRequest): Promise<{ userId: string; workspaceId: string; wallet: string }> {
  const p = req.principal;
  if (p?.kind === "user" && p.userId && p.workspaceId && p.wallet) return { userId: p.userId, workspaceId: p.workspaceId, wallet: p.wallet };
  if (p?.kind === "apikey" && p.workspaceId) {
    if (!p.scopes.includes("jobs:draft")) throw new AppError("FORBIDDEN", "This key lacks the jobs:draft scope.");
    const [o] = await ctx.sql<{ user_id: string; wallet_address: string }[]>`
      select m.user_id, u.wallet_address from memberships m join users u on u.id = m.user_id
      where m.workspace_id = ${p.workspaceId} and m.role = 'OWNER' and u.status = 'active' order by m.created_at limit 1`;
    if (!o) throw new AppError("FORBIDDEN", "This workspace has no active owner.");
    return { userId: o.user_id, workspaceId: p.workspaceId, wallet: o.wallet_address };
  }
  throw new AppError("UNAUTHENTICATED", "Sign in or use an agent key with the jobs:draft scope.");
}

export function requireProvider(req: FastifyRequest, scope: "provider:quote" | "provider:work"): Principal & { providerId: string } {
  const p = req.principal;
  if (!p || p.kind !== "provider" || !p.providerId) throw new AppError("UNAUTHENTICATED", "A provider API key is required.");
  if (!p.scopes.includes(scope)) throw new AppError("FORBIDDEN", `This key lacks the ${scope} scope.`);
  return p as Principal & { providerId: string };
}

export function requireService(req: FastifyRequest, service: "verifier" | "ops"): Principal {
  const p = req.principal;
  if (!p || p.kind !== "service" || p.service !== service) throw new AppError("FORBIDDEN", "Not permitted.");
  return p;
}

export async function issueApiKey(
  ctx: Ctx,
  owner: { workspaceId?: string; providerId?: string; service?: "verifier" | "ops" },
  name: string,
  scopes: string[],
): Promise<{ id: string; token: string; prefix: string }> {
  const token = `cw_${randomToken(32)}`;
  const prefix = token.slice(0, 10);
  const [row] = await ctx.sql<{ id: string }[]>`
    insert into api_keys (workspace_id, provider_id, service, name, prefix, token_hash, scopes)
    values (${owner.workspaceId ?? null}, ${owner.providerId ?? null}, ${owner.service ?? null}, ${name}, ${prefix}, ${hashToken(ctx, token)}, ${scopes})
    returning id`;
  return { id: row!.id, token, prefix };
}
