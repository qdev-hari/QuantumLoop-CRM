// Super admins: the people who run the platform. They have no access to any company's records; a
// password and an authenticator code are both always needed.
import { type Appearance, cleanAppearance } from "@crm/shared/appearance";
import { and, count, sql as dsql, eq, gt, gte, isNull, lt, or } from "drizzle-orm";
import { hashToken, randomToken } from "../auth/sessions";
import { env } from "../env";
import { AppError, badRequest } from "../lib/errors";
import { hashPassword, passwordWork, verifyPassword } from "../lib/passwords";
import { sealer } from "../lib/seal";
import { isEmail } from "../lib/validate";
import { adminOrigin, control } from "../tenancy/registry";
import { platformAdmins, platformAudit, platformLoginAttempts, platformSessions } from "../tenancy/schema";
import { matchStep, newSecret } from "./totp";

const { seal, unseal } = sealer("quantumloop-crm/platform-totp");
/** What step one of moving to a new phone hands to step two, sealed so that only this server can make it. */
const pending = sealer("quantumloop-crm/platform-totp-move");
type Pending = { id: number; secret: string; until: number; was: number };
const PENDING_MINUTES = 10;
const SETUP_HOURS = 24;
const SESSION_HOURS = 12;
export const MIN_PASSWORD = 12;
const ISSUER = "QuantumLoop CRM Admin";

export type Admin = { id: number; name: string; email: string; appearance: Appearance | null };

type AdminRow = typeof platformAdmins.$inferSelect;
const asAdmin = (a: Pick<AdminRow, keyof Admin>): Admin => ({
  id: a.id,
  name: a.name,
  email: a.email,
  appearance: a.appearance ? cleanAppearance(a.appearance) : null,
});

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
  const passwordHash = await hashPassword(password);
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
  return asAdmin(admin);
}

/** A code from their app, used up so it works once, even when two requests arrive together. */
async function useCode(admin: AdminRow, code: string) {
  if (env.DEV_ADMIN_CODE && code === env.DEV_ADMIN_CODE) return true; // env.ts refuses this in production
  const secret = admin.totpSecret && (await unseal(admin.totpSecret));
  const step = secret ? matchStep(secret, code) : null;
  if (step === null) return false;
  const used = await control
    .update(platformAdmins)
    .set({ totpLastStep: step })
    .where(and(eq(platformAdmins.id, admin.id), lt(platformAdmins.totpLastStep, step)))
    .returning({ id: platformAdmins.id });
  return used.length > 0;
}

async function adminRow(id: number) {
  const [row] = await control.select().from(platformAdmins).where(eq(platformAdmins.id, id));
  if (!row || row.disabledAt) throw new AppError(401, "Sign in to continue.");
  return row;
}

/** Changing what protects the account needs the password and a fresh code. */
async function proveItsThem(admin: AdminRow, password: string, code: string) {
  const ok = !!admin.passwordHash && (await verifyPassword(password, admin.passwordHash));
  if (!ok) throw badRequest("Your password is not right.", { password: "Your password is not right." });
  if (!(await useCode(admin, code)))
    throw badRequest("That code is not right. Enter the newest one from your app.", {
      code: "That code is not right. Enter the newest one from your app.",
    });
}

/** Only choices from the lists are kept. */
export async function saveLook(id: number, look: unknown) {
  const appearance = look ? cleanAppearance(look) : null;
  await control.update(platformAdmins).set({ appearance }).where(eq(platformAdmins.id, id));
  return appearance;
}

export async function renameAdmin(id: number, name: string) {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw badRequest("Enter your name.", { name: "Enter your name." });
  await control.update(platformAdmins).set({ name: clean }).where(eq(platformAdmins.id, id));
  return clean;
}

/** A new password ends every other session. */
export async function changePassword(
  id: number,
  current: string,
  next: string,
  code: string,
  keepSession: string,
) {
  const admin = await adminRow(id);
  await proveItsThem(admin, current, code);
  if (next.length < MIN_PASSWORD)
    throw badRequest(`Use at least ${MIN_PASSWORD} characters.`, {
      next: `Use at least ${MIN_PASSWORD} characters.`,
    });
  const passwordHash = await hashPassword(next);
  await control.transaction(async (tx) => {
    await tx.update(platformAdmins).set({ passwordHash }).where(eq(platformAdmins.id, id));
    await tx
      .delete(platformSessions)
      .where(
        and(eq(platformSessions.adminId, id), dsql`${platformSessions.id} <> ${hashToken(keepSession)}`),
      );
  });
}

/**
 * Step one of moving to a new phone: a new secret, not saved until a code from it is entered. The proof
 * that comes with it is what step two accepts. Only this server can make one, and it makes one only here,
 * after the password and a code from the present app: a signed-in session alone cannot bring a secret of
 * its own.
 */
