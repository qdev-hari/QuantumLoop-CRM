import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The built web app: beside the executable on the server, in apps/web/dist here. */
export function publicDir() {
  const candidates = [
    process.env.PUBLIC_DIR,
    join(dirname(process.execPath), "public"),
    resolve(import.meta.dir, "../../../web/dist"),
  ].filter(Boolean) as string[];
  return candidates.find((d) => existsSync(join(d, "index.html"))) ?? null;
}

/** A picture that comes with the app. Found before the web app has been built, too. */
export function publicFile(name: string) {
  const dir = publicDir();
  const path = [dir && join(dir, name), resolve(import.meta.dir, "../../../web/public", name)].find(
    (p) => p && existsSync(p),
  );
  return path ? Bun.file(path) : null;
}
