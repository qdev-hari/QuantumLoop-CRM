import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "../../db/client";
import { chatMessages } from "../../db/schema";
import { client, makeUser, resetDb } from "../../test/helpers";
import { normaliseClientId } from "./service";

beforeEach(resetDb);

const send = (
  from: Awaited<ReturnType<typeof makeUser>>,
  to: number,
  body: string,
  clientId: string = crypto.randomUUID(),
) => client(from).post(`/api/chat/${to}/messages`, { body, clientId });

describe("client ids", () => {
  test("normalised like Python's uuid.hex", () => {
    expect(normaliseClientId("6F1C3A2E-0B7D-4C1A-9E2F-1234567890AB")).toBe(
      "6f1c3a2e0b7d4c1a9e2f1234567890ab",
    );
    expect(normaliseClientId("{6f1c3a2e0b7d4c1a9e2f1234567890ab}")).toBe("6f1c3a2e0b7d4c1a9e2f1234567890ab");
    expect(normaliseClientId("urn:uuid:6f1c3a2e-0b7d-4c1a-9e2f-1234567890ab")).toBe(
      "6f1c3a2e0b7d4c1a9e2f1234567890ab",
    );
    expect(normaliseClientId("not-a-uuid")).toBeNull();
    expect(normaliseClientId(42)).toBeNull();
  });
});

describe("sending", () => {
  test("the same client id twice stores one message", async () => {
    const a = await makeUser("telecaller", "Asha");
    const b = await makeUser("manager", "Bala");
    const id = crypto.randomUUID();
    const first = await send(a, b.id, "  Hello there  ", id);
    expect(first.status).toBe(200);
    const one = await first.json();
    expect(one.message.body).toBe("Hello there");
    expect(one.message.clientId).toBe(id.replace(/-/g, ""));
    expect(one.nextClientId).toMatch(/^[0-9a-f]{32}$/);
    const again = await send(a, b.id, "Hello there", id.toUpperCase());
    expect(again.status).toBe(200);
    expect((await again.json()).message.id).toBe(one.message.id);
    const rows = await db.select().from(chatMessages);
    expect(rows).toHaveLength(1);
  });

  test("a retry with different text or recipient is a 409 with a fresh id", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const c = await makeUser("manager");
    const id = crypto.randomUUID();
    await send(a, b.id, "First", id);
    const edited = await send(a, b.id, "Edited", id);
    expect(edited.status).toBe(409);
    const err = (await edited.json()).error;
    expect(err.code).toBe("conflict");
    expect(err.nextClientId).toMatch(/^[0-9a-f]{32}$/);
    expect((await send(a, c.id, "First", id)).status).toBe(409);
    expect(await db.select().from(chatMessages)).toHaveLength(1);
  });

  test("validation: body length, client id, yourself, unknown people", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const empty = await send(a, b.id, "   ");
    expect(empty.status).toBe(400);
    expect((await empty.json()).error.message).toBe("Enter a message of up to 4,000 characters.");
    expect((await send(a, b.id, "x".repeat(4001))).status).toBe(400);
    expect((await send(a, b.id, "x".repeat(4000))).status).toBe(200);
    expect((await send(a, b.id, "Hi", "nope")).status).toBe(400);
    expect((await send(a, a.id, "Me")).status).toBe(404);
    expect((await send(a, 99999, "Ghost")).status).toBe(404);
    expect((await client(a).get(`/api/chat/${a.id}/messages`)).status).toBe(404);
  });
});

