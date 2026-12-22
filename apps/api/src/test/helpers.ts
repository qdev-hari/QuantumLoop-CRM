// Test helpers: reset the database, create users, and call the API as a given user.
//
//   const t = await setupTest();            // empty database
//   const mgr = await t.user("manager");
//   const res = await t.as(mgr).get("/api/leads");
//   expect(res.status).toBe(200);
//   const body = await res.json();
import { grantsOf, presetFor } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { sql as dsql } from "drizzle-orm";
import { createSession, SESSION_COOKIE } from "../auth/sessions";
import { db } from "../db/client";
import { users } from "../db/schema";
import type { Viewer } from "../lib/context";
import { resetRateLimits } from "../lib/rate-limit";
import { ensurePresetRoles } from "../modules/roles/service";
import { buildServer } from "../server";

const server = buildServer();

export async function resetDb() {
  // User ids start again at 1 after the reset, so earlier counts would land on the new users.
  resetRateLimits();
  const rows = await db.execute<{ tablename: string }>(
    dsql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '__drizzle%'`,
  );
  const names = rows.map((r) => `"${r.tablename}"`).join(", ");
  if (names) await db.execute(dsql.raw(`TRUNCATE ${names} RESTART IDENTITY CASCADE`));
  await ensurePresetRoles();
}

/** grants and branchIds are those of the plain role, for calling services directly. */
export type TestUser = Viewer & { name: string; email: string; cookie: string };

let counter = 0;

export async function makeUser(role: Role, name?: string): Promise<TestUser> {
  counter += 1;
  const email = `${role}${counter}@example.test`;
  const [row] = await db
    .insert(users)
    .values({ username: email, name: name ?? `${role} ${counter}`, role, email })
    .returning();
  const { token } = await createSession(db, row!.id);
  return {
    id: row!.id,
    name: row!.name,
    role,
    email,
    cookie: `${SESSION_COOKIE}=${token}`,
    grants: grantsOf([presetFor(role)]),
    branchIds: [],
  };
}

type Body = Record<string, unknown> | unknown[] | FormData | undefined;

export function client(user?: TestUser) {
  const send = async (method: string, path: string, body?: Body, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { origin: "http://localhost:5173", ...headers };
    if (user) h.cookie = user.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      h["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    return server.request(`http://localhost${path}`, { method, headers: h, body: payload });
  };
  return {
    get: (path: string) => send("GET", path),
    post: (path: string, body?: Body) => send("POST", path, body ?? {}),
    patch: (path: string, body?: Body) => send("PATCH", path, body ?? {}),
    put: (path: string, body?: Body) => send("PUT", path, body ?? {}),
    delete: (path: string) => send("DELETE", path),
    /** JSON body of a request that must succeed. */
    async json<T = any>(
      method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
      path: string,
      body?: Body,
    ): Promise<T> {
      const res = await send(method, path, method === "GET" ? undefined : (body ?? {}));
      if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`);
      return (await res.json()) as T;
    },
  };
}

export async function setupTest() {
  await resetDb();
  return { user: makeUser, as: client, anon: client() };
}

/** How a record in one of the standard statuses has ended, for rows tests write straight to the database. */
export const endedAs = (status: string | null | undefined) =>
  (({ Complete: "won", Completed: "won", Unsuccessful: "lost", Cancelled: "stopped" }) as const)[
    status as "Complete"
  ] ?? null;
