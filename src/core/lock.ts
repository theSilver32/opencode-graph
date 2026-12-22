import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const LOCK_STALE_MS = 15_000;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_RETRY_MS = 20;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serialize read-modify-write operations on `targetPath` with a sibling
 * `.lock` file (exclusive create). Stale locks (older than 15s) are reclaimed;
 * waiting gives up after 5s so a stuck process cannot hang the server forever.
 */
export async function withFileLock<T>(targetPath: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${targetPath}.lock`;
  const token = randomUUID();
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;

  while (true) {
    try {
      handle = await fs.open(lockPath, "wx");
      await handle.writeFile(JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() }));
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw e;
      try {
        const st = await fs.stat(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        // lock vanished between open and stat: retry immediately
        continue;
      }
      if (Date.now() - start > LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for lock: ${lockPath}`);
      }
      await sleep(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
    }
  }

  try {
    return await fn();
  } finally {
    await handle?.close().catch(() => {});
    // Only remove the lock if it is still ours: a stale-reclaim by another
    // process may have replaced it with its own lock in the meantime.
    try {
      const current = JSON.parse(await fs.readFile(lockPath, "utf8")) as { token?: string };
      if (current.token === token) await fs.unlink(lockPath).catch(() => {});
    } catch {
      // lock already gone or unreadable: nothing to release
    }
  }
}
