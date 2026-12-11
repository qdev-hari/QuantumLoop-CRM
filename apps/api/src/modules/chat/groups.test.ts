import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "../../db/client";
import { chatAttachments, chatMessages } from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { attachmentKey, CHAT_FILE_MAX_BYTES } from "./service";

beforeEach(resetDb);

const newGroup = async (owner: TestUser, name: string, members: TestUser[]) =>
  (await client(owner).json("POST", "/api/chat/groups", { name, memberIds: members.map((m) => m.id) })).group;

const say = (from: TestUser, groupId: number, body: string, clientId: string = crypto.randomUUID()) =>
  client(from).post(`/api/chat/groups/${groupId}/messages`, { body, clientId });

function form(body: string, files: File[], clientId: string = crypto.randomUUID()) {
  const data = new FormData();
  data.set("body", body);
  data.set("clientId", clientId);
  for (const f of files) data.append("files", f);
  return data;
}

const textFile = (name: string, text = "hello") => new File([text], name, { type: "text/plain" });

describe("groups", () => {
  test("create, list and read: members only", async () => {
    const a = await makeUser("manager", "Asha");
    const b = await makeUser("telecaller", "Bala");
    const c = await makeUser("telecaller", "Chitra");
    const outsider = await makeUser("field_sales", "Dev");

    const group = await newGroup(a, "  Sales   team ", [b, c, a]);
    expect(group.name).toBe("Sales team");
    expect(group.canManage).toBe(true);
    expect(group.members.map((m: { name: string }) => m.name)).toEqual(["Asha", "Bala", "Chitra"]);
    expect(group.members[0].isAdmin).toBe(true);

    expect((await say(a, group.id, "Hello all")).status).toBe(200);
    expect((await say(b, group.id, "Hi Asha")).status).toBe(200);

    const forC = await client(c).json("GET", "/api/chat/contacts");
    expect(forC.groups).toHaveLength(1);
    expect(forC.groups[0]).toMatchObject({
      name: "Sales team",
      memberCount: 3,
      preview: "Hi Asha",
      lastSenderName: "Bala",
      unread: 2,
    });
    // The sender's own message is not unread for them.
    expect((await client(b).json("GET", "/api/chat/contacts")).groups[0].unread).toBe(1);
    expect((await client(c).json("GET", "/api/live/state")).chat).toBe(2);

    const history = await client(c).json("GET", `/api/chat/groups/${group.id}/messages`);
    expect(history.messages.map((m: { body: string }) => m.body)).toEqual(["Hello all", "Hi Asha"]);
    expect(history.messages[0]).toMatchObject({ groupId: group.id, recipientId: null, senderId: a.id });
    expect(history.readThrough).toBe(0);
    expect(history.group.canManage).toBe(false);

    const read = await client(c).json("POST", `/api/chat/groups/${group.id}/read`, {
      through: history.messages[1].id,
    });
    expect(read.marked).toBe(1);
    expect((await client(c).json("GET", "/api/chat/contacts")).groups[0].unread).toBe(0);
    expect((await client(c).json("GET", "/api/live/state")).chat).toBe(0);

    // Someone outside the group sees none of it.
    expect((await client(outsider).json("GET", "/api/chat/contacts")).groups).toHaveLength(0);
    expect((await client(outsider).get(`/api/chat/groups/${group.id}`)).status).toBe(404);
    expect((await client(outsider).get(`/api/chat/groups/${group.id}/messages`)).status).toBe(404);
    expect((await say(outsider, group.id, "Let me in")).status).toBe(404);
    expect((await client(outsider).post(`/api/chat/groups/${group.id}/read`, { through: 1 })).status).toBe(
      404,
    );
    // Group messages never leak into a direct conversation.
    expect((await client(b).json("GET", `/api/chat/${a.id}/messages`)).messages).toHaveLength(0);
  });

  test("validation: name and members", async () => {
    const a = await makeUser("manager");
    const b = await makeUser("telecaller");
    const post = (body: Record<string, unknown>) => client(a).post("/api/chat/groups", body);
    expect((await post({ name: "  ", memberIds: [b.id] })).status).toBe(400);
    expect((await post({ name: "x".repeat(81), memberIds: [b.id] })).status).toBe(400);
    expect((await post({ name: "Just me", memberIds: [a.id] })).status).toBe(400);
    expect((await post({ name: "Ghosts", memberIds: [99999] })).status).toBe(400);
    expect((await post({ name: "Fine", memberIds: [b.id, 99999] })).status).toBe(200);
  });

  test("admins rename, add and remove; members can only leave", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const c = await makeUser("telecaller", "Chitra");
    const d = await makeUser("telecaller", "Dev");
    const group = await newGroup(a, "Team", [b]);
    await say(a, group.id, "Before Chitra joined");

    // Being a manager in the CRM does not make you a group admin.
    expect((await client(b).patch(`/api/chat/groups/${group.id}`, { name: "Mine" })).status).toBe(403);
    expect((await client(b).post(`/api/chat/groups/${group.id}/members`, { userIds: [c.id] })).status).toBe(
      403,
    );
    expect((await client(b).delete(`/api/chat/groups/${group.id}/members/${a.id}`)).status).toBe(403);
    expect((await client(b).delete(`/api/chat/groups/${group.id}`)).status).toBe(403);

    const renamed = await client(a).json("PATCH", `/api/chat/groups/${group.id}`, { name: "Field team" });
    expect(renamed.group.name).toBe("Field team");
    const grown = await client(a).json("POST", `/api/chat/groups/${group.id}/members`, {
      userIds: [c.id, d.id, b.id],
    });
    expect(grown.group.members).toHaveLength(4);
    expect((await client(a).post(`/api/chat/groups/${group.id}/members`, { userIds: [c.id] })).status).toBe(
      400,
    );
    // A new member can read the earlier messages, but they are not counted as unread.
    const forC = await client(c).json("GET", `/api/chat/groups/${group.id}/messages`);
    expect(forC.messages).toHaveLength(1);
    expect((await client(c).json("GET", "/api/chat/contacts")).groups[0].unread).toBe(0);

    await client(a).json("DELETE", `/api/chat/groups/${group.id}/members/${d.id}`);
    expect((await client(d).get(`/api/chat/groups/${group.id}/messages`)).status).toBe(404);
    expect((await client(a).delete(`/api/chat/groups/${group.id}/members/${d.id}`)).status).toBe(404);

    // The admin leaves: the longest-standing member takes over.
    await client(a).json("DELETE", `/api/chat/groups/${group.id}/members/${a.id}`);
    expect((await client(a).get(`/api/chat/groups/${group.id}`)).status).toBe(404);
    const after = await client(b).json("GET", `/api/chat/groups/${group.id}`);
    expect(after.group.canManage).toBe(true);
    expect(after.group.members.map((m: { name: string }) => m.name)).toEqual(["Bala", "Chitra"]);

    // The last people out take the group with them.
    await client(c).json("DELETE", `/api/chat/groups/${group.id}/members/${c.id}`);
    const last = await client(b).json("DELETE", `/api/chat/groups/${group.id}/members/${b.id}`);
    expect(last.deleted).toBe(true);
    expect(await db.select().from(chatMessages)).toHaveLength(0);
  });

  test("the same client id cannot be reused across conversations", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const group = await newGroup(a, "Team", [b]);
    const id = crypto.randomUUID();
    expect((await say(a, group.id, "Hello", id)).status).toBe(200);
    const again = await say(a, group.id, "Hello", id);
    expect((await again.json()).duplicate).toBe(true);
    expect((await client(a).post(`/api/chat/${b.id}/messages`, { body: "Hello", clientId: id })).status).toBe(
      409,
    );
    expect(await db.select().from(chatMessages)).toHaveLength(1);
  });
});