describe("history and reading", () => {
  test("pages of 50, ascending, with more flags", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    await db.insert(chatMessages).values(
      Array.from({ length: 120 }, (_, i) => ({
        senderId: i % 2 ? a.id : b.id,
        recipientId: i % 2 ? b.id : a.id,
        body: `m${i}`,
        clientId: crypto.randomUUID().replace(/-/g, ""),
      })),
    );
    const latest = await client(a).json("GET", `/api/chat/${b.id}/messages`);
    expect(latest.messages).toHaveLength(50);
    expect(latest.more).toBe(true);
    expect(latest.messages[0].body).toBe("m70");
    expect(latest.messages[49].body).toBe("m119");
    expect(latest.peer.id).toBe(b.id);
    const older = await client(a).json("GET", `/api/chat/${b.id}/messages?before=${latest.messages[0].id}`);
    expect(older.messages.map((m: { body: string }) => m.body).slice(0, 2)).toEqual(["m20", "m21"]);
    expect(older.more).toBe(true);
    const oldest = await client(a).json("GET", `/api/chat/${b.id}/messages?before=${older.messages[0].id}`);
    expect(oldest.messages).toHaveLength(20);
    expect(oldest.more).toBe(false);
    const newer = await client(a).json("GET", `/api/chat/${b.id}/messages?after=${older.messages[49].id}`);
    expect(newer.messages[0].body).toBe("m70");
    expect(newer.more).toBe(false);
    // A third person sees nothing of it.
    const c = await makeUser("telecaller");
    expect((await client(c).json("GET", `/api/chat/${b.id}/messages`)).messages).toHaveLength(0);
  });

  test("read marks only the peer's messages up to the id", async () => {
    const a = await makeUser("telecaller");
    const b = await makeUser("manager");
    const c = await makeUser("manager");
    const m1 = (await (await send(b, a.id, "one")).json()).message;
    const m2 = (await (await send(b, a.id, "two")).json()).message;
    await send(c, a.id, "from c");
    await send(a, b.id, "mine");
    let contacts = (await client(a).json("GET", "/api/chat/contacts")).contacts;
    expect(contacts.find((x: { id: number }) => x.id === b.id).unread).toBe(2);

    const r = await client(a).json("POST", `/api/chat/${b.id}/read`, { through: m1.id });
    expect(r.marked).toBe(1);
    contacts = (await client(a).json("GET", "/api/chat/contacts")).contacts;
    expect(contacts.find((x: { id: number }) => x.id === b.id).unread).toBe(1);
    expect(contacts.find((x: { id: number }) => x.id === c.id).unread).toBe(1);
    await client(a).json("POST", `/api/chat/${b.id}/read`, { through: m2.id });
    const state = await client(a).json("GET", "/api/live/state");
    expect(state.chat).toBe(1); // only c's message is left
    // The sender sees the receipt.
    const seen = await client(b).json("GET", `/api/chat/${a.id}/messages`);
    expect(
      seen.messages
        .filter((m: { senderId: number; isRead: boolean }) => m.senderId === b.id)
        .every((m: { isRead: boolean }) => m.isRead),
    ).toBe(true);

    expect((await client(a).post(`/api/chat/${b.id}/read`, {})).status).toBe(400);
    expect((await client(a).post(`/api/chat/99999/read`, { through: 1 })).status).toBe(404);
    expect((await client(a).post(`/api/chat/${a.id}/read`, { through: 1 })).status).toBe(404);
  });

  test("contacts: most recent conversation first, then by name ignoring case", async () => {
    const me = await makeUser("telecaller", "Me");
    const zed = await makeUser("manager", "zed");
    const amy = await makeUser("manager", "Amy");
    const bob = await makeUser("telecaller", "bob");
    const cat = await makeUser("telecaller", "Cat");
    await send(me, zed.id, "old");
    await send(cat, me.id, `${"long ".repeat(40)}end`);
    const contacts = (await client(me).json("GET", "/api/chat/contacts")).contacts;
    expect(contacts.map((x: { name: string }) => x.name)).toEqual(["Cat", "zed", "Amy", "bob"]);
    expect(contacts[0].preview).toHaveLength(100);
    expect(contacts[0].lastSenderId).toBe(cat.id);
    expect(contacts[0].unread).toBe(1);
    expect(contacts[1].lastSenderId).toBe(me.id);
    expect(contacts[1].unread).toBe(0);
    expect(contacts[2].preview).toBeNull();
    expect(contacts.some((x: { id: number }) => x.id === me.id)).toBe(false);
    void amy;
    void bob;
    const stored = await db.select().from(chatMessages).where(eq(chatMessages.senderId, cat.id));
    expect(stored).toHaveLength(1);
  });
});
