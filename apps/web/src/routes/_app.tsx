import { moduleForPath } from "@crm/shared/access";
import { cleanAppearance } from "@crm/shared/appearance";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { GoogleOutcome } from "@/components/layout/google-outcome";
import { LiveToasts } from "@/components/layout/live-toasts";
import { navFor } from "@/components/layout/nav";
import { applyAppearance, deviceStandard, saving } from "@/lib/appearance";
import { meQuery, useCompany, useMe } from "@/lib/auth";
import { startRealtime, stopRealtime } from "@/lib/realtime";
import { setupQuery } from "@/lib/setup";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.setupNeeded) throw redirect({ to: "/setup" });
    if (!me.user) throw redirect({ to: "/login", search: { next: location.href } });
    if (me.user.mustChangePassword) throw redirect({ to: "/choose-password" });
    const needed = moduleForPath(location.pathname);
    if (needed && !me.user.modules.includes(needed)) {
      // Not part of their roles: send them to the first page that is, or to their profile.
      const first = navFor(me.user).flatMap((s) => s.items)[0];
      throw redirect({ to: (first?.to ?? "/profile") as "/", replace: true });
    }
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(setupQuery),
  component: Authenticated,
});

function Authenticated() {
  const me = useMe();
  const qc = useQueryClient();
  useEffect(() => {
    // The live feed belongs to the person, not to someone from support looking in.
    if (me.support) return;
    startRealtime(qc, me.id);
    return () => stopRealtime();
  }, [me.id, me.support]);
  // Theirs or the company's, not that of whoever used this device before. Compared as text: it is a new
  // object on every fetch.
  const company = useCompany();
  const look = JSON.stringify(me.appearance ?? company.look ?? deviceStandard());
  useEffect(() => {
    if (!saving.on) applyAppearance(cleanAppearance(JSON.parse(look)));
  }, [me.id, look]);
  return (
    <AppShell>
      <Outlet />
      <LiveToasts />
      <GoogleOutcome />
    </AppShell>
  );
}
