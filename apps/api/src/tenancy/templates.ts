// What a ready-made setup (shared/templates.ts) puts into a new company's database. Safe to repeat: a
// company that failed halfway through being created is finished by running it again.
import { ROLE_TEMPLATES } from "@crm/shared/access";
import { DEFAULT_VISIT_RULES } from "@crm/shared/records";
import type { CompanyTemplate } from "@crm/shared/templates";
import { db } from "../db/client";
import { attendanceSettings, caseSettings, roles, taskSettings } from "../db/schema";
import { currentTenant } from "./context";

export async function applyTemplate(template: string) {
  if ((template as CompanyTemplate) !== "field_recovery") return;
  const plan = currentTenant().planModules;
  await db
    .insert(roles)
    .values(
      ROLE_TEMPLATES.map((t) => ({
        ...t,
        level: "telecaller",
        modules: t.modules.filter((m) => plan.includes(m)),
      })).filter((r) => r.modules.length),
    )
    .onConflictDoNothing();
  // Case stages, outcomes and failed-visit reasons already start out right for recovery work.
  await db
    .insert(caseSettings)
    .values({ id: 1, rules: { ...DEFAULT_VISIT_RULES, photo: true } })
    .onConflictDoNothing();
  await db
    .insert(attendanceSettings)
    .values({ id: 1, selfieIn: true, selfieOut: true, location: true })
    .onConflictDoNothing();
  await db.insert(taskSettings).values({ id: 1, strict: true }).onConflictDoNothing();
}
