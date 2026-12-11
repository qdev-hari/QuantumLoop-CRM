// The chat info panel: a conversation's files (list and delete) and group admin rights.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "../../db/client";
import { chatAttachments } from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { attachmentKey } from "./service";

beforeEach(resetDb);

const newGroup = async (owner: TestUser, name: string, members: TestUser[]) =>
  (await client(owner).json("POST", "/api/chat/groups", { name, memberIds: members.map((m) => m.id) })).group;

function form(body: string, files: File[]) {
  const data = new FormData();
  data.set("body", body);
  data.set("clientId", crypto.randomUUID());
  for (const f of files) data.append("files", f);
  return data;
}
const textFile = (name: string, text = "hello") => new File([text], name, { type: "text/plain" });

/** Send files and return the stored message. */
async function sendFiles(from: TestUser, path: string, body: string, files: File[]) {
  const res = await client(from).post(`/api/chat/${path}/files`, form(body, files));
  expect(res.status).toBe(200);
  return (await res.json()).message;
}

describe("conversation files", () => {
  test("direct chat: both people see every file; only the sender can delete", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const c = await makeUser("manager", "Chitra");
    const first = await sendFiles(a, String(b.id), "Two files", [
      textFile("notes.txt", "12345"),
      textFile("pic.png"),
    ]);
    const second = await sendFiles(b, String(a.id), "", [textFile("reply.pdf", "abc")]);
    // A file in another conversation never shows up here.
    await sendFiles(a, String(c.id), "", [textFile("other.txt")]);

    const forA = (await client(a).json("GET", `/api/chat/${b.id}/attachments`)).attachments;
    expect(forA.map((f: { name: string }) => f.name)).toEqual(["reply.pdf", "pic.png", "notes.txt"]);
    expect(forA[0]).toEqual({
      id: second.attachments[0].id,
      name: "reply.pdf",
      size: 3,
      image: false,
      removed: false,
      messageId: second.id,
      senderId: b.id,
      senderName: "Bala",
      sentAt: second.sentAt,
      canDelete: false,
    });
    expect(forA.map((f: { canDelete: boolean }) => f.canDelete)).toEqual([false, true, true]);
    const forB = (await client(b).json("GET", `/api/chat/${a.id}/attachments`)).attachments;
    expect(forB.map((f: { canDelete: boolean }) => f.canDelete)).toEqual([true, false, false]);
    expect((await client(a).get(`/api/chat/${a.id}/attachments`)).status).toBe(404);

    const notes = first.attachments[0];
    const [row] = await db.select().from(chatAttachments).orderBy(chatAttachments.id);
    // Not the sender, and someone outside the conversation.
    const refused = await client(b).delete(`/api/chat/attachments/${notes.id}`);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.message).toBe("Only the person who sent this file can delete it.");
    expect((await client(c).delete(`/api/chat/attachments/${notes.id}`)).status).toBe(404);
    expect(storage.exists(attachmentKey(row!.storedName))).toBe(true);

    const removed = await client(a).json("DELETE", `/api/chat/attachments/${notes.id}`);
    expect(removed.message.id).toBe(first.id);
    expect(removed.message.attachments.map((f: { removed: boolean }) => f.removed)).toEqual([true, false]);
    await Bun.sleep(50);
    expect(storage.exists(attachmentKey(row!.storedName))).toBe(false);

    // Gone from the list and the download; the message keeps a marker in its place.
    const after = (await client(b).json("GET", `/api/chat/${a.id}/attachments`)).attachments;
    expect(after.map((f: { name: string }) => f.name)).toEqual(["reply.pdf", "pic.png"]);
    expect((await client(a).get(`/api/chat/attachments/${notes.id}`)).status).toBe(404);
    const history = await client(b).json("GET", `/api/chat/${a.id}/messages`);
    expect(history.messages[0].body).toBe("Two files");
    expect(history.messages[0].attachments).toEqual([
      { id: notes.id, name: "notes.txt", size: 5, image: false, removed: true },
      { id: first.attachments[1].id, name: "pic.png", size: 5, image: true, removed: false },
    ]);
    // Deleting twice, or something that never existed, is a 404.
    expect((await client(a).delete(`/api/chat/attachments/${notes.id}`)).status).toBe(404);
    expect((await client(a).delete("/api/chat/attachments/99999")).status).toBe(404);
    const [kept] = await db.select().from(chatAttachments).orderBy(chatAttachments.id);
    expect(kept).toMatchObject({ removedBy: a.id, removedAt: expect.any(Date) });
  });

  test("group: the sender and admins can delete; other members and outsiders cannot", async () => {
    const admin = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const c = await makeUser("telecaller", "Chitra");
    const outsider = await makeUser("manager", "Dev");
    const group = await newGroup(admin, "Team", [b, c]);
    const path = `groups/${group.id}`;
    const fromB = await sendFiles(b, path, "", [textFile("b1.txt"), textFile("b2.txt")]);
    const fromAdmin = await sendFiles(admin, path, "", [textFile("a.txt")]);

    const list = (who: TestUser) => client(who).json("GET", `/api/chat/groups/${group.id}/attachments`);
    expect((await list(admin)).attachments.map((f: { canDelete: boolean }) => f.canDelete)).toEqual([
      true,
      true,
      true,
    ]);
    expect((await list(b)).attachments.map((f: { canDelete: boolean }) => f.canDelete)).toEqual([
      false,
      true,
      true,
    ]);
    expect((await list(c)).attachments.every((f: { canDelete: boolean }) => !f.canDelete)).toBe(true);
    expect((await client(outsider).get(`/api/chat/groups/${group.id}/attachments`)).status).toBe(404);

    const [b1, b2] = fromB.attachments;
    const refused = await client(c).delete(`/api/chat/attachments/${b1.id}`);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.message).toBe(
      "Only the person who sent this file or a group admin can delete it.",
    );
    expect((await client(outsider).delete(`/api/chat/attachments/${b1.id}`)).status).toBe(404);
    expect((await client(b).delete(`/api/chat/attachments/${fromAdmin.attachments[0].id}`)).status).toBe(403);

    expect((await client(admin).delete(`/api/chat/attachments/${b1.id}`)).status).toBe(200); // admin
    expect((await client(b).delete(`/api/chat/attachments/${b2.id}`)).status).toBe(200); // sender
    expect((await list(c)).attachments.map((f: { name: string }) => f.name)).toEqual(["a.txt"]);

    // A message left with nothing but removed files is still there, marked.
    const history = await client(c).json("GET", `/api/chat/groups/${group.id}/messages`);
    expect(history.messages[0]).toMatchObject({ id: fromB.id, body: "" });
    expect(history.messages[0].attachments.map((f: { removed: boolean }) => f.removed)).toEqual([true, true]);

    // Someone who left the group can no longer delete what they sent.
    await client(admin).json("DELETE", `/api/chat/groups/${group.id}/members/${admin.id}`);
    expect((await client(admin).delete(`/api/chat/attachments/${fromAdmin.attachments[0].id}`)).status).toBe(
      404,
    );
  });
});

