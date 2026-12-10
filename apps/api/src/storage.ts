import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";

/**
 * Private object storage on a non-public volume. Objects are reachable only through short-lived,
 * HMAC-signed URLs bound to a key, an expiry and an actor scope (for example one provider's assignment).
 */
export class PrivateStorage {
  constructor(
    private readonly root: string,
    private readonly secret: string,
    private readonly ttlSec: number,
  ) {}

  path(key: string): string {
    if (!/^[a-z0-9][a-z0-9/_.-]*$/i.test(key) || key.includes("..")) throw new Error("Invalid object key");
    const p = normalize(join(this.root, key));
    if (!p.startsWith(normalize(this.root) + sep)) throw new Error("Invalid object key");
    return p;
  }

  async put(key: string, data: Buffer | string): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  /** Write an object whose name is derived from its content. It appears complete or not at all and is never overwritten. */
  async putOnce(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, data, { flag: "wx" });
      // Hard-link publication is atomic and refuses to replace an existing object.
      try {
        await link(tmp, p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        if (!(await readFile(p)).equals(data)) throw new Error("Immutable object content mismatch");
      }
    } finally {
      await rm(tmp, { force: true });
    }
  }

  /**
   * Write a stream to an object. Counting, the size limit and the optional per-chunk callback (used for hashing)
   * all run inside the same pipeline as the file write, so every chunk reaches both. A listener attached to the
   * source before the write starts would switch it to flowing mode and drop the chunks emitted in between.
   */
  async putStream(key: string, body: Readable, maxBytes: number, onChunk?: (chunk: Buffer) => void): Promise<number> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new Error("PAYLOAD_TOO_LARGE"));
        onChunk?.(chunk);
        cb(null, chunk);
      },
    });
    await pipeline(body, meter, createWriteStream(p));
    return size;
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  stream(key: string): Readable {
    return createReadStream(this.path(key));
  }

  async exists(key: string): Promise<boolean> {
    return stat(this.path(key)).then(() => true, () => false);
  }

  async size(key: string): Promise<number> {
    return (await stat(this.path(key))).size;
  }

  async remove(prefix: string): Promise<void> {
    await rm(this.path(prefix), { recursive: true, force: true });
  }

  sign(key: string, scope: string, ttlSec = this.ttlSec): { url: string; expiresAt: string } {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    const sig = this.mac(key, scope, exp);
    return { url: `/v1/files/${key}?exp=${exp}&scope=${encodeURIComponent(scope)}&sig=${sig}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verify(key: string, scope: string, exp: number, sig: string): boolean {
    if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const expected = Buffer.from(this.mac(key, scope, exp), "hex");
    const got = Buffer.from(sig, "hex");
    return expected.length === got.length && timingSafeEqual(expected, got);
  }

  private mac(key: string, scope: string, exp: number): string {
    return createHmac("sha256", this.secret).update(`${key}\n${scope}\n${exp}`).digest("hex");
  }
}
