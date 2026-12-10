import "server-only";

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

export type Read<T> = { ok: true; data: T } | { ok: false; missing: boolean };

/** Server-side read of a public resource. `missing` tells "doesn't exist" apart from "couldn't be loaded". */
export async function serverRead<T>(path: string, revalidate = 15): Promise<Read<T>> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, missing: res.status === 404 };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, missing: false };
  }
}

/** For optional extras: null when unavailable, and the page simply leaves them out. */
export async function serverGet<T>(path: string, revalidate = 15): Promise<T | null> {
  const r = await serverRead<T>(path, revalidate);
  return r.ok ? r.data : null;
}

export async function serverText(path: string, revalidate = 60): Promise<string | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate }, signal: AbortSignal.timeout(15_000) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}
