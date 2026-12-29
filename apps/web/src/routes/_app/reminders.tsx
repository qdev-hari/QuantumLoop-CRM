import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { meetingsQuery } from "@/features/meetings/queries";
import { monthOf, remindersQuery, selectedDay } from "@/features/reminders/queries";
import { RemindersPage } from "@/features/reminders/reminders-page";

const searchSchema = z.object({
  day: z.string().optional().catch(undefined),
  // The add/edit dialog keeps a URL: ?edit=new or ?edit=<id>.
  edit: z
    .union([z.literal("new"), z.coerce.number().int().positive()])
    .optional()
    .catch(undefined),
  // The meeting dialog: ?meeting=new or ?meeting=<id>.
  meeting: z
    .union([z.literal("new"), z.coerce.number().int().positive()])
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/_app/reminders")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ month: monthOf(selectedDay(search.day)) }),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(meetingsQuery(deps.month));
    return context.queryClient.ensureQueryData(remindersQuery(deps.month));
  },
  component: RemindersRoute,
});

function RemindersRoute() {
  const search = Route.useSearch();
  return <RemindersPage search={search} />;
}
