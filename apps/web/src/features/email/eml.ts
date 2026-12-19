// Reading the design out of a saved email (.eml), such as one downloaded from Gmail.
const bytesOf = (binary: string) => Uint8Array.from(binary, (c) => c.charCodeAt(0));
function decoded(body: string, encoding: string, charset: string) {
  const reader = (() => {
    try {
      return new TextDecoder(charset || "utf-8");
    } catch {
      return new TextDecoder();
    }
  })();
  if (encoding === "base64") return reader.decode(bytesOf(atob(body.replace(/[^A-Za-z0-9+/=]/g, ""))));
  if (encoding !== "quoted-printable") return body;
  const raw = new TextEncoder().encode(body.replace(/[ \t]*=\r?\n/g, ""));
  const out: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const hex = raw[i] === 61 ? String.fromCharCode(raw[i + 1] ?? 0, raw[i + 2] ?? 0) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      out.push(Number.parseInt(hex, 16));
      i += 2;
    } else out.push(raw[i]!);
  }
  return reader.decode(Uint8Array.from(out));
}

/** The HTML inside a saved email (.eml), or null when it has none. */
export function htmlFromEml(source: string, depth = 0): string | null {
  const gap = /\r?\n\r?\n/.exec(source);
  if (!gap || depth > 5) return null;
  const head = source.slice(0, gap.index).replace(/\r?\n[ \t]+/g, " ");
  const body = source.slice(gap.index + gap[0].length);
  const header = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head)?.[1]?.trim() ?? "";
  const type = header("content-type");
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (boundary) {
    for (const part of body.split(`--${boundary}`).slice(1)) {
      if (part.startsWith("--")) break;
      const found = htmlFromEml(part.replace(/^\r?\n/, ""), depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!/^text\/html/i.test(type)) return null;
  const charset = /charset="?([^";\s]+)"?/i.exec(type)?.[1] ?? "utf-8";
  return decoded(body, header("content-transfer-encoding").toLowerCase(), charset).trim();
}
