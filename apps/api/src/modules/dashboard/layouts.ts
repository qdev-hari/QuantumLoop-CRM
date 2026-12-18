// Saved dashboards: one per role, arranged by managers, and one per person who arranged their own.
import { grantsOf, isModuleKey, LEVEL_RANK, REACHES, type Reach } from "@crm/shared/access";
import { cleanLayout, type DashboardViewer, defaultLayout, type LayoutItem } from "@crm/shared/dashboard";
import type { Role } from "@crm/shared/enums";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../db/client";
import { dashboardLayouts, roles } from "../../db/schema";
import type { CurrentUser } from "../../lib/context";
import { badRequest, found } from "../../lib/errors";
import { currentTenant } from "../../tenancy/context";
import { type RoleRow, rolesOf } from "../roles/service";

export type LayoutSource = "mine" | "role" | "default";

const strength = (r: RoleRow) =>
  LEVEL_RANK[r.level as Role] * 10 + REACHES.indexOf((r.level === "manager" ? "all" : r.reach) as Reach);

/** Their own; else that of their strongest role with one; else what their access suggests. */
export async function layoutFor(me: CurrentUser) {
  const [mine] = await db.select().from(dashboardLayouts).where(eq(dashboardLayouts.userId, me.id));
  if (mine) return { source: "mine" as LayoutSource, roleName: null, items: cleanLayout(mine.items, me) };
  return roleLayoutFor(me);
}

/** What they would see without an arrangement of their own. */
export async function roleLayoutFor(me: CurrentUser) {
  const held = (await rolesOf(db, me.id, me.role)).sort((a, b) => strength(b) - strength(a));
  const saved = held.length
    ? await db
        .select()
        .from(dashboardLayouts)
        .where(
          inArray(
            dashboardLayouts.roleId,
            held.map((r) => r.id),
          ),
        )
    : [];
  for (const role of held) {
    const layout = saved.find((s) => s.roleId === role.id);
    if (layout)
      return { source: "role" as LayoutSource, roleName: role.name, items: cleanLayout(layout.items, me) };
  }
  return { source: "default" as LayoutSource, roleName: null, items: defaultLayout(me) };
}

export async function roleById(id: number) {
  return found((await db.select().from(roles).where(eq(roles.id, id)))[0], "Role not found.");
}

/** Someone holding only this role, for arranging its dashboard. */
export function roleViewer(role: RoleRow): DashboardViewer {
  const company = currentTenant().modules;
  const level = role.level as Role;
  return {
    role: level,
    modules: role.modules.filter(isModuleKey).filter((m) => company.includes(m)),
    grants: grantsOf([{ ...role, level }], company),
  };
}

export async function layoutOfRole(role: RoleRow) {
  const who = roleViewer(role);
  const [saved] = await db.select().from(dashboardLayouts).where(eq(dashboardLayouts.roleId, role.id));
  return {
    source: (saved ? "role" : "default") as LayoutSource,
    items: saved ? cleanLayout(saved.items, who) : defaultLayout(who),
  };
}

export async function saveLayout(
  me: CurrentUser,
  target: { userId: number } | { roleId: number },
  who: DashboardViewer,
  items: LayoutItem[],
) {
  const clean = cleanLayout(items, who);
  if (!clean.length) throw badRequest("Keep at least one item on the dashboard.");
  const values = { ...target, items: clean, updatedBy: me.id, updatedAt: new Date() };
  await db
    .insert(dashboardLayouts)
    .values(values)
    .onConflictDoUpdate({
      target: "userId" in target ? dashboardLayouts.userId : dashboardLayouts.roleId,
      set: { items: clean, updatedBy: me.id, updatedAt: values.updatedAt },
    });
  return clean;
}

export async function dropLayout(target: { userId: number } | { roleId: number }) {
  await db
    .delete(dashboardLayouts)
    .where(
      "userId" in target
        ? eq(dashboardLayouts.userId, target.userId)
        : eq(dashboardLayouts.roleId, target.roleId),
    );
}
