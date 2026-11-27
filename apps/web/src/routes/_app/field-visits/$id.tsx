import { createFileRoute, redirect } from "@tanstack/react-router";
import { visitQuery } from "@/features/field/api";
import { VisitPage } from "@/features/field/visit-page";
import { isFieldOrManager, meQuery } from "@/lib/auth";

export const Route = createFileRoute("/_app/field-visits/$id")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!isFieldOrManager(me.user)) throw redirect({ to: "/" });
  },
  loader: ({ context, params }) => context.queryClient.ensureQueryData(visitQuery(Number(params.id))),
  component: VisitPage,
});
