import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { CASE_TABS, CasesPage } from "@/features/cases/cases-page";

const text = z.coerce.string().optional();
const id = z.coerce.number().int().positive().optional().catch(undefined);

export const Route = createFileRoute("/_app/cases/")({
  validateSearch: z.object({
    tab: z.enum(CASE_TABS).optional().catch(undefined),
    /** Which list the Visits or Follow-ups tab shows, so a card can open "Missed". */
    view: z.enum(["today", "upcoming", "overdue", "done", "due"]).optional().catch(undefined),
    /** The "Add a visit" form is open. */
    add: z.boolean().optional().catch(undefined),
    stage: text,
    q: text,
    lender: id,
    branch: id,
    assignee: text,
    priority: text,
    money: z.enum(["verify", "promises"]).optional().catch(undefined),
    page: id,
    where: z.record(z.string(), z.coerce.string()).optional().catch(undefined),
  }),
  component: CasesPage,
});
