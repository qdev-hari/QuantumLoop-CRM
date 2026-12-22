// What is recorded when someone joins: job, contact, emergency contact and documents checked.
import { beforeEach, describe, expect, test } from "bun:test";
import { desc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { activityLogs, users } from "../../db/schema";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";

let boss: TestUser;
beforeEach(async () => {
  await resetDb();
  boss = await makeUser("manager", "Meena");
  await client(boss).json("PUT", "/api/users/lists", {
    departments: ["Recovery", " Accounts ", "recovery", ""],
    designations: ["Field Executive", "Supervisor"],
  });
});

const joining = {
  name: "Kiran Kumar",
  email: "",
  password: true,
  employeeCode: "RS-104",
  phone: "98480 11111",
  altPhone: "90000 22222",
  homeAddress: "4-5, Moghalrajpuram, Vijayawada",
  department: "Recovery",
  designation: "Field Executive",
  employmentType: "contract",
  joinedOn: "2026-12-01",
  territory: "Benz Circle and Patamata",
  emergencyName: "Lakshmi",
  emergencyPhone: "90000 33333",
  docsChecked: ["id_proof", "address_proof", "other"],
  docsOther: "Driving licence",
};

describe("joining details", () => {
  test("lists are cleaned, and only managers change them", async () => {
    expect(await client(boss).json("GET", "/api/users/lists")).toEqual({
      departments: ["Recovery", "Accounts"],
      designations: ["Field Executive", "Supervisor"],
    });
    const staff = await makeUser("telecaller", "Asha");
    expect((await client(staff).get("/api/users/lists")).status).toBe(200);
    const put = await client(staff).put("/api/users/lists", { departments: [], designations: [] });
    expect(put.status).toBe(403);
  });

  test("are saved when adding someone, with who checked the documents and when", async () => {
    const r = await client(boss).json("POST", "/api/users", joining);
    expect(r.temporaryPassword).toBeTruthy();
    const [row] = await db.select().from(users).where(eq(users.id, r.user.id));
    expect(row).toMatchObject({
      altPhone: "90000 22222",
      homeAddress: "4-5, Moghalrajpuram, Vijayawada",
      department: "Recovery",
      designation: "Field Executive",
      employmentType: "contract",
      joinedOn: "2026-12-01",
      emergencyName: "Lakshmi",
      docsChecked: ["id_proof", "address_proof", "other"],
      docsOther: "Driving licence",
      docsCheckedBy: boss.id,
    });
    expect(row!.docsCheckedAt).toBeInstanceOf(Date);
    const profile = (await client(boss).json("GET", `/api/profiles/${row!.id}`)).profile;
    expect(profile).toMatchObject({ department: "Recovery", designation: "Field Executive" });
    expect(profile.private.documents).toMatchObject({
      label: "ID proof, Address proof, Other: Driving licence",
      by: "Meena",
    });
  });

  test("refuse what is not on the lists, or another document without its name", async () => {
    const add = (extra: Record<string, unknown>) =>
      client(boss).post("/api/users", {
        ...joining,
        employeeCode: "",
        phone: "",
        ...extra,
        password: true,
        email: "x@example.test",
      });
    const error = async (r: Promise<Response>) => (await (await r).json()).error.fields;
    expect(await error(add({ department: "Sales" }))).toHaveProperty("department");
    expect(await error(add({ designation: "CEO" }))).toHaveProperty("designation");
    expect(await error(add({ employmentType: "intern" }))).toHaveProperty("employmentType");
    expect(await error(add({ docsOther: "" }))).toHaveProperty("docsOther");
    expect((await client(boss).get("/api/users")).status).toBe(200);
    expect((await client(boss).json("GET", "/api/users")).users).toHaveLength(1);
  });

  test("a name taken off the list stays on the people who have it", async () => {
    const { user } = await client(boss).json("POST", "/api/users", joining);
    await client(boss).json("PUT", "/api/users/lists", { departments: ["Accounts"], designations: [] });
    const save = (department: string) =>
      client(boss).patch(`/api/users/${user.id}`, { department, territory: "Patamata" });
    expect((await save("Recovery")).status).toBe(200);
    expect((await save("Sales")).status).toBe(400);
  });

  test("private details stay private, also in the activity log", async () => {
    const { user } = await client(boss).json("POST", "/api/users", joining);
    const colleague = await makeUser("telecaller", "Bala");
    const seen = (await client(colleague).json("GET", `/api/profiles/${user.id}`)).profile;
    expect(seen).toMatchObject({ department: "Recovery", designation: "Field Executive", private: null });
    expect(JSON.stringify(seen)).not.toContain("Moghalrajpuram");

    await client(boss).json("PATCH", `/api/users/${user.id}`, { homeAddress: "New house", altPhone: "" });
    const [log] = await db.select().from(activityLogs).orderBy(desc(activityLogs.id)).limit(1);
    expect(log!.after).toEqual({ altPhone: "(private)", homeAddress: "(private)" });
    expect(JSON.stringify(log)).not.toContain("New house");
  });

  test("people change their own number and address, but not their job", async () => {
    const asha = await makeUser("telecaller", "Asha");
    const own = (body: Record<string, unknown>) => client(asha).patch(`/api/profiles/${asha.id}`, body);
    expect((await own({ altPhone: "90000 44444", homeAddress: "Gandhi Nagar" })).status).toBe(200);
    for (const body of [{ department: "Recovery" }, { employmentType: "full_time" }, { docsChecked: [] }])
      expect((await own(body)).status).toBe(403);
    const [row] = await db.select().from(users).where(eq(users.id, asha.id));
    expect([row!.altPhone, row!.homeAddress, row!.department]).toEqual(["90000 44444", "Gandhi Nagar", null]);
  });

  test("unticking every document clears who checked them", async () => {
    const { user } = await client(boss).json("POST", "/api/users", joining);
    await client(boss).json("PATCH", `/api/users/${user.id}`, { docsChecked: [] });
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect([row!.docsChecked, row!.docsOther, row!.docsCheckedBy, row!.docsCheckedAt]).toEqual([
      [],
      null,
      null,
      null,
    ]);
  });
});
