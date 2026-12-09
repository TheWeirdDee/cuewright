import "server-only";

const API = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

/** Server-side read of a public API resource. Returns null when unavailable so pages can render an honest empty state. */
export async function serverGet<T>(path: string, revalidate = 15): Promise<T | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function serverText(path: string, revalidate = 60): Promise<string | null> {
  try {
    const res = await fetch(`${API}${path}`, { next: { revalidate } });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}