describe("attachments", () => {
  test("files travel with a message and only its readers can download them", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const c = await makeUser("manager", "Chitra");
    const res = await client(a).post(
      `/api/chat/${b.id}/files`,
      form("  See attached ", [
        textFile("notes.txt", "meeting notes"),
        textFile("..\\evil/photo.PNG", "png"),
      ]),
    );
    expect(res.status).toBe(200);
    const { message } = await res.json();
    expect(message.body).toBe("See attached");
    expect(message.attachments).toEqual([
      { id: expect.any(Number), name: "notes.txt", size: 13, image: false, removed: false },
      { id: expect.any(Number), name: "photo.PNG", size: 3, image: true, removed: false },
    ]);

    const history = await client(b).json("GET", `/api/chat/${a.id}/messages`);
    expect(history.messages[0].attachments).toHaveLength(2);

    const [notes, photo] = message.attachments;
    const download = await client(b).get(`/api/chat/attachments/${notes.id}`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("meeting notes");
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toStartWith('attachment; filename="notes.txt"');
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    const inline = await client(a).get(`/api/chat/attachments/${photo.id}`);
    expect(inline.headers.get("content-type")).toBe("image/png");
    expect(inline.headers.get("content-disposition")).toStartWith("inline;");

    expect((await client(c).get(`/api/chat/attachments/${notes.id}`)).status).toBe(404);
    expect((await client(a).get("/api/chat/attachments/99999")).status).toBe(404);
  });

  test("a file needs no text; the preview says so", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const res = await client(a).post(`/api/chat/${b.id}/files`, form("", [textFile("a.pdf")]));
    expect(res.status).toBe(200);
    expect((await res.json()).message.body).toBe("");
    const contacts = (await client(b).json("GET", "/api/chat/contacts")).contacts;
    expect(contacts[0].preview).toBe("Sent an attachment");
    // Still no empty message without a file.
    expect((await client(a).post(`/api/chat/${b.id}/files`, form("  ", []))).status).toBe(400);
  });

  test("limits: 10 MB a file, five files, no programs, nothing left on disk when refused", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const post = (files: File[]) => client(a).post(`/api/chat/${b.id}/files`, form("x", files));

    const exact = new File([new Uint8Array(CHAT_FILE_MAX_BYTES)], "exact.bin");
    expect((await post([exact])).status).toBe(200);

    const big = await post([
      textFile("ok.txt"),
      new File([new Uint8Array(CHAT_FILE_MAX_BYTES + 1)], "big.bin"),
    ]);
    expect(big.status).toBe(400);
    expect((await big.json()).error.message).toBe("big.bin: files can be up to 10 MB.");

    const program = await post([textFile("setup.EXE")]);
    expect(program.status).toBe(400);
    expect((await program.json()).error.message).toBe("setup.EXE: this file type cannot be sent.");
    expect((await post([new File([], "empty.txt")])).status).toBe(400);
    expect((await post(Array.from({ length: 6 }, (_, i) => textFile(`f${i}.txt`)))).status).toBe(400);
    expect((await post(Array.from({ length: 5 }, (_, i) => textFile(`f${i}.txt`)))).status).toBe(200);

    const rows = await db.select().from(chatAttachments);
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(storage.exists(attachmentKey(row.storedName))).toBe(true);
    expect(rows.every((r) => /^[0-9a-f]{32}(\.[a-z0-9]+)?$/.test(r.storedName))).toBe(true);
  });

  test("a retry stores the message and its files once", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const id = crypto.randomUUID();
    const first = await client(a).post(`/api/chat/${b.id}/files`, form("Report", [textFile("r.txt")], id));
    const one = await first.json();
    const again = await client(a).post(`/api/chat/${b.id}/files`, form("Report", [textFile("r.txt")], id));
    const two = await again.json();
    expect(two.duplicate).toBe(true);
    expect(two.message.attachments).toEqual(one.message.attachments);
    expect(await db.select().from(chatAttachments)).toHaveLength(1);
  });

  test("group files: members only, and deleting the group removes them", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const c = await makeUser("manager");
    const group = await newGroup(a, "Team", [b]);
    const res = await client(a).post(`/api/chat/groups/${group.id}/files`, form("", [textFile("plan.txt")]));
    expect(res.status).toBe(200);
    const file = (await res.json()).message.attachments[0];
    expect((await client(b).get(`/api/chat/attachments/${file.id}`)).status).toBe(200);
    expect((await client(c).get(`/api/chat/attachments/${file.id}`)).status).toBe(404);
    expect((await client(c).post(`/api/chat/groups/${group.id}/files`, form("x", []))).status).toBe(404);

    const [row] = await db.select().from(chatAttachments);
    await client(a).json("DELETE", `/api/chat/groups/${group.id}`);
    expect(await db.select().from(chatAttachments)).toHaveLength(0);
    await Bun.sleep(50);
    expect(storage.exists(attachmentKey(row!.storedName))).toBe(false);
    expect((await client(b).get(`/api/chat/attachments/${file.id}`)).status).toBe(404);
  });
});
