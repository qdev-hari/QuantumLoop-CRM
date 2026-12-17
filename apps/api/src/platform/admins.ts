// Super admins: the people who run the platform. They have no access to any company's records; a
// password and an authenticator code are both always needed.
import { and, count, sql as dsql, eq, gt, gte, isNull, lt, or } from "drizzle-orm";
import { hashToken, randomToken } from "../auth/sessions";
import { env } from "../env";
import { AppError, badRequest } from "../lib/errors";
import { sealer } from "../lib/seal";
import { isEmail } from "../lib/validate";
import { adminOrigin, control } from "../tenancy/registry";
import { platformAdmins, platformAudit, platformLoginAttempts, platformSessions } from "../tenancy/schema";
import { matchStep, newSecret } from "./totp";

const { seal, unseal } = sealer("quantumloop-crm/platform-totp");
const SETUP_HOURS = 24;
const SESSION_HOURS = 12;
export const MIN_PASSWORD = 12;
const ISSUER = "QuantumLoop CRM Admin";

export type Admin = { id: number; name: string; email: string };

/** A new super admin, or a new setup link for an existing one (lost phone or password). */
export async function inviteAdmin(rawEmail: string, rawName: string) {
  const email = rawEmail.trim().toLowerCase();
  const name = rawName.trim().slice(0, 80);
  if (!isEmail(email)) throw badRequest("Enter a valid email.", { email: "Enter a valid email." });
  const token = randomToken();
  const link = {
    setupTokenHash: hashToken(token),
    setupExpiresAt: new Date(Date.now() + SETUP_HOURS * 3_600_000),
  };
  const [existing] = await control
    .select()
    .from(platformAdmins)
    .where(dsql`lower(${platformAdmins.email}) = ${email}`);
  let id = existing?.id;
  if (existing) await control.update(platformAdmins).set(link).where(eq(platformAdmins.id, existing.id));
  else {
    if (!name) throw badRequest("Enter a name.", { name: "Enter a name." });
    const [row] = await control
      .insert(platformAdmins)
      .values({ email, name, ...link })
      .returning({ id: platformAdmins.id });
    id = row!.id;
  }
  // After "#", so the token never reaches a server log.
  return { id: id!, email, name: existing?.name ?? name, link: `${adminOrigin()}/#setup=${token}` };
}

async function bySetupToken(token: string) {
  const [row] = await control
    .select()
    .from(platformAdmins)
    .where(
      and(
        eq(platformAdmins.setupTokenHash, hashToken(token)),
        gt(platformAdmins.setupExpiresAt, new Date()),
        isNull(platformAdmins.disabledAt),
      ),
    );
  if (!row) throw new AppError(400, "This setup link has expired or was already used. Ask for a new one.");
  return row;
}

