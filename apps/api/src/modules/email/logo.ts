// The logo in emails. It is linked to, not packed in: Gmail lists a picture that travels inside an email as
// an attachment. It is a PNG, because Gmail and Outlook show no SVG.
import { publicFile } from "../../lib/public-dir";
import { storage } from "../../lib/storage";
import { currentTenant } from "../../tenancy/context";
import { tenantOrigin } from "../../tenancy/registry";

/** The company's logo, or for the first company the one that comes with the app. */
export function logoFile() {
  const t = currentTenant();
  const key = t.logo ? `branding/${t.logo}` : null;
  if (key && storage.exists(key)) return storage.file(key);
  return t.isPrimary ? publicFile("logo.png") : null;
}

/** Can a mail service fetch pictures from here? Not from someone's own computer. */
const onInternet = (origin: string) =>
  origin.startsWith("https://") &&
  !/^https:\/\/(localhost|[^/]*\.(localhost|test)|[\d.]+|\[.*)(:\d+)?$/.test(origin);

export type EmailLogo = { src: string; content: Buffer | null };

/**
 * Where an email shows the logo from. The address stays the same when the logo changes (auth/routes.ts),
 * so emails already sent don't end up with a broken picture; "v" makes mail services fetch the new one.
 * While developing it has to travel inside the email.
 */
export async function emailLogo(origin = tenantOrigin(currentTenant())): Promise<EmailLogo | null> {
  const file = logoFile();
  if (!file) return null;
  if (onInternet(origin)) {
    const version = currentTenant().logo?.slice(0, 8) ?? "app";
    return { src: `${origin}/api/auth/email-logo.png?v=${version}`, content: null };
  }
  return { src: "cid:logo", content: Buffer.from(await file.arrayBuffer()) };
}
