import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { FastifyRequest } from "fastify";

/** Requests that arrived through the website. Set only after the secret matched. */
const viaSite = new WeakSet<IncomingMessage>();

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Turns /_site/<secret>/v1/... into /v1/..., remembering that the website sent it. A wrong secret simply finds no route. */
export function rewriteSiteUrl(req: IncomingMessage, secret: string | undefined): string {
  const url = req.url ?? "/";
  const m = secret ? /^\/_site\/([0-9a-f]+)(\/v1\/.*)$/.exec(url) : null;
  if (!m) return url;
  if (!same(m[1]!, secret!)) return "/_site";
  viaSite.add(req);
  return m[2]!;
}

/** Who to count a request against. The website's host overwrites these headers, so a visitor can't forge them there. */
export function callerAddress(req: FastifyRequest): string {
  if (viaSite.has(req.raw)) {
    const h = req.headers["x-vercel-forwarded-for"] ?? req.headers["x-forwarded-for"];
    const first = (Array.isArray(h) ? h[0] : h)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.ip;
}
