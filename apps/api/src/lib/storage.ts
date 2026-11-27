// File storage (PLAN 7.4). One implementation: local disk under DATA_DIR. Keys are relative
// paths with "/" separators, e.g. "field_visit_photos/abc.webp" or "task_files/Project/Task/x.pdf".
// Files are never served from a public folder; every download goes through a permission check.
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { env } from "../env";

const root = resolve(env.DATA_DIR);

function pathFor(key: string) {
  const full = normalize(join(root, ...key.split("/")));
  if (!full.startsWith(root + sep) && full !== root) throw new Error("Invalid storage key");
  return full;
}

export const storage = {
  root,
  pathFor,
  async put(key: string, bytes: Uint8Array | ArrayBuffer) {
    const full = pathFor(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
  },
  /** A Bun file handle (streams efficiently into a Response). */
  file(key: string) {
    return Bun.file(pathFor(key));
  },
  exists(key: string) {
    return existsSync(pathFor(key));
  },
  async stat(key: string) {
    try {
      return await stat(pathFor(key));
    } catch {
      return null;
    }
  },
  async delete(key: string) {
    try {
      await unlink(pathFor(key));
    } catch {
      // already gone
    }
  },
  async move(from: string, to: string) {
    const dest = pathFor(to);
    await mkdir(dirname(dest), { recursive: true });
    await rename(pathFor(from), dest);
  },
  /** Remove empty folders from `key` upwards, stopping at `stopAt` (exclusive). */
  async pruneEmpty(key: string, stopAt: string) {
    const stop = pathFor(stopAt);
    let dir = dirname(pathFor(key));
    while (dir.startsWith(stop + sep)) {
      try {
        if ((await readdir(dir)).length) return;
        await rmdir(dir);
      } catch {
        return;
      }
      dir = dirname(dir);
    }
  },
};
