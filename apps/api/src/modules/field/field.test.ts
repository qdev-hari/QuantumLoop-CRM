import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { istToDate, todayIst } from "@crm/shared/time";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db/client";
import {
  activityLogs,
  companies,
  contacts,
  fieldVisitPhotos,
  fieldVisits,
  fieldWorkSessions,
  leadActivities,
  leads,
} from "../../db/schema";
import { storage } from "../../lib/storage";
import { client, makeUser, resetDb, type TestUser } from "../../test/helpers";
import { clock, reconcileFieldSessions } from "./sessions";

// A real 20x20 grey JPEG (made with Pillow).
const JPEG = Uint8Array.from(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAUABQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCaiiigAooooAKKKKACiiigD//Z",
    "base64",
  ),
);

const TODAY = todayIst();
const at = (time: string) => () => istToDate(TODAY, time);
const realNow = clock.now;

beforeEach(async () => {
  await resetDb();
  clock.now = at("10:00:00");
});
afterEach(() => {
  clock.now = realNow;
});

async function addLead(user: TestUser, extra: Record<string, unknown> = {}) {
  return client(user).json<{ id: number }>("POST", "/api/leads", {
    companyName: "Acme Traders",
    contactName: "Ravi Kumar",
    phone: "9876543210",
    email: "ravi@example.com",
    designation: "Owner",
    ...extra,
  });
}

async function startDay(user: TestUser) {
  return client(user).json("POST", "/api/field/sessions");
}

async function createVisit(user: TestUser, body: Record<string, unknown>) {
  return client(user).json<{ id: number }>("POST", "/api/field/visits", {
    locationAddress: "12 MG Road",
    purpose: "Demo",
    ...body,
  });
}

function completion(
  fields: Record<string, string> = {},
  photos: { office?: Uint8Array<ArrayBuffer>; card?: Uint8Array<ArrayBuffer> } = { office: JPEG, card: JPEG },
) {
  const form = new FormData();
  const base = {
    contact_name: "Ravi Kumar",
    contact_designation: "",
    contact_phone: "",
    contact_email: "",
    people_met: "Ravi",
    discussion: "Talked about a new website",
    outcome: "Interested",
    next_action: "Send proposal",
    follow_up_date: "",
    ...fields,
  };
  for (const [k, val] of Object.entries(base)) form.append(k, val);
  if (photos.office)
    form.append("office_photo", new Blob([photos.office], { type: "image/jpeg" }), "office.jpg");
  if (photos.card) form.append("card_photo", new Blob([photos.card], { type: "image/jpeg" }), "card.jpg");
  return form;
}

describe("work sessions (SPEC 8.2)", () => {
  test("start, one per day, end refused while checked in, end logs", async () => {
    const exec = await makeUser("field_sales", "Esha Exec");
    const manager = await makeUser("manager");
    expect((await client(manager).post("/api/field/sessions")).status).toBe(403);

    await startDay(exec);
    const again = await client(exec).post("/api/field/sessions");
    expect(again.status).toBe(409);
    expect((await again.json()).error.message).toBe("Today's field-work session has already been started.");

    const list = await client(exec).json("GET", "/api/field/visits");
    expect(list.sessionToday.status).toBe("active");

    const lead = await addLead(exec);
    const visit = await createVisit(exec, { leadId: lead.id });
    await client(exec).json("POST", `/api/field/visits/${visit.id}/check-in`, { locationStatus: "denied" });

    const blocked = await client(exec).post("/api/field/sessions/current/end");
    expect(blocked.status).toBe(409);
    const body = await blocked.json();
    expect(body.error.message).toBe("Complete your checked-in visit before ending field work.");
    expect(body.error.visitId).toBe(visit.id);

    await client(exec).json("POST", `/api/field/visits/${visit.id}/complete`, completion());
    clock.now = at("17:00:00");
    await client(exec).json("POST", "/api/field/sessions/current/end");
    const [s] = await db.select().from(fieldWorkSessions);
    expect(s!.status).toBe("closed");
    expect(s!.endSource).toBe("executive");
    // Closed early still blocks a second start that day (K3).
    expect((await client(exec).post("/api/field/sessions")).status).toBe(409);
    const logs = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.entityType, "field_session"))
      .orderBy(asc(activityLogs.id));
    expect(logs.map((l) => [l.action, l.entityLabel, l.details])).toEqual([
      ["Field Work Started", "Esha Exec", TODAY],
      ["Field Work Ended", "Esha Exec", TODAY],
    ]);
    expect(logs[0]!.entityId).toBeNull();
    expect(logs[1]!.entityId).toBe(s!.id);
  });

  test("refused at or after 18:30 IST; auto-closed at 18:30", async () => {
    const late = await makeUser("field_sales");
    clock.now = at("18:30:00");
    const res = await client(late).post("/api/field/sessions");
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe(
      "A field-work session cannot be started after the 6:30 p.m. automatic close time.",
    );

    clock.now = at("18:29:00");
    const exec = await makeUser("field_sales");
    await startDay(exec);
    clock.now = at("18:31:00");
    await reconcileFieldSessions(true);
    const [s] = await db.select().from(fieldWorkSessions).where(eq(fieldWorkSessions.userId, exec.id));
    expect(s!.status).toBe("closed");
    expect(s!.endSource).toBe("system_assumed");
    expect(s!.endedAt!.getTime()).toBe(istToDate(TODAY, "18:30:00").getTime());
    expect((await client(exec).post("/api/field/sessions/current/end")).status).toBe(409);
  });
});

