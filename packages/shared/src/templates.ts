// Ready-made starting points for a new company. Everything they set can be changed afterwards.
import type { ModuleKey } from "./access";

export const COMPANY_TEMPLATES = {
  blank: {
    label: "Blank",
    hint: "Three basic roles. The company sets up the rest.",
    modules: ["dashboard", "chat", "tasks", "projects", "reminders"] as ModuleKey[],
  },
  field_recovery: {
    label: "Field Recovery",
    hint: "For loan recovery agencies: branch roles, cases and visits with photos, selfie and location at punch in and out, and strict task rules.",
    modules: [
      "dashboard",
      "chat",
      "tasks",
      "projects",
      "reminders",
      "attendance",
      "team_work",
      "cases",
      "activity_logs",
    ] as ModuleKey[],
  },
} as const;
export type CompanyTemplate = keyof typeof COMPANY_TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(COMPANY_TEMPLATES) as [CompanyTemplate, ...CompanyTemplate[]];
