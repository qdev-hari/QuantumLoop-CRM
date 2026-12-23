import { beforeEach, describe, expect, test } from "bun:test";
import { client, makeUser, resetDb } from "../../test/helpers";

beforeEach(resetDb);

async function addLead(user: Awaited<ReturnType<typeof makeUser>>, extra: Record<string, unknown> = {}) {
  return client(user).json("POST", "/api/leads", {
    companyName: "Acme Traders",
    contactName: "Ravi Kumar",
    phone: "9876543210",
    email: "ravi@example.com",
    ...extra,
  });
}

describe("lead visibility (SPEC 5.1)", () => {
  test("each role sees the right leads in list, detail and search", async () => {
    const manager = await makeUser("manager");
    const otherManager = await makeUser("manager");
    const tele = await makeUser("telecaller");
    const otherTele = await makeUser("telecaller");

    const teleLead = await addLead(tele, {
      companyName: "Tele Co",
      contactName: "T One",
      phone: "9848000001",
    });
    const mgrLead = await addLead(otherManager, {
      companyName: "Boss Co",
      contactName: "B One",
      phone: "9848000002",
    });

    const mList = await client(manager).json("GET", "/api/leads");
    expect(mList.items.map((l: { id: number }) => l.id)).toEqual([teleLead.id]); // not the other manager's

    const tList = await client(otherTele).json("GET", "/api/leads");
    expect(tList.items).toHaveLength(0);
    expect((await client(otherTele).get(`/api/leads/${teleLead.id}`)).status).toBe(404);

    // Search follows visibility (SPEC S1).
    const s = await client(otherTele).json("GET", "/api/search?q=One");
    expect(s.leads).toHaveLength(0);
    const s2 = await client(tele).json("GET", "/api/search?q=One");
    expect(s2.leads.map((l: { id: number }) => l.id)).toEqual([teleLead.id]);

    // Sharing grants access without changing the owner.
    await client(tele).json("POST", `/api/leads/${teleLead.id}/shares`, { userId: otherTele.id });
    expect((await client(otherTele).get(`/api/leads/${teleLead.id}`)).status).toBe(200);
    expect((await client(manager).get(`/api/leads/${mgrLead.id}`)).status).toBe(404);
  });

  test("a telecaller cannot share with a manager", async () => {
    const manager = await makeUser("manager");
    const tele = await makeUser("telecaller");
    const lead = await addLead(tele);
    const res = await client(tele).post(`/api/leads/${lead.id}/shares`, { userId: manager.id });
    expect(res.status).toBe(400);
  });
});

describe("add lead duplicate rules (SPEC 5.3)", () => {
  test("reuses company by trimmed case-insensitive name, and reuses an existing lead", async () => {
    const tele = await makeUser("telecaller");
    const first = await addLead(tele);
    expect(first.reused).toBe(false);
    const again = await addLead(tele, {
      companyName: "  acme TRADERS ",
      contactName: "ravi kumar",
      phone: "",
    });
    expect(again.reused).toBe(true);
    expect(again.id).toBe(first.id);
    const companies = await client(tele).json("GET", "/api/companies");
    expect(companies.total).toBe(1);
  });
});

describe("stage changes", () => {
  test("Lost is refused on the board and requires a reason on edit", async () => {
    const tele = await makeUser("telecaller");
    const lead = await addLead(tele);
    expect((await client(tele).post(`/api/leads/${lead.id}/stage`, { stage: "Lost" })).status).toBe(400);
    expect((await client(tele).post(`/api/leads/${lead.id}/stage`, { stage: "Contacted" })).status).toBe(200);
    const detail = await client(tele).json("GET", `/api/leads/${lead.id}`);
    expect(detail.lead.stage).toBe("Contacted");
    expect(detail.timeline[0].event).toBe("Stage Changed");
    expect(detail.timeline[0].detail).toBe("New → Contacted");
    const patch = await client(tele).patch(`/api/leads/${lead.id}`, {
      ...detail.lead,
      stage: "Lost",
      lostReason: "",
    });
    expect(patch.status).toBe(400);
  });

  test("handing a follow-up to a manager notifies them and moves the stage", async () => {
    const manager = await makeUser("manager", "Meena");
    const tele = await makeUser("telecaller", "Tara");
    const lead = await addLead(tele);
    await client(tele).json("POST", `/api/leads/${lead.id}/followup`, {
      managerId: manager.id,
      note: "  call   after 5 ",
    });
    const d = await client(manager).json("GET", `/api/leads/${lead.id}`);
    expect(d.lead.stage).toBe("Follow Up");
    expect(d.followup.forMe).toBe(true);
    expect(d.followup.note).toBe("call after 5");
    const list = await client(manager).json("GET", "/api/leads?mine=1");
    expect(list.items).toHaveLength(1);
  });
});

describe("counts per person and per record", () => {
  test("each count belongs to the right row, not to whatever shares its id", async () => {
    const manager = await makeUser("manager");
    const idle = await makeUser("telecaller", "Idle");
    const busy = await makeUser("telecaller", "Busy");
    // Three leads and calls, so their ids run past the ids of the people.
    for (let i = 0; i < 3; i++) {
      const { id } = await addLead(busy, {
        companyName: `C${i}`,
        contactName: `P${i}`,
        phone: `98480000${String(i).padStart(2, "0")}`,
      });
      await client(busy).json("POST", `/api/leads/${id}/calls`, { outcome: "Answered", note: "" });
    }
    const { manager: m } = await client(manager).json("GET", "/api/dashboard/sales");
    const of = (id: number) => m.team.find((t: { id: number }) => t.id === id);
    expect(of(busy.id)).toMatchObject({ callsToday: 3, leadsOwned: 3 });
    expect(of(idle.id)).toMatchObject({ callsToday: 0, leadsOwned: 0, counts: [0, 0, 0] });
    expect(m.month.total).toBe(3);
    const { items } = await client(manager).json("GET", "/api/companies");
    for (const c of items) expect([c.name, c.leadCount, c.contactCount]).toEqual([c.name, 1, 1]);
  });
});
