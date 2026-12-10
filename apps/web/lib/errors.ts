import { ApiError } from "./api.ts";

/** An error whose words were written for the person reading it and can be shown as they are. */
export class PlainError extends Error {
  constructor(
    readonly title: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Explained {
  /** What happened, in a few words. */
  title: string;
  /** What it means for the person and what to do next. */
  detail: string;
  /** "info" for things the person chose themselves, such as declining a signature. */
  tone: "fail" | "info";
  requestId?: string | undefined;
  link?: { href: string; label: string };
}

/** Every message and code along a wallet error's chain of causes. */
function causes(e: unknown): { text: string; codes: Set<number> } {
  let text = typeof e === "string" ? e : "";
  const codes = new Set<number>();
  let cur: unknown = e;
  for (let i = 0; cur && typeof cur === "object" && i < 8; i++) {
    const x = cur as { name?: string; message?: string; shortMessage?: string; details?: string; code?: unknown; cause?: unknown };
    text += ` ${x.name ?? ""} ${x.shortMessage ?? ""} ${x.details ?? ""} ${x.message ?? ""}`;
    if (typeof x.code === "number") codes.add(x.code);
    cur = x.cause;
  }
  return { text, codes };
}

const FAUCET = { href: "https://faucet.qday.info/en", label: "Get test tokens" };

function wait(sec: number): string {
  if (sec < 60) return `${sec} second${sec === 1 ? "" : "s"}`;
  const m = Math.ceil(sec / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

function fromApi(e: ApiError): Explained {
  const base = { tone: "fail" as const, requestId: e.requestId };
  switch (e.code) {
    case "OFFLINE":
      return { ...base, title: "You're offline", detail: "Check your internet connection, then try again." };
    case "UNREACHABLE":
      return { ...base, title: "We can't reach Cuewright", detail: "Check your connection. If it's fine, the service may be restarting; try again in a minute." };
    case "TIMEOUT":
    case "INVALID_RESPONSE":
      return { ...base, title: "That took too long", detail: "The service didn't answer, so we don't know whether it finished. Check before trying again." };
    case "UNAUTHENTICATED":
      return { ...base, title: "You're signed out", detail: "Sign in with your wallet to carry on. Your jobs are safe.", link: { href: "/app", label: "Sign in" } };
    case "RATE_LIMITED":
      return {
        ...base,
        title: "Please wait a moment",
        detail: e.retryAfterSec ? `${e.message.replace(/ Try again shortly\.$/, "")} Try again in ${wait(e.retryAfterSec)}.` : e.message,
      };
    case "VALIDATION_FAILED":
      return { ...base, title: "Something needs fixing", detail: e.message };
    case "PAYLOAD_TOO_LARGE":
      return { ...base, title: "That file is too large", detail: /too large/.test(e.message) ? "The limit is 500 MB. Try a shorter recording or audio only." : e.message };
    case "UNSUPPORTED_MEDIA":
      return { ...base, title: "We can't use that file", detail: "Choose an audio or video file, such as MP3, WAV, M4A or MP4." };
    case "NOT_FOUND":
      return { ...base, title: "We couldn't find that", detail: e.message };
    case "FORBIDDEN":
      return { ...base, title: "Not allowed", detail: /csrf|origin/i.test(e.message) ? "This page is out of date. Reload it and try again." : e.message };
    case "CHAIN_UNAVAILABLE":
      return { ...base, title: "Aevum Testnet isn't answering", detail: "This usually clears up in a minute. Try again shortly." };
    case "QUOTE_EXPIRED":
      return { ...base, title: "This approval expired", detail: e.message };
    case "BUDGET_EXCEEDED":
    case "NO_PROVIDER":
      return { ...base, title: "This can't start yet", detail: e.message };
    case "STATE_CONFLICT":
    case "STALE_ASSIGNMENT":
    case "ALREADY_SETTLED":
      return { ...base, title: "Something changed", detail: e.message };
  }
  if (e.status >= 500) {
    return { ...base, title: "Something went wrong on our side", detail: e.code === "HTTP_ERROR" ? "The service may be restarting. Try again in a minute." : e.message };
  }
  return { ...base, title: "That didn't work", detail: e.message };
}

/** Turns anything that was thrown into words a first-time visitor understands. Raw technical text is never shown. */
export function explain(e: unknown): Explained {
  if (e instanceof ApiError) return fromApi(e);
  if (e instanceof PlainError) return { title: e.title, detail: e.message, tone: "fail" };
  const { text, codes } = causes(e);
  if (codes.has(4001) || /user (rejected|denied|cancel)|rejected the request|UserRejected|ACTION_REJECTED/i.test(text)) {
    return { title: "You declined in your wallet", detail: "This wallet request was declined. Check the job status before repeating an earlier approval or transaction.", tone: "info" };
  }
  if (codes.has(-32002) || /already pending|request already/i.test(text)) {
    return { title: "Your wallet is waiting for you", detail: "It already has a request open. Open your wallet, finish or close that request, then try again.", tone: "fail" };
  }
  if (/insufficient funds|gas required exceeds/i.test(text)) {
    return { title: "Not enough tQDAY for gas", detail: "Sending this transaction needs a little tQDAY in your wallet. Nothing was sent.", tone: "fail", link: FAUCET };
  }
  if (codes.has(4902) || /switch.?chain|unrecognized chain|chain ?mismatch|unsupported chain|ChainNotConfigured|wallet_(add|switch)/i.test(text)) {
    return {
      title: "Your wallet isn't on Aevum Testnet",
      detail: "Switch to Aevum Testnet (chain 44005) in your wallet, then try again. If it can't add networks, use MetaMask or Rabby.",
      tone: "fail",
      link: { href: "/docs#wallet", label: "Wallet guide" },
    };
  }
  if (codes.has(4100) || codes.has(4900) || /connector ?not ?(found|connected)|provider ?not ?found|disconnected/i.test(text)) {
    return { title: "Your wallet isn't connected", detail: "Unlock your wallet, connect it to this site, then try again. Nothing was sent.", tone: "fail" };
  }
  if (/failed to fetch|networkerror|load failed|http request failed|timed? ?out/i.test(text)) {
    return { title: "The connection dropped", detail: "Check your internet connection, then try again.", tone: "fail" };
  }
  return { title: "Something unexpected happened", detail: "Try again. If it keeps happening, reload the page.", tone: "fail" };
}

/** For reads: trying again can help with outages, never with "not found" or "not allowed". */
export const worthRetrying = (e: unknown) =>
  !(e instanceof ApiError) || ["UNREACHABLE", "TIMEOUT", "CHAIN_UNAVAILABLE"].includes(e.code) || e.status >= 500;

/** The request may have been carried out even though the answer never came back. */
export const outcomeUnknown = (e: unknown) => e instanceof ApiError && (["UNREACHABLE", "TIMEOUT", "INVALID_RESPONSE"].includes(e.code) || e.status >= 500);