describe("visits", () => {
  test("creation rules and event detail (SPEC 8.3)", async () => {
    const manager = await makeUser("manager");
    const exec = await makeUser("field_sales");
    const tele = await makeUser("telecaller");
    const lead = await addLead(tele);

    expect(
      (await client(tele).post("/api/field/visits", { leadId: lead.id, locationAddress: "x", purpose: "y" }))
        .status,
    ).toBe(403);
    // Manager must pick a field sales executive.
    expect(
      (
        await client(manager).post("/api/field/visits", {
          leadId: lead.id,
          locationAddress: "x",
          purpose: "y",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await client(manager).post("/api/field/visits", {
          assignedTo: tele.id,
          leadId: lead.id,
          locationAddress: "x",
          purpose: "y",
        })
      ).status,
    ).toBe(400);
    // Address and purpose required; lead or company required.
    expect(
      (
        await client(manager).post("/api/field/visits", {
          assignedTo: exec.id,
          leadId: lead.id,
          purpose: "y",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await client(manager).post("/api/field/visits", {
          assignedTo: exec.id,
          locationAddress: "x",
          purpose: "y",
        })
      ).status,
    ).toBe(400);

    const v = await createVisit(manager, {
      assignedTo: exec.id,
      leadId: lead.id,
      scheduledDate: "2026-12-01",
      scheduledTime: "11:15",
    });
    const [row] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, v.id));
    const [l] = await db.select().from(leads).where(eq(leads.id, lead.id));
    expect(row!.companyId).toBe(l!.companyId); // the lead's company wins
    expect(row!.origin).toBe("manager_assigned");
    expect(row!.status).toBe("scheduled");
    const ev = await db
      .select()
      .from(leadActivities)
      .where(and(eq(leadActivities.leadId, lead.id), eq(leadActivities.event, "Field Visit Created")));
    expect(ev[0]!.detail).toBe("Manager Assigned · 2026-12-01 11:15");
    const acts = await db.select().from(activityLogs).where(eq(activityLogs.action, "Field Visit Created"));
    expect(acts.map((a) => a.entityType).sort()).toEqual(["company", "field_visit"]);
    expect(acts.find((a) => a.entityType === "field_visit")!.entityLabel).toBe("Acme Traders");

    // Field sales need an active session; defaults are today and now (IST).
    const noSession = await client(exec).post("/api/field/visits", {
      companyId: row!.companyId,
      locationAddress: "x",
      purpose: "y",
    });
    expect(noSession.status).toBe(409);
    await startDay(exec);
    const own = await createVisit(exec, { companyId: row!.companyId });
    const [ownRow] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, own.id));
    expect(ownRow!.origin).toBe("executive_initiated");
    expect(ownRow!.assignedTo).toBe(exec.id);
    expect(ownRow!.scheduledDate).toBe(TODAY);
    expect(ownRow!.scheduledTime).toBe("10:00");
  });

  test("S7: a field sales executive cannot create a visit on a lead they cannot see", async () => {
    const tele = await makeUser("telecaller");
    const exec = await makeUser("field_sales");
    const lead = await addLead(tele);
    await startDay(exec);
    const res = await client(exec).post("/api/field/visits", {
      leadId: lead.id,
      locationAddress: "x",
      purpose: "y",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("The selected lead was not found.");
    expect((await client(exec).get(`/api/leads/${lead.id}`)).status).toBe(404);
    const opts = await client(exec).json("GET", "/api/field/options");
    expect(opts.leads).toHaveLength(0);
  });

  test("access: other field sales get 404, telecallers 403", async () => {
    const manager = await makeUser("manager");
    const exec = await makeUser("field_sales");
    const other = await makeUser("field_sales");
    const tele = await makeUser("telecaller");
    const lead = await addLead(manager);
    const v = await createVisit(manager, { assignedTo: exec.id, leadId: lead.id });
    expect((await client(exec).get(`/api/field/visits/${v.id}`)).status).toBe(200);
    expect((await client(manager).get(`/api/field/visits/${v.id}`)).status).toBe(200);
    expect((await client(other).get(`/api/field/visits/${v.id}`)).status).toBe(404);
    expect(
      (await client(other).post(`/api/field/visits/${v.id}/check-in`, { locationStatus: "denied" })).status,
    ).toBe(404);
    expect((await client(tele).get(`/api/field/visits/${v.id}`)).status).toBe(403);
    expect((await client(tele).get("/api/field/visits")).status).toBe(403);
    const otherList = await client(other).json("GET", "/api/field/visits");
    expect(otherList.items).toHaveLength(0);
    // Managers cannot check in (K4).
    expect(
      (await client(manager).post(`/api/field/visits/${v.id}/check-in`, { locationStatus: "denied" })).status,
    ).toBe(403);
  });

  test("state machine end to end, photos, lead side effects (C1) and review (C3)", async () => {
    const manager = await makeUser("manager");
    const exec = await makeUser("field_sales");
    const lead = await addLead(exec);
    await startDay(exec);
    const v = await createVisit(exec, { leadId: lead.id });

    // Completing before check-in is refused.
    expect((await client(exec).post(`/api/field/visits/${v.id}/complete`, completion())).status).toBe(409);

    // Check-in: captured with bad numbers becomes "error"; good numbers are kept.
    const ci = await client(exec).json("POST", `/api/field/visits/${v.id}/check-in`, {
      locationStatus: "captured",
      latitude: "12.9715987",
      longitude: "77.5945627",
      accuracy: "14.2",
    });
    expect(ci.locationStatus).toBe("captured");
    expect(
      (await client(exec).post(`/api/field/visits/${v.id}/check-in`, { locationStatus: "captured" })).status,
    ).toBe(409);
    let detail = await client(exec).json("GET", `/api/field/visits/${v.id}`);
    expect(detail.visit.status).toBe("checked_in");
    expect(detail.visit.checkinLat).toBeCloseTo(12.9715987, 6);
    expect(detail.can).toEqual({ checkin: false, complete: true, review: false });

    // Photo validation: non-JPEG refused; office photo required; card or a reason required.
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bad = await client(exec).post(
      `/api/field/visits/${v.id}/complete`,
      completion({}, { office: png }),
    );
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toBe("The captured evidence is not a valid JPEG image.");
    expect((await client(exec).post(`/api/field/visits/${v.id}/complete`, completion({}, {}))).status).toBe(
      400,
    );
    const noCard = await client(exec).post(
      `/api/field/visits/${v.id}/complete`,
      completion({}, { office: JPEG }),
    );
    expect((await noCard.json()).error.message).toBe(
      "Capture the visiting card, or choose a reason and enter an explanation.",
    );
    // C4: the outcome must be listed.
    expect(
      (await client(exec).post(`/api/field/visits/${v.id}/complete`, completion({ outcome: "Maybe" })))
        .status,
    ).toBe(400);
    expect(await db.select().from(fieldVisitPhotos)).toHaveLength(0);

    // Submit with office photo and a no-card reason; blank phone/email must not blank the lead (C1).
    const sub = await client(exec).json(
      "POST",
      `/api/field/visits/${v.id}/complete`,
      completion(
        {
          contact_designation: "Director",
          follow_up_date: "2026-12-05",
          no_card_reason: "Forgot to ask",
          no_card_explanation: "Rushed",
        },
        { office: JPEG },
      ),
    );
    expect(sub.photos).toBe(1);
    const [l] = await db.select().from(leads).where(eq(leads.id, lead.id));
    expect(l!.phone).toBe("9876543210");
    expect(l!.email).toBe("ravi@example.com");
    expect(l!.designation).toBe("Director");
    expect(l!.followUpDate).toBe("2026-12-05");
    expect(l!.stage).toBe("New");
    const [ct] = await db.select().from(contacts).where(eq(contacts.id, l!.contactId!));
    expect(ct!.phone).toBe("9876543210");
    expect(ct!.designation).toBe("Director");

    const photos = await db.select().from(fieldVisitPhotos);
    expect(photos).toHaveLength(1);
    const p = photos[0]!;
    expect(p.photoType).toBe("office");
    expect(p.storedName).toMatch(/^[0-9a-f]{32}\.(webp|jpg)$/);
    expect(storage.exists(`field_visit_photos/${p.storedName}`)).toBe(true);
    const stored = new Uint8Array(await storage.file(`field_visit_photos/${p.storedName}`).arrayBuffer());
    expect(p.byteSize).toBe(stored.length);
    expect(p.sha256).toBe(new Bun.CryptoHasher("sha256").update(stored).digest("hex"));

    // Photo download follows visit access.
    const img = await client(manager).get(`/api/field/photos/${p.id}`);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe(p.mimeType);
    const other = await makeUser("field_sales");
    expect((await client(other).get(`/api/field/photos/${p.id}`)).status).toBe(404);

    const ev = await db
      .select()
      .from(leadActivities)
      .where(and(eq(leadActivities.leadId, lead.id), eq(leadActivities.event, "Field Visit Submitted")));
    expect(ev[0]!.detail).toBe("Outcome: Interested · Next: Send proposal");

    // Review: comment needed to return; only managers; returns to needs_correction.
    expect((await client(exec).post(`/api/field/visits/${v.id}/review`, { action: "accept" })).status).toBe(
      403,
    );
    expect(
      (await client(manager).post(`/api/field/visits/${v.id}/review`, { action: "return" })).status,
    ).toBe(400);
    await client(manager).json("POST", `/api/field/visits/${v.id}/review`, {
      action: "return",
      comment: "Need the card",
    });
    detail = await client(exec).json("GET", `/api/field/visits/${v.id}`);
    expect(detail.visit.status).toBe("needs_correction");
    expect(detail.visit.reviewStatus).toBe("returned");
    expect(detail.can.complete).toBe(true);
    expect(
      (await client(manager).post(`/api/field/visits/${v.id}/review`, { action: "accept" })).status,
    ).toBe(409);

    // Resubmit with a card photo: reason cleared, photos accumulate.
    const firstCompleted = (await db.select().from(fieldVisits).where(eq(fieldVisits.id, v.id)))[0]!
      .completedAt;
    clock.now = at("12:00:00");
    await client(exec).json("POST", `/api/field/visits/${v.id}/complete`, completion({}, { card: JPEG }));
    const [after] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, v.id));
    expect(after!.status).toBe("review_pending");
    expect(after!.noCardReason).toBe("");
    expect(after!.completedAt!.getTime()).toBe(firstCompleted!.getTime());
    expect(await db.select().from(fieldVisitPhotos)).toHaveLength(2);

    // C3: a pending review on a visit whose status is not review_pending is refused.
    await db.update(fieldVisits).set({ status: "checked_in" }).where(eq(fieldVisits.id, v.id));
    expect(
      (await client(manager).post(`/api/field/visits/${v.id}/review`, { action: "accept" })).status,
    ).toBe(409);
    await db.update(fieldVisits).set({ status: "review_pending" }).where(eq(fieldVisits.id, v.id));
    await client(manager).json("POST", `/api/field/visits/${v.id}/review`, { action: "accept" });
    detail = await client(manager).json("GET", `/api/field/visits/${v.id}`);
    expect(detail.visit.status).toBe("completed");
    expect(detail.visit.reviewerName).toBe(manager.name);
    expect(detail.photos).toHaveLength(2);

    // List: counts ignore the status filter; photo counts included.
    const list = await client(manager).json("GET", "/api/field/visits?status=scheduled");
    expect(list.items).toHaveLength(0);
    expect(list.counts.completed).toBe(1);
    expect(list.totalAll).toBe(1);
    const all = await client(manager).json("GET", "/api/field/visits");
    expect(all.items[0].photoCount).toBe(2);
    expect(all.sessions[0].visitCount).toBe(1);
  });

  test("uploads over 20 MB are refused with 413; a JPEG over 8 MiB with 400", async () => {
    const exec = await makeUser("field_sales");
    const lead = await addLead(exec);
    await startDay(exec);
    const v = await createVisit(exec, { leadId: lead.id });
    await client(exec).json("POST", `/api/field/visits/${v.id}/check-in`, { locationStatus: "denied" });
    const big = new Uint8Array(21 * 1024 * 1024);
    big.set([0xff, 0xd8, 0xff]);
    const res = await client(exec).post(
      `/api/field/visits/${v.id}/complete`,
      completion({}, { office: big }),
    );
    expect(res.status).toBe(413);
    const nine = new Uint8Array(9 * 1024 * 1024);
    nine.set([0xff, 0xd8, 0xff]);
    const res2 = await client(exec).post(
      `/api/field/visits/${v.id}/complete`,
      completion({}, { office: nine, card: JPEG }),
    );
    expect(res2.status).toBe(400);
    expect((await res2.json()).error.message).toBe("The captured image is larger than 8 MB.");
  });

  test("C2: a visit left checked in when its session auto-closed can still be completed", async () => {
    const exec = await makeUser("field_sales");
    const lead = await addLead(exec);
    await startDay(exec);
    const v = await createVisit(exec, { leadId: lead.id });
    await client(exec).json("POST", `/api/field/visits/${v.id}/check-in`, {
      locationStatus: "unsupported",
      latitude: 1,
      longitude: 2,
      accuracy: 3,
    });
    const [checked] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, v.id));
    expect(checked!.checkinLat).toBeNull(); // no coordinates unless captured
    clock.now = at("19:00:00");
    await reconcileFieldSessions(true);
    await client(exec).json("POST", `/api/field/visits/${v.id}/complete`, completion());
    const [done] = await db.select().from(fieldVisits).where(eq(fieldVisits.id, v.id));
    expect(done!.status).toBe("review_pending");
  });

  test("no lead but a company: contact matched by name, or added", async () => {
    const manager = await makeUser("manager");
    const exec = await makeUser("field_sales");
    const [co] = await db.insert(companies).values({ name: "Solo Co" }).returning();
    await db
      .insert(contacts)
      .values({ companyId: co!.id, name: "Meera", phone: "111", email: "m@x.test", designation: "CEO" });
    await startDay(exec);
    const v1 = await createVisit(manager, { assignedTo: exec.id, companyId: co!.id });
    await client(exec).json("POST", `/api/field/visits/${v1.id}/check-in`, { locationStatus: "denied" });
    await client(exec).json(
      "POST",
      `/api/field/visits/${v1.id}/complete`,
      completion({ contact_name: "meera", contact_phone: "" }),
    );
    let cs = await db.select().from(contacts).where(eq(contacts.companyId, co!.id));
    expect(cs).toHaveLength(1);
    expect(cs[0]!.phone).toBe("111");
    expect(cs[0]!.designation).toBe("CEO");

    const v2 = await createVisit(manager, { assignedTo: exec.id, companyId: co!.id });
    await client(exec).json("POST", `/api/field/visits/${v2.id}/check-in`, { locationStatus: "denied" });
    await client(exec).json(
      "POST",
      `/api/field/visits/${v2.id}/complete`,
      completion({ contact_name: "Arjun", contact_phone: "222" }),
    );
    cs = await db.select().from(contacts).where(eq(contacts.companyId, co!.id));
    expect(cs).toHaveLength(2);
    expect(cs.find((c) => c.name === "Arjun")!.isPrimary).toBe(false);
  });
});
