import { and, asc, count, sql as dsql, eq, gte, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";
import { db } from "../db/client";
import { adminLoginAttempts, users } from "../db/schema";
import { env, googleConfigured } from "../env";
import { logActivity } from "../lib/audit";
import type { AppEnv } from "../lib/context";
import { AppError, badRequest, notFound } from "../lib/errors";
import { isEmail, v } from "../lib/validate";
import { currentTenant } from "../tenancy/context";
import { finishGoogle, startGoogle } from "./google";
import { cookieOptions, createSession, deleteSession, loadSession, SESSION_COOKIE } from "./sessions";

const OAUTH_COOKIE = "crm_oauth";

export function safeNext(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : null;
}

async function userCount() {
  return (await db.select({ n: count() }).from(users))[0]!.n;
}

function loginError(message: string) {
  return `/login?error=${encodeURIComponent(message)}`;
}

/**
 * First-run setup, the start-up emails and the recovery password come from this server's own settings
 * and belong to the company that runs it. They must never open another company.
 */
const ownServer = () => currentTenant().isPrimary;

export const authRoutes = new Hono<AppEnv>()
  .get("/me", async (c) => {
    const session = await loadSession(getCookie(c, SESSION_COOKIE) ?? "");
    const { name, modules } = currentTenant();
    return c.json({
      user: session?.user ?? null,
      // logo: the logo files shipped with the app are the first company's.
      company: { name, modules, logo: ownServer() },
      setupNeeded: ownServer() && (await userCount()) === 0,
      googleEnabled: googleConfigured,
      recoveryEnabled: env.MANUAL_ADMIN_LOGIN_ENABLED && ownServer(),
      devLogin: env.DEV_LOGIN,
    });
  })

  .post(
    "/setup",
    v("json", z.object({ name: z.string().default(""), email: z.string().default("") })),
    async (c) => {
      if (!ownServer()) throw notFound();
      const name = c.req.valid("json").name.trim();
      const email = c.req.valid("json").email.trim().toLowerCase();
      if ((await userCount()) > 0) throw new AppError(409, "Setup is already complete.");
      if (!name || !isEmail(email)) throw badRequest("Enter your name and a valid Google account email.");
      await db.insert(users).values({ username: email, name, role: "manager", email });
      return c.json({ ok: true, message: "Manager access created. Continue with Google using that email." });
    },
  )

  .get("/google", async (c) => {
    if (!googleConfigured)
      return c.redirect(
        loginError("Google login is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."),
      );
    const { url, state, verifier } = await startGoogle();
    const next = safeNext(c.req.query("next")) ?? "/";
    await setSignedCookie(c, OAUTH_COOKIE, JSON.stringify({ state, verifier, next }), env.SESSION_SECRET, {
      ...cookieOptions(),
      maxAge: 600,
    });
    return c.redirect(url);
  })

  .get("/google/callback", async (c) => {
    if (!googleConfigured) return c.redirect(loginError("Google login is not configured."));
    const raw = await getSignedCookie(c, env.SESSION_SECRET, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: "/" });
    let saved: { state: string; verifier: string; next: string };
    try {
      saved = JSON.parse(raw || "");
    } catch {
      return c.redirect(
        loginError("Google sign-in was cancelled or could not be verified. Please try again."),
      );
    }
    const code = c.req.query("code");
    if (!code || c.req.query("state") !== saved.state || c.req.query("error")) {
      return c.redirect(
        loginError("Google sign-in was cancelled or could not be verified. Please try again."),
      );
    }
    let profile: Awaited<ReturnType<typeof finishGoogle>>;
    try {
      profile = await finishGoogle(code, saved.verifier);
    } catch (err) {
      console.error("Google sign-in callback failed", err);
      return c.redirect(loginError("Google sign-in could not be completed. Please try again."));
    }
    const { email, sub } = profile;
    if (!email || !sub || !profile.emailVerified)
      return c.redirect(loginError("Google did not provide a verified email address."));
    const domain = currentTenant().emailDomain;
    if (domain && email.split("@").pop() !== domain)
      return c.redirect(loginError(`Use your @${domain} Google account.`));

    let user = (await db.select().from(users).where(eq(users.googleSub, sub)).limit(1))[0];
    if (user && (user.email ?? "").trim().toLowerCase() !== email)
      return c.redirect(
        loginError(
          "This Google account no longer matches its authorized CRM email. Ask a manager to update it.",
        ),
      );
    if (!user) {
      user = (await db.select().from(users).where(dsql`lower(${users.email}) = ${email}`).limit(1))[0];
      if (user?.googleSub && user.googleSub !== sub)
        return c.redirect(loginError("That CRM email is already linked to another Google account."));
    }
    if (!user && ownServer() && env.GOOGLE_BOOTSTRAP_EMAILS.includes(email)) {
      user = (
        await db
          .select()
          .from(users)
          .where(and(eq(users.role, "manager"), dsql`(${users.email} IS NULL OR btrim(${users.email}) = '')`))
          .orderBy(asc(users.id))
          .limit(1)
      )[0];
      if (!user && (await userCount()) === 0) {
        user = (
          await db
            .insert(users)
            .values({
              username: email,
              name: profile.name || email.split("@")[0]!,
              role: "manager",
              email,
              googleSub: sub,
            })
            .returning()
        )[0];
      }
    }
    if (!user)
      return c.redirect(
        loginError(
          `This Google account is not authorized for ${currentTenant().name}. Ask a manager to add its email.`,
        ),
      );

    if (user.deactivatedAt)
      return c.redirect(loginError("This account has been deactivated. Ask a manager to reactivate it."));

    try {
      const signedIn = user;
      const token = await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ email, googleSub: sub, lastLoginAt: new Date() })
          .where(eq(users.id, signedIn.id));
        const s = await createSession(tx, signedIn.id, c.req.header("user-agent"));
        await logActivity(tx, signedIn, "Login with Google", "auth", signedIn.id, signedIn.name);
        return s;
      });
      setCookie(c, SESSION_COOKIE, token.token, cookieOptions(token.expiresAt));
    } catch {
      return c.redirect(
        loginError(
          "This Google account conflicts with another CRM user. Ask a manager to correct the email.",
        ),
      );
    }
    return c.redirect(safeNext(saved.next) ?? "/");
  })

  .post(
    "/recovery-login",
    v("json", z.object({ username: z.string().default(""), password: z.string().default("") })),
    async (c) => {
      if (!env.MANUAL_ADMIN_LOGIN_ENABLED || !ownServer()) throw notFound();
      const username = c.req.valid("json").username.trim().toLowerCase();
      const { password } = c.req.valid("json");
      const remoteAddr = (c.get("remoteAddr") || "unknown").slice(0, 100);
      const cutoff = new Date(Date.now() - 15 * 60_000);
      const failures = (
        await db
          .select({ n: count() })
          .from(adminLoginAttempts)
          .where(
            and(
              eq(adminLoginAttempts.success, false),
              gte(adminLoginAttempts.attemptedAt, cutoff),
              or(eq(adminLoginAttempts.username, username), eq(adminLoginAttempts.remoteAddr, remoteAddr)),
            ),
          )
      )[0]!.n;
      if (failures >= 5)
        throw new AppError(429, "Too many failed admin login attempts. Try again in 15 minutes.");

      let valid = false;
      if (
        env.MANUAL_ADMIN_USERNAME &&
        env.MANUAL_ADMIN_PASSWORD_HASH &&
        username === env.MANUAL_ADMIN_USERNAME
      ) {
        try {
          valid = await Bun.password.verify(password, env.MANUAL_ADMIN_PASSWORD_HASH);
        } catch {
          valid = false;
        }
      }
      let user = valid
        ? (
            await db
              .select()
              .from(users)
              .where(
                and(
                  eq(users.role, "manager"),
                  isNull(users.deactivatedAt),
                  dsql`lower(${users.username}) = ${username}`,
                ),
              )
              .limit(1)
          )[0]
        : undefined;
      if (valid && !user) {
        user = (
          await db
            .select()
            .from(users)
            .where(and(eq(users.role, "manager"), isNull(users.deactivatedAt)))
            .orderBy(asc(users.id))
            .limit(1)
        )[0];
      }

      const record = async (success: boolean) => {
        await db
          .delete(adminLoginAttempts)
          .where(lt(adminLoginAttempts.attemptedAt, new Date(Date.now() - 86_400_000)));
        await db.insert(adminLoginAttempts).values({ username, remoteAddr, success });
        if (success)
          await db
            .delete(adminLoginAttempts)
            .where(
              and(
                eq(adminLoginAttempts.success, false),
                or(eq(adminLoginAttempts.username, username), eq(adminLoginAttempts.remoteAddr, remoteAddr)),
              ),
            );
      };

      if (!user || !valid) {
        await record(false);
        throw new AppError(400, "Invalid admin username or password.");
      }
      await record(true);
      const signedIn = user;
      const token = await db.transaction(async (tx) => {
        const s = await createSession(tx, signedIn.id, c.req.header("user-agent"));
        await logActivity(
          tx,
          signedIn,
          "Manual admin login",
          "auth",
          signedIn.id,
          signedIn.name,
          "Environment recovery credential",
        );
        return s;
      });
      setCookie(c, SESSION_COOKIE, token.token, cookieOptions(token.expiresAt));
      return c.json({
        ok: true,
        message: "Admin access granted. You can now assign Google emails to users.",
      });
    },
  )

  .post("/logout", async (c) => {
    const session = await loadSession(getCookie(c, SESSION_COOKIE) ?? "");
    if (session) {
      await logActivity(db, session.user, "Logout", "auth", session.user.id, session.user.name);
      await deleteSession(session.id);
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  })

  // Development only: sign in as any user without Google. Refused unless DEV_LOGIN is set,
  // and env.ts refuses to start with DEV_LOGIN in production.
  .get("/dev-login", async (c) => {
    if (!env.DEV_LOGIN) throw notFound();
    const id = Number(c.req.query("user"));
    const user = (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
    if (!user || user.deactivatedAt) throw notFound("No such user.");
    const token = await createSession(db, user.id, c.req.header("user-agent"));
    setCookie(c, SESSION_COOKIE, token.token, cookieOptions(token.expiresAt));
    return c.redirect(safeNext(c.req.query("next")) ?? "/");
  });
