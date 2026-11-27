import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { LiveToasts } from "@/components/layout/live-toasts";
import { meQuery, useMe } from "@/lib/auth";
import { startRealtime, stopRealtime } from "@/lib/realtime";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.setupNeeded) throw redirect({ to: "/setup" });
    if (!me.user) throw redirect({ to: "/login", search: { next: location.href } });
  },
  component: Authenticated,
});

function Authenticated() {
  const me = useMe();
  const qc = useQueryClient();
  useEffect(() => {
    startRealtime(qc, me.id);
    return () => stopRealtime();
  }, [me.id]);
  return (
    <AppShell>
      <Outlet />
      <LiveToasts />
    </AppShell>
  );
}
