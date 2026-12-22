// Photo re-encoding through Python Pillow (the same code path as Flask's _to_webp), so the server
// stays a single compiled executable with no native Node addons. A Python process exists only
// while a photo is being converted.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { env } from "../env";
import { pythonWork } from "./turns";

function scriptPath() {
  const candidates = [
    process.env.PDF_PYTHON_DIR,
    join(dirname(process.execPath), "python"),
    resolve(import.meta.dir, "../../../../python"),
  ].filter(Boolean) as string[];
  const dir = candidates.find((d) => existsSync(join(d, "image_cli.py")));
  return dir ? join(dir, "image_cli.py") : null;
}

export type Encoded = { bytes: Uint8Array; ext: ".webp" | ".jpg"; mime: "image/webp" | "image/jpeg" };

/**
 * Re-encode a JPEG as WebP quality 80 (metadata stripped). If conversion is unavailable or fails,
 * the original JPEG is kept, exactly as Flask does.
 */
export async function reencodePhoto(jpeg: Uint8Array): Promise<Encoded> {
  const script = scriptPath();
  if (script) {
    try {
      // A full queue throws here and lands in the catch below: the photo is kept as JPEG, never refused.
      const [out, code] = await pythonWork(async () => {
        const proc = Bun.spawn([env.PYTHON_BIN, script], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        const timer = setTimeout(() => proc.kill(), 15_000);
        proc.stdin.write(jpeg);
        await proc.stdin.end();
        const done = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited]);
        clearTimeout(timer);
        return done;
      });
      if (code === 0 && out.byteLength > 12) {
        const bytes = new Uint8Array(out);
        // RIFF....WEBP
        if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45)
          return { bytes, ext: ".webp", mime: "image/webp" };
      }
    } catch (err) {
      console.error("photo re-encode failed, keeping JPEG", err);
    }
  }
  return { bytes: jpeg, ext: ".jpg", mime: "image/jpeg" };
}

export function sha256Hex(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export function isJpeg(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
