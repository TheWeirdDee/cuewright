import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { PrivateStorage } from "./storage.ts";

const roots: string[] = [];
afterAll(async () => Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))));

async function store() {
  const root = await mkdtemp(join(tmpdir(), "cw-storage-"));
  roots.push(root);
  return { root, s: new PrivateStorage(root, "test-secret", 60) };
}

describe("PrivateStorage.putStream", () => {
  it("publishes concurrent identical objects completely and refuses replacement", async () => {
    const { s } = await store();
    const data = randomBytes(1024 * 1024);
    await Promise.all(Array.from({ length: 12 }, () => s.putOnce("results/r/digest.json", data)));
    expect(await s.get("results/r/digest.json")).toEqual(data);
    await expect(s.putOnce("results/r/digest.json", Buffer.from("replacement"))).rejects.toThrow("Immutable object content mismatch");
    expect(await s.get("results/r/digest.json")).toEqual(data);
  });
  it("stores every byte of a stream that is already producing data, and hashes the same bytes", async () => {
    const { root, s } = await store();
    // Many chunks that are ready immediately: the case where an early listener used to drop the first chunks.
    const chunks = Array.from({ length: 50 }, () => randomBytes(64 * 1024));
    const whole = Buffer.concat(chunks);
    const hash = createHash("sha256");
    const size = await s.putStream("media/x/original", Readable.from(chunks), 10 * 1024 * 1024, (c) => hash.update(c));
    const onDisk = await readFile(join(root, "media/x/original"));
    expect(size).toBe(whole.length);
    expect(onDisk.equals(whole)).toBe(true);
    expect(hash.digest("hex")).toBe(createHash("sha256").update(whole).digest("hex"));
  });

  it("refuses a stream over the size limit", async () => {
    const { s } = await store();
    await expect(s.putStream("media/y/original", Readable.from([randomBytes(2048)]), 1024)).rejects.toThrow("PAYLOAD_TOO_LARGE");
  });
});
