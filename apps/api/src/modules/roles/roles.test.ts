import { beforeEach, describe, expect, test } from "bun:test";
import { PRESET_ROLES } from "@crm/shared/access";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { users } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

beforeEach(resetDb);

type RoleView = {
  id: number;
  name: string;
  preset: boolean;
  level: string;
  modules: string[];
  userCount: number;
};
const listRoles = async (m: TestUser) => (await client(m).json("GET", "/api/roles")).roles as RoleView[];
const byName = (list: RoleView[], name: string) => list.find((r) => r.name === name)!;
const me = async (u: TestUser) => (await client(u).json("GET", "/api/auth/me")).user;

describe("presets and the original three roles", () => {
  test("everyone keeps what they had, without being given roles", async () => {
    const m = await makeUser("manager");
    const t = await makeUser("telecaller");
    const f = await makeUser("field_sales");
    const roles = await listRoles(m);
    expect(
      roles
        .filter((r) => r.preset)
        .map((r) => r.name)
        .sort(),
    ).toEqual(PRESET_ROLES.map((p) => p.name).sort());
    expect(byName(roles, "Telecaller").userCount).toBe(1);
    expect(byName(roles, "Customer Relations Manager").userCount).toBe(1);

    expect((await me(t)).roleNames).toEqual(["Telecaller"]);
    expect((await me(t)).modules).toContain("leads");
    expect((await me(t)).modules).not.toContain("invoices");
    for (const path of ["/api/leads", "/api/chat/contacts", "/api/dashboard/layout"])
      expect((await client(t).get(path)).status).toBe(200);
    for (const path of ["/api/invoices", "/api/activity", "/api/field/visits", "/api/roles", "/api/users"])
      expect((await client(t).get(path)).status).toBe(403);
    expect((await client(f).get("/api/field/visits")).status).toBe(200);
    for (const path of ["/api/invoices", "/api/activity", "/api/settings/company", "/api/roles"])
      expect((await client(m).get(path)).status).toBe(200);
  });

  test("presets cannot be edited or deleted", async () => {
    const m = await makeUser("manager");
    const preset = byName(await listRoles(m), "Developer");
    const body = { name: "Dev", description: "", level: "telecaller", modules: ["chat"] };
    expect((await client(m).patch(`/api/roles/${preset.id}`, body)).status).toBe(400);
    expect((await client(m).delete(`/api/roles/${preset.id}`)).status).toBe(400);
  });
});

describe("custom roles", () => {
  test("create, validate, edit and delete", async () => {
    const m = await makeUser("manager");
    const post = (body: Record<string, unknown>) => client(m).post("/api/roles", body);
    const ok = {
      name: "Billing clerk",
      description: "Raises invoices",
      level: "telecaller",
      modules: ["invoices"],
    };

    expect((await post({ ...ok, name: " " })).status).toBe(400);
    expect((await post({ ...ok, modules: [] })).status).toBe(400);
    expect((await post({ ...ok, modules: ["payroll"] })).status).toBe(400);
    expect((await post({ ...ok, level: "owner" })).status).toBe(400);
    expect((await post({ ...ok, modules: ["field_visits"] })).status).toBe(400); // needs a field level
    expect((await post({ ...ok, name: "telecaller" })).status).toBe(409); // a preset has that name

    const made = await (await post(ok)).json();
    // Invoices pulls in Companies, which its screens need.
    expect(made.role.modules).toEqual(["companies", "invoices"]);
    expect((await post(ok)).status).toBe(409);

    const edited = await client(m).json("PATCH", `/api/roles/${made.role.id}`, {
      ...ok,
      name: "Billing",
      modules: ["invoice_settings", "chat"],
    });
    expect(edited.role).toMatchObject({
      name: "Billing",
      modules: ["chat", "companies", "invoices", "invoice_settings"],
    });

    const t = await makeUser("telecaller");
    expect((await client(t).post("/api/roles", ok)).status).toBe(403);
    expect((await client(t).get("/api/roles")).status).toBe(403);

    await client(m).json("PUT", `/api/roles/users/${t.id}`, { roleIds: [made.role.id] });
    const held = await client(m).delete(`/api/roles/${made.role.id}`);
    expect(held.status).toBe(409);
    expect((await held.json()).error.message).toContain("1 person has this role");
    await client(m).json("PUT", `/api/roles/users/${t.id}`, {
      roleIds: [byName(await listRoles(m), "Telecaller").id],
    });
    await client(m).json("DELETE", `/api/roles/${made.role.id}`);
    expect((await listRoles(m)).some((r) => r.name === "Billing")).toBe(false);
  });
});