/** Opening the link: who it is for, and a fresh secret for the authenticator app. */
export async function startSetup(token: string) {
  const admin = await bySetupToken(token);
  const secret = newSecret();
  const label = encodeURIComponent(`${ISSUER}:${admin.email}`);
  return {
    name: admin.name,
    email: admin.email,
    secret,
    uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}`,
  };
}

export async function finishSetup(token: string, secret: string, password: string, code: string) {
  const admin = await bySetupToken(token);
  if (password.length < MIN_PASSWORD)
    throw badRequest(`Use at least ${MIN_PASSWORD} characters.`, {
      password: `Use at least ${MIN_PASSWORD} characters.`,
    });
  const step = /^[A-Z2-7]{32}$/.test(secret) ? matchStep(secret, code) : null;
  if (step === null)
    throw badRequest("That code is not right. Enter the newest code from your app.", {
      code: "That code is not right. Enter the newest code from your app.",
    });
  const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
  const totpSecret = await seal(secret);
  await control.transaction(async (tx) => {
    const used = await tx
      .update(platformAdmins)
      .set({
        passwordHash,
        totpSecret,
        totpConfirmedAt: new Date(),
        totpLastStep: step,
        setupTokenHash: null,
        setupExpiresAt: null,
        lastLoginAt: new Date(),
      })
      .where(and(eq(platformAdmins.id, admin.id), eq(platformAdmins.setupTokenHash, hashToken(token))))
      .returning({ id: platformAdmins.id });
    if (!used.length) throw new AppError(400, "This setup link was already used.");
    // A new password ends every older session.
    await tx.delete(platformSessions).where(eq(platformSessions.adminId, admin.id));
  });
  return { id: admin.id, name: admin.name, email: admin.email };
}

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
let decoy: Promise<string> | null = null;

export async function signIn(rawEmail: string, password: string, code: string, remoteAddr: string) {
  const email = rawEmail.trim().toLowerCase().slice(0, 200);
  const since = new Date(Date.now() - 15 * 60_000);
  const [[from], [on]] = await Promise.all([
    control
      .select({ n: count() })
      .from(platformLoginAttempts)
      .where(
        and(eq(platformLoginAttempts.remoteAddr, remoteAddr), gte(platformLoginAttempts.attemptedAt, since)),
      ),
    control
      .select({ n: count() })
      .from(platformLoginAttempts)
      .where(and(eq(platformLoginAttempts.email, email), gte(platformLoginAttempts.attemptedAt, since))),
  ]);
  if (from!.n >= 5 || on!.n >= 20)
    throw new AppError(429, "Too many failed sign-ins. Try again in 15 minutes.");

  const [admin] = await control
    .select()
    .from(platformAdmins)
    .where(and(dsql`lower(${platformAdmins.email}) = ${email}`, isNull(platformAdmins.disabledAt)));
  decoy ??= Bun.password.hash(randomToken(), { algorithm: "argon2id" });
  const ready = admin?.passwordHash && admin.totpSecret && admin.totpConfirmedAt;
  const passwordOk = await Bun.password.verify(password, ready ? admin.passwordHash! : await decoy);
  let ok = false;
  if (ready && passwordOk && env.DEV_ADMIN_CODE && code === env.DEV_ADMIN_CODE) {
    ok = true; // env.ts refuses to start with this set in production
  } else if (ready && passwordOk) {
    const secret = await unseal(admin.totpSecret!);
    const step = secret ? matchStep(secret, code) : null;
    if (step !== null) {
      // Each code works once, even when two requests arrive together.
      const used = await control
        .update(platformAdmins)
        .set({ totpLastStep: step, lastLoginAt: new Date() })
        .where(and(eq(platformAdmins.id, admin.id), lt(platformAdmins.totpLastStep, step)))
        .returning({ id: platformAdmins.id });
      ok = used.length > 0;
    }
  }
  if (!ok || !admin) {
    await control
      .delete(platformLoginAttempts)
      .where(lt(platformLoginAttempts.attemptedAt, new Date(Date.now() - 86_400_000)));
    await control.insert(platformLoginAttempts).values({ email, remoteAddr });
    throw new AppError(400, "That email, password or code is not right.");
  }
  await control
    .delete(platformLoginAttempts)
    .where(or(eq(platformLoginAttempts.email, email), eq(platformLoginAttempts.remoteAddr, remoteAddr)));
  return { id: admin.id, name: admin.name, email: admin.email } satisfies Admin;
}

export async function createAdminSession(adminId: number, userAgent?: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3_600_000);
  await control.delete(platformSessions).where(lt(platformSessions.expiresAt, new Date()));
  await control
    .insert(platformSessions)
    .values({ id: hashToken(token), adminId, expiresAt, userAgent: userAgent?.slice(0, 300) });
  return { token, expiresAt };
}

export async function loadAdmin(token: string): Promise<Admin | null> {
  if (!token || token.length > 100) return null;
  const [row] = await control
    .select({ id: platformAdmins.id, name: platformAdmins.name, email: platformAdmins.email })
    .from(platformSessions)
    .innerJoin(platformAdmins, eq(platformAdmins.id, platformSessions.adminId))
    .where(
      and(
        eq(platformSessions.id, hashToken(token)),
        gt(platformSessions.expiresAt, new Date()),
        isNull(platformAdmins.disabledAt),
      ),
    );
  return row ?? null;
}

export const endAdminSession = (token: string) =>
  control.delete(platformSessions).where(eq(platformSessions.id, hashToken(token)));

export async function audit(
  admin: Pick<Admin, "id" | "name">,
  action: string,
  tenant: { id: number; name: string } | null = null,
  details: Record<string, unknown> = {},
) {
  await control.insert(platformAudit).values({
    adminId: admin.id,
    adminName: admin.name,
    action,
    tenantId: tenant?.id,
    tenantName: tenant?.name,
    details,
  });
}