export async function startNewAuthenticator(id: number, password: string, code: string) {
  const admin = await adminRow(id);
  await proveItsThem(admin, password, code);
  const secret = newSecret();
  const label = encodeURIComponent(`${ISSUER}:${admin.email}`);
  const proof = await pending.seal(
    JSON.stringify({
      id,
      secret,
      until: Date.now() + PENDING_MINUTES * 60_000,
      // Good for one move: once the app has changed, proofs made before it are worth nothing.
      was: admin.totpConfirmedAt?.getTime() ?? 0,
    } satisfies Pending),
  );
  return {
    secret,
    proof,
    uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}`,
  };
}

export async function confirmNewAuthenticator(id: number, proof: string, code: string) {
  const admin = await adminRow(id);
  let move: Pending | null = null;
  try {
    move = JSON.parse((await pending.unseal(proof)) ?? "null");
  } catch {
    // not something this server made
  }
  if (
    !move ||
    move.id !== id ||
    move.until < Date.now() ||
    move.was !== (admin.totpConfirmedAt?.getTime() ?? 0) ||
    !/^[A-Z2-7]{32}$/.test(move.secret)
  )
    throw badRequest("Start again: enter your password and a code from your present app.");
  const step = matchStep(move.secret, code);
  if (step === null)
    throw badRequest("That code is not right. Enter the newest code from the new app.", {
      code: "That code is not right. Enter the newest code from the new app.",
    });
  await control
    .update(platformAdmins)
    .set({ totpSecret: await seal(move.secret), totpConfirmedAt: new Date(), totpLastStep: step })
    .where(eq(platformAdmins.id, id));
}

/** Where they are signed in. The handle is a short piece of the stored id, enough to end one. */
export async function sessionsOf(id: number, currentToken: string) {
  const mine = hashToken(currentToken);
  const rows = await control
    .select()
    .from(platformSessions)
    .where(and(eq(platformSessions.adminId, id), gt(platformSessions.expiresAt, new Date())))
    .orderBy(dsql`${platformSessions.createdAt} DESC`);
  return rows.map((s) => ({
    handle: s.id.slice(0, 16),
    current: s.id === mine,
    userAgent: s.userAgent,
    createdAt: s.createdAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
  }));
}

export async function endOtherSession(id: number, handle: string, currentToken: string) {
  if (!/^[0-9a-f]{16}$/.test(handle)) throw badRequest("That session was not found.");
  if (hashToken(currentToken).startsWith(handle)) throw badRequest("Use Sign out to end this session.");
  await control
    .delete(platformSessions)
    .where(and(eq(platformSessions.adminId, id), dsql`left(${platformSessions.id}, 16) = ${handle}`));
}

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
let decoy: Promise<string> | null = null;

export async function signIn(rawEmail: string, password: string, code: string, remoteAddr: string) {
  const email = rawEmail.trim().toLowerCase().slice(0, 200);
  const tooMany = async () => {
    const since = new Date(Date.now() - 15 * 60_000);
    const [[from], [on]] = await Promise.all([
      control
        .select({ n: count() })
        .from(platformLoginAttempts)
        .where(
          and(
            eq(platformLoginAttempts.remoteAddr, remoteAddr),
            gte(platformLoginAttempts.attemptedAt, since),
          ),
        ),
      control
        .select({ n: count() })
        .from(platformLoginAttempts)
        .where(and(eq(platformLoginAttempts.email, email), gte(platformLoginAttempts.attemptedAt, since))),
    ]);
    if (from!.n >= 5 || on!.n >= 20)
      throw new AppError(429, "Too many failed sign-ins. Try again in 15 minutes.");
  };
  // Before waiting for a turn, so someone already locked out costs nothing more.
  await tooMany();
  return passwordWork(async (work) => {
    // And again in its turn: sign-ins sent together were all counted before any of them was checked.
    await tooMany();
    const [admin] = await control
      .select()
      .from(platformAdmins)
      .where(and(dsql`lower(${platformAdmins.email}) = ${email}`, isNull(platformAdmins.disabledAt)));
    decoy ??= work.hash(randomToken());
    const ready = admin?.passwordHash && admin.totpSecret && admin.totpConfirmedAt;
    const passwordOk = await work.verify(password, ready ? admin.passwordHash! : await decoy);
    const ok = !!ready && passwordOk && (await useCode(admin, code));
    if (ok)
      await control
        .update(platformAdmins)
        .set({ lastLoginAt: new Date() })
        .where(eq(platformAdmins.id, admin.id));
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
    return asAdmin(admin);
  });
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
    .select({
      id: platformAdmins.id,
      name: platformAdmins.name,
      email: platformAdmins.email,
      appearance: platformAdmins.appearance,
    })
    .from(platformSessions)
    .innerJoin(platformAdmins, eq(platformAdmins.id, platformSessions.adminId))
    .where(
      and(
        eq(platformSessions.id, hashToken(token)),
        gt(platformSessions.expiresAt, new Date()),
        isNull(platformAdmins.disabledAt),
      ),
    );
  return row ? asAdmin(row) : null;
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
