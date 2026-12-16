import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { AddCasePage } from "@/features/cases/case-form";
import { can, meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/cases/add")({
  validateSearch: z.object({ from: z.coerce.number().int().positive().optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!can(me.user, "cases.manage")) throw redirect({ to: "/cases" });
  },
  component: AddCasePage,
});