describe("group admins", () => {
  test("an admin can make and dismiss admins; the group always keeps one", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const c = await makeUser("telecaller", "Chitra");
    const outsider = await makeUser("manager", "Dev");
    const group = await newGroup(a, "Team", [b, c]);
    const set = (who: TestUser, userId: number, isAdmin: unknown) =>
      client(who).patch(`/api/chat/groups/${group.id}/members/${userId}`, { isAdmin });
    const admins = async () =>
      (await client(c).json("GET", `/api/chat/groups/${group.id}`)).group.members
        .filter((m: { isAdmin: boolean }) => m.isAdmin)
        .map((m: { name: string }) => m.name);

    // Members who are not admins, and people outside, cannot change anything.
    expect((await set(b, c.id, true)).status).toBe(403);
    expect((await set(b, b.id, true)).status).toBe(403);
    expect((await set(outsider, b.id, true)).status).toBe(404);
    expect((await set(a, outsider.id, true)).status).toBe(404);
    expect((await set(a, b.id, "yes")).status).toBe(400);

    // The only admin cannot step down.
    const last = await set(a, a.id, false);
    expect(last.status).toBe(400);
    expect((await last.json()).error.message).toBe(
      "A group needs at least one admin. Make someone else an admin first.",
    );

    const promoted = await set(a, b.id, true);
    expect(promoted.status).toBe(200);
    expect((await promoted.json()).group.members.find((m: { id: number }) => m.id === b.id).isAdmin).toBe(
      true,
    );
    expect(await admins()).toEqual(["Asha", "Bala"]);
    // The new admin has admin powers, including dismissing the first one.
    expect((await client(b).patch(`/api/chat/groups/${group.id}`, { name: "Renamed" })).status).toBe(200);
    expect((await set(b, a.id, false)).status).toBe(200);
    expect(await admins()).toEqual(["Bala"]);
    expect((await set(a, c.id, true)).status).toBe(403);
    // Setting what is already so changes nothing.
    expect((await set(b, b.id, true)).status).toBe(200);
    expect(await admins()).toEqual(["Bala"]);
  });
});
