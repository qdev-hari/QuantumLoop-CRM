import { createFileRoute } from "@tanstack/react-router";
import { MyAttendancePage } from "@/features/attendance/my-attendance-page";
import { todayQuery } from "@/features/attendance/queries";

export const Route = createFileRoute("/_app/attendance/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(todayQuery),
  component: MyAttendancePage,
});
