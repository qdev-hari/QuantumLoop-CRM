// bun scripts/release.ts  — build a release folder for the Linux VPS (PLAN 9).
//
// Produces release/<stamp>/ containing:
//   crm            the API compiled to one Linux x64 executable (serves /api, /api/live and the web app)
//   public/        the built web app (static files)
//   migrations/    SQL migrations for each company's database, applied by `./crm migrate`
//   control-migrations/   the same for the list of companies and super admins
//   python/        the PDF and photo helpers (ReportLab/Pillow), used only on demand
//   deploy/        systemd unit, Nginx site, deploy and backup scripts, env template
// Copy the folder to the server and run deploy/deploy.sh (see deploy/README.md).
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

const root = resolve(import.meta.dir, "..");
const now = new Date();
const pad = (n: number) => String(n).padStart(2, "0");
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
const out = join(root, "release", stamp);

function copyDir(from: string, to: string, skip: (name: string) => boolean = () => false) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    if (skip(entry)) continue;
    const src = join(from, entry);
    const dst = join(to, entry);
    if (statSync(src).isDirectory()) copyDir(src, dst, skip);
    else cpSync(src, dst);
  }
}

console.log(`Building release ${stamp}`);
if (existsSync(out)) rmSync(out, { recursive: true });
mkdirSync(out, { recursive: true });

console.log("1/4 web app");
// --bun: run Vite on Bun, so an old system Node.js cannot break the build
await $`bun --bun run --cwd ${join(root, "apps/web")} build`;
copyDir(join(root, "apps/web/dist"), join(out, "public"));

console.log("2/4 server executable (linux-x64)");
await $`bun build ${join(root, "apps/api/src/cli.ts")} --compile --minify --sourcemap=none --target=bun-linux-x64 --outfile ${join(out, "crm")}`;

console.log("3/4 migrations and Python helpers");
copyDir(join(root, "apps/api/src/db/migrations"), join(out, "migrations"));
copyDir(join(root, "apps/api/src/db/control-migrations"), join(out, "control-migrations"));
copyDir(join(root, "python"), join(out, "python"), (n) => n === "__pycache__" || n === "static");

console.log("4/4 deploy files");
copyDir(join(root, "deploy"), join(out, "deploy"));
writeFileSync(join(out, "VERSION"), `${stamp}\n`);

console.log(`\nRelease ready: ${out}`);
console.log("Next: copy it to the server and run deploy/deploy.sh — see deploy/README.md.");
