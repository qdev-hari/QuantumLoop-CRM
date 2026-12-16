// PDFs come from the two unchanged Flask ReportLab builders, run as a short-lived Python
// subprocess (PLAN 7.6): JSON on stdin, PDF bytes on stdout, 20 s timeout, at most 2 at once.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { env } from "../env";
import { currentTenant } from "../tenancy/context";
import { AppError } from "./errors";
import { storage } from "./storage";

const MAX_CONCURRENT = 2;
let running = 0;
const waiting: Array<() => void> = [];

function pythonDir() {
  const candidates = [
    process.env.PDF_PYTHON_DIR,
    join(dirname(process.execPath), "python"),
    resolve(import.meta.dir, "../../../../python"),
  ].filter(Boolean) as string[];
  const dir = candidates.find((d) => existsSync(join(d, "pdf_cli.py")));
  if (!dir) throw new AppError(500, "PDF generator is not installed on this server.");
  return dir;
}

async function slot() {
  if (running < MAX_CONCURRENT) {
    running += 1;
    return;
  }
  await new Promise<void>((r) => waiting.push(r));
  running += 1;
}

function release() {
  running -= 1;
  waiting.shift()?.();
}

export type PdfKind = "invoice" | "project-report";

/** true: the logo shipped with the app, which is the first company's. Otherwise its own, or none. */
function logoFor() {
  const { logo, isPrimary } = currentTenant();
  return logo && storage.exists(`branding/${logo}`) ? storage.pathFor(`branding/${logo}`) : isPrimary;
}

export async function renderPdf(kind: PdfKind, payload: Record<string, unknown>): Promise<Uint8Array> {
  const dir = pythonDir();
  await slot();
  try {
    const proc = Bun.spawn([env.PYTHON_BIN, join(dir, "pdf_cli.py"), kind], {
      cwd: dir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), 20_000);
    proc.stdin.write(JSON.stringify({ ...payload, logo: logoFor() }));
    await proc.stdin.end();
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).arrayBuffer(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (code !== 0) {
      console.error(`pdf ${kind} failed (${code}): ${err}`);
      throw new AppError(500, "The PDF could not be generated. Please try again.");
    }
    return new Uint8Array(out);
  } finally {
    release();
  }
}

/** Safe Content-Disposition for a download name. */
export function attachment(filename: string, inline = false) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
