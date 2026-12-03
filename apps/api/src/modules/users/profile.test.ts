import { beforeEach, describe, expect, test } from "bun:test";
import { addDays, todayIst } from "@crm/shared/time";
import { eq } from "drizzle-orm";
import { createSession, SESSION_COOKIE } from "../../auth/sessions";
import { db } from "../../db/client";
import { sessions, users } from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb } from "../../test/helpers";

beforeEach(resetDb);

// The smallest thing that looks like a JPEG; the re-encoder keeps it as is when it cannot convert it.
const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0])], "me.jpg");
const photo = (file: File) => {
  const form = new FormData();
  form.set("photo", file);
  return form;
};

describe("profiles", () => {
  test("people edit their own details; colleagues see no private ones", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("field_sales", "Bala");
    const m = await makeUser("manager", "Meena");

    const saved = await client(a).json("PATCH", `/api/profiles/${a.id}`, {
      phone: " 98765 43210 ",
      dob: "1994-03-09",
      bloodGroup: "O+",
      emergencyName: "Ravi",
      emergencyPhone: "90000 00000",
    });
    expect(saved.profile).toMatchObject({ phone: "98765 43210", birthday: "03-09", canEdit: true });
    expect(saved.profile.private).toMatchObject({
      dob: "1994-03-09",
      bloodGroup: "O+",
      emergencyName: "Ravi",
    });

    const seenByB = (await client(b).json("GET", `/api/profiles/${a.id}`)).profile;
    expect(seenByB).toMatchObject({ name: "Asha", phone: "98765 43210", birthday: "03-09", canEdit: false });
    expect(seenByB.private).toBeNull();
    expect(JSON.stringify(seenByB)).not.toContain("1994");
    expect((await client(m).json("GET", `/api/profiles/${a.id}`)).profile.private.dob).toBe("1994-03-09");

    expect((await client(b).patch(`/api/profiles/${a.id}`, { phone: "1" })).status).toBe(403);
    // Name, joining date and employee ID are a manager's to set.
    expect((await client(a).patch(`/api/profiles/${a.id}`, { name: "Queen Asha" })).status).toBe(403);
    expect((await client(a).patch(`/api/profiles/${a.id}`, { joinedOn: "2020-01-01" })).status).toBe(403);
    const byManager = await client(m).json("PATCH", `/api/profiles/${a.id}`, {
      name: "Asha R",
      joinedOn: "2021-06-01",
      employeeCode: "QL-014",
    });
    expect(byManager.profile).toMatchObject({ name: "Asha R", joinedOn: "2021-06-01" });
    expect(byManager.profile.private.employeeCode).toBe("QL-014");

    const bad = (body: Record<string, unknown>) => client(a).patch(`/api/profiles/${a.id}`, body);
    expect((await bad({ dob: "1994-02-30" })).status).toBe(400);
    expect((await bad({ dob: addDays(todayIst(), 1) })).status).toBe(400);
    expect((await bad({ bloodGroup: "Z+" })).status).toBe(400);
    expect((await client(m).patch(`/api/profiles/${a.id}`, { name: "  " })).status).toBe(400);
    expect((await client(a).get("/api/profiles/99999")).status).toBe(404);
    // Clearing a date.
    expect((await client(a).json("PATCH", `/api/profiles/${a.id}`, { dob: "" })).profile.birthday).toBeNull();
  });

  test("picture: own or by a manager, photos only, old file removed", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("telecaller");
    const m = await makeUser("manager");
    expect((await client(b).post(`/api/profiles/${a.id}/avatar`, photo(jpeg()))).status).toBe(403);
    expect(
      (await client(a).post(`/api/profiles/${a.id}/avatar`, photo(new File(["<svg/>"], "x.svg")))).status,
    ).toBe(400);
    expect((await client(a).post(`/api/profiles/${a.id}/avatar`, new FormData())).status).toBe(400);

    const first = await client(a).json("POST", `/api/profiles/${a.id}/avatar`, photo(jpeg()));
    expect(first.avatar).toMatch(new RegExp(`^${a.id}-[0-9a-f]{16}\\.(webp|jpg)$`));
    expect(storage.exists(`avatars/${first.avatar}`)).toBe(true);
    const shown = await client(b).get(`/api/profiles/${a.id}/avatar/${first.avatar}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toMatch(/^image\//);
    const directory = (await client(b).json("GET", "/api/users/directory")).users;
    expect(directory.find((u: { id: number }) => u.id === a.id).avatar).toBe(first.avatar);

    const second = await client(m).json("POST", `/api/profiles/${a.id}/avatar`, photo(jpeg()));
    expect(second.avatar).not.toBe(first.avatar);
    expect(storage.exists(`avatars/${first.avatar}`)).toBe(false);
    expect((await client(b).get(`/api/profiles/${a.id}/avatar/${first.avatar}`)).status).toBe(404);

    await client(a).json("DELETE", `/api/profiles/${a.id}/avatar`);
    expect(storage.exists(`avatars/${second.avatar}`)).toBe(false);
    expect((await client(a).json("GET", `/api/profiles/${a.id}`)).profile.avatar).toBeNull();
  });
});

describe("deactivating", () => {
  test("ends every session, blocks sign-in, keeps the person's work, and can be undone", async () => {
    const m = await makeUser("manager");
    const a = await makeUser("telecaller", "Asha");
    const other = await makeUser("telecaller");
    expect((await client(a).post(`/api/profiles/${other.id}/deactivate`)).status).toBe(403);
    expect((await client(m).post(`/api/profiles/${m.id}/deactivate`)).status).toBe(400);

    await client(m).json("POST", `/api/chat/${a.id}/messages`, { body: "Hi", clientId: crypto.randomUUID() });
    await client(m).json("POST", `/api/profiles/${a.id}/deactivate`);
    expect((await client(a).get("/api/users/directory")).status).toBe(401);
    expect((await client(a).json("GET", "/api/auth/me")).user).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, a.id))).toHaveLength(0);

    // Gone from pickers, still in the manager's list, and the conversation is still there.
    const directory = (await client(m).json("GET", "/api/users/directory")).users;
    expect(directory.some((u: { id: number }) => u.id === a.id)).toBe(false);
    const listed = (await client(m).json("GET", "/api/users")).users;
    expect(listed.find((u: { id: number }) => u.id === a.id).deactivatedAt).not.toBeNull();
    const contacts = (await client(m).json("GET", "/api/chat/contacts")).contacts;
    expect(contacts.map((x: { id: number }) => x.id)).toEqual([a.id, other.id]);
    expect((await client(other).json("GET", "/api/chat/contacts")).contacts).toHaveLength(1);
    expect((await client(m).json("GET", `/api/profiles/${a.id}`)).profile.active).toBe(false);

    await client(m).json("POST", `/api/profiles/${a.id}/reactivate`);
    expect((await client(m).json("GET", `/api/profiles/${a.id}`)).profile.active).toBe(true);
    // A session made while deactivated would not have worked; a new one after reactivation does.
    const { token } = await createSession(db, a.id);
    const back = await client({ ...a, cookie: `${SESSION_COOKIE}=${token}` }).get("/api/users/directory");
    expect(back.status).toBe(200);
  });
});

describe("my sessions", () => {
  test("list, end one, end all the others; never someone else's", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("telecaller");
    // Two more devices for a.
    const [row] = await db.select().from(sessions).where(eq(sessions.userId, a.id));
    await db.insert(sessions).values([
      { id: "a".repeat(64), userId: a.id, expiresAt: row!.expiresAt, userAgent: "Phone" },
      { id: "b".repeat(64), userId: a.id, expiresAt: row!.expiresAt, userAgent: "Tablet" },
    ]);
    const list = (await client(a).json("GET", "/api/profiles/me/sessions")).sessions;
    expect(list).toHaveLength(3);
    expect(list.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(list.every((s: { id: string }) => s.id.length === 16)).toBe(true);
    const current = list.find((s: { current: boolean }) => s.current);

    expect((await client(b).delete(`/api/profiles/me/sessions/${"a".repeat(16)}`)).status).toBe(404);
    expect((await client(a).delete(`/api/profiles/me/sessions/${current.id}`)).status).toBe(400);
    await client(a).json("DELETE", `/api/profiles/me/sessions/${"a".repeat(16)}`);
    expect(await db.select().from(sessions).where(eq(sessions.userId, a.id))).toHaveLength(2);

    const out = await client(a).json("POST", "/api/profiles/me/sessions/sign-out-others");
    expect(out.signedOut).toBe(1);
    expect(await db.select().from(sessions).where(eq(sessions.userId, a.id))).toHaveLength(1);
    expect((await client(a).get("/api/users/directory")).status).toBe(200);
    expect(await db.select().from(sessions).where(eq(sessions.userId, b.id))).toHaveLength(1);
  });
});

describe("celebrations", () => {
  test("birthdays and work anniversaries in the next two weeks, without ages", async () => {
    const me = await makeUser("telecaller", "Me");
    const today = todayIst();
    const set = (name: string, values: Partial<typeof users.$inferInsert>) =>
      makeUser("telecaller", name).then((u) => db.update(users).set(values).where(eq(users.id, u.id)));
    await set("Today", { dob: `1990${today.slice(4)}` });
    await set("Soon", {
      dob: `1985${addDays(today, 5).slice(4)}`,
      joinedOn: `2019${addDays(today, 3).slice(4)}`,
    });
    await set("Later", { dob: `1990${addDays(today, 40).slice(4)}` });
    await set("Yesterday", { dob: `1990${addDays(today, -1).slice(4)}` });
    await set("Joined today", { joinedOn: today }); // no anniversary in the first year
    await set("Gone", { dob: `1990${today.slice(4)}`, deactivatedAt: new Date() });

    const { items } = await client(me).json("GET", "/api/profiles/celebrations");
    expect(items.map((i: { name: string; kind: string }) => `${i.name}:${i.kind}`)).toEqual([
      "Today:birthday",
      "Soon:anniversary",
      "Soon:birthday",
    ]);
    expect(items[0]).toMatchObject({ date: today, years: null });
    expect(items[1].years).toBe(Number(addDays(today, 3).slice(0, 4)) - 2019);
    expect(JSON.stringify(items)).not.toContain("1990");
  });
});
