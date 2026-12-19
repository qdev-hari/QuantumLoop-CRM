// Which mail servers a company may use. The address is typed by a manager of any company on this server,
// so it must not become a way to reach this server's own network (its database, or a cloud's inside
// addresses). The address checked here is the one connected to, so the name can't change in between.
import dns from "node:dns";
import { isIP } from "node:net";
import { isProduction } from "../../env";
import { badRequest } from "../../lib/errors";

export const PORTS = [465, 587, 2525, 25];

function v4Private(ip: string) {
  const [a, b, c] = ip.split(".").map(Number) as [number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** Anything not plainly on the public internet. */
export function isPrivate(ip: string) {
  if (isIP(ip) === 4) return v4Private(ip);
  if (isIP(ip) !== 6) return true;
  const low = ip.toLowerCase();
  // An IPv4 address written as IPv6 could be any of the above.
  if (low.includes(".") || low.startsWith("::")) return true;
  // Only 2000::/3 is public. 2002: wraps an IPv4 address; 2001:0: and 2001:db8: are not real hosts.
  return !/^[23][0-9a-f]{3}:/.test(low) || /^(2002:|2001:0{0,4}:|2001:0?db8:)/.test(low);
}

/** The address to connect to. In development a fake inbox on this computer may be used. */
export async function mailHost(host: string, guarded = isProduction) {
  const field = (message: string) => badRequest(message, { host: message });
  const missing = `There is no server called ${host}. Check the spelling.`;
  let found: Array<{ address: string; family: number }>;
  try {
    found = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await dns.promises.lookup(host, { all: true });
  } catch {
    throw field(missing);
  }
  if (guarded && found.some((f) => isPrivate(f.address)))
    throw field("That server is not on the public internet. Use your email service's SMTP server.");
  // Many servers have no working IPv6.
  const best = found.find((f) => f.family === 4) ?? found[0];
  if (!best) throw field(missing);
  return best.address;
}