describe("several roles for one person", () => {
  test("modules add up and the highest level wins", async () => {
    const m = await makeUser("manager");
    const u = await makeUser("telecaller", "Uma");
    const roles = await listRoles(m);
    const developer = byName(roles, "Developer");
    const accountant = byName(roles, "Accountant");
    const field = byName(roles, "Field Sales Executive");

    // Developer only: sales is closed.
    await client(m).json("PUT", `/api/roles/users/${u.id}`, { roleIds: [developer.id] });
    expect((await me(u)).roleNames).toEqual(["Developer"]);
    expect((await client(u).get("/api/leads")).status).toBe(403);
    expect((await client(u).get("/api/tasks")).status).toBe(200);
    expect((await client(u).get("/api/invoices")).status).toBe(403);
    const refused = await client(u).get("/api/leads");
    expect((await refused.json()).error.message).toBe(
      "Your role does not include Leads. Ask a manager for access.",
    );

    // Developer + Accountant: invoices open, without being a manager.
    await client(m).json("PUT", `/api/roles/users/${u.id}`, { roleIds: [developer.id, accountant.id] });
    const now = await me(u);
    expect(now.roleNames).toEqual(["Accountant", "Developer"]);
    expect(now.role).toBe("telecaller");
    expect((await client(u).get("/api/invoices")).status).toBe(200);
    expect((await client(u).get("/api/settings/company")).status).toBe(200);
    expect((await client(u).get("/api/users")).status).toBe(403);
    expect((await client(u).get("/api/roles")).status).toBe(403);

    // Adding a field role raises the level.
    await client(m).json("PUT", `/api/roles/users/${u.id}`, { roleIds: [developer.id, field.id] });
    expect((await me(u)).role).toBe("field_sales");
    expect((await db.select().from(users).where(eq(users.id, u.id)))[0]!.role).toBe("field_sales");
    expect((await client(u).get("/api/field/visits")).status).toBe(200);

    const listed = (await client(m).json("GET", "/api/users")).users.find(
      (x: { id: number }) => x.id === u.id,
    );
    expect(listed.roles.map((r: { name: string }) => r.name)).toEqual(["Developer", "Field Sales Executive"]);
    expect((await client(m).json("GET", `/api/roles/users/${u.id}`)).roleIds.sort()).toEqual(
      [developer.id, field.id].sort(),
    );
    expect((await client(m).json("GET", `/api/profiles/${u.id}`)).profile.roles).toEqual([
      "Developer",
      "Field Sales Executive",
    ]);

    expect((await client(m).put(`/api/roles/users/${u.id}`, { roleIds: [] })).status).toBe(400);
    expect((await client(m).put(`/api/roles/users/${u.id}`, { roleIds: [99999] })).status).toBe(400);
    expect((await client(u).put(`/api/roles/users/${u.id}`, { roleIds: [developer.id] })).status).toBe(403);
  });

  test("a manager cannot take away their own manager access", async () => {
    const m = await makeUser("manager");
    const roles = await listRoles(m);
    const refuse = await client(m).put(`/api/roles/users/${m.id}`, {
      roleIds: [byName(roles, "Developer").id],
    });
    expect(refuse.status).toBe(400);
    // Through a custom role either: lowering its level is refused while it is their only manager role.
    const lead = (
      await client(m).json("POST", "/api/roles", {
        name: "Team lead",
        description: "",
        level: "manager",
        modules: ["dashboard", "leads", "companies"],
      })
    ).role;
    await client(m).json("PUT", `/api/roles/users/${m.id}`, { roleIds: [lead.id] });
    expect((await me(m)).modules).toEqual(["dashboard", "leads", "companies"]);
    expect((await client(m).get("/api/invoices")).status).toBe(403); // a manager level without the module
    expect((await client(m).get("/api/users")).status).toBe(200);
    const lower = await client(m).patch(`/api/roles/${lead.id}`, {
      name: "Team lead",
      description: "",
      level: "telecaller",
      modules: ["dashboard"],
    });
    expect(lower.status).toBe(400);
    expect((await me(m)).role).toBe("manager");
  });

  test("editing a role changes the level of the people who hold it", async () => {
    const m = await makeUser("manager");
    const u = await makeUser("telecaller");
    const role = (
      await client(m).json("POST", "/api/roles", {
        name: "Scout",
        description: "",
        level: "telecaller",
        modules: ["leads"],
      })
    ).role;
    await client(m).json("PUT", `/api/roles/users/${u.id}`, { roleIds: [role.id] });
    await client(m).json("PATCH", `/api/roles/${role.id}`, {
      name: "Scout",
      description: "",
      level: "field_sales",
      modules: ["leads", "field_visits"],
    });
    expect((await me(u)).role).toBe("field_sales");
    expect((await client(u).get("/api/field/visits")).status).toBe(200);
  });

  test("a new user gets the roles chosen for them", async () => {
    const m = await makeUser("manager");
    const roles = await listRoles(m);
    const made = await client(m).json("POST", "/api/users", {
      name: "Dev One",
      email: "dev.one@example.test",
      roleIds: [byName(roles, "Developer").id, byName(roles, "Field Sales Executive").id],
    });
    expect(made.user.role).toBe("field_sales");
    const plain = await client(m).json("POST", "/api/users", {
      name: "Caller",
      email: "caller@example.test",
      role: "telecaller",
    });
    const listed = (await client(m).json("GET", "/api/users")).users;
    expect(listed.find((x: { id: number }) => x.id === made.user.id).roles).toHaveLength(2);
    expect(listed.find((x: { id: number }) => x.id === plain.user.id).roles[0].name).toBe("Telecaller");
  });
});
