import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/menu";
import { StatusChip } from "@/features/teamwork/status-chip";
import { api, call } from "@/lib/api";
import { useCompany, useMe } from "@/lib/auth";
import { directoryQuery } from "@/lib/people";
import { COUNTS_KEY, type Counts } from "@/lib/realtime";
import { useLeadNames, useMenuNames } from "@/lib/setup";
import { formatDateTime } from "@/lib/utils";
import { Announcements } from "./announcements";
import { CommandPalette, openCommandPalette } from "./command-palette";
import { CompanyLogo } from "./company-logo";
import { currentSection, isActive, type NavItem, type NavSection, navFor } from "./nav";
import { NavIcon, QuantumLogo, RailMark } from "./nav-icons";
import { NotificationsMenu } from "./notifications-menu";
import { LiveBadge, railButton, ShellFrame } from "./shell-frame";
import { ThemeMenu } from "./theme-menu";
import { TimerChip } from "./timer-chip";

export { PageHeader } from "./shell-frame";

function useCounts() {
  return useQuery<Counts | null>({
    queryKey: COUNTS_KEY,
    queryFn: () => null,
    staleTime: Infinity,
    initialData: null,
  }).data;
}

function badgeValue(key: NavItem["badge"] | NavSection["railBadge"], counts: Counts | null) {
  if (!key || !counts) return 0;
  return counts[key] ?? 0;
}

/** The menu's addresses are known pages, kept as plain text in nav.ts. */
const MenuLink = (props: React.ComponentProps<"a"> & { to: string }) => (
  <Link {...(props as React.ComponentProps<typeof Link>)} />
);

/**
 * A thin bar at the top while a page is loading, like the Turbo progress bar in the Flask app.
 * Shown only if loading takes longer than 150 ms, so quick switches stay calm.
 */
function NavProgress() {
  const loading = useRouterState({ select: (s) => s.isLoading || s.status === "pending" });
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!loading) {
      setShow(false);
      return;
    }
    const t = window.setTimeout(() => setShow(true), 150);
    return () => window.clearTimeout(t);
  }, [loading]);
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-[80] h-[3px] origin-left bg-accent"
          initial={{ scaleX: 0, opacity: 1 }}
          animate={{ scaleX: 0.85, transition: { duration: 2.5, ease: [0.1, 0.6, 0.3, 1] } }}
          exit={{ scaleX: 1, opacity: 0, transition: { duration: 0.25 } }}
        />
      )}
    </AnimatePresence>
  );
}

/** Shown on every page while someone from support looks in. */
function SupportBanner() {
  const me = useMe();
  const company = useCompany();
  if (!me.support) return null;
  return (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-control bg-warning-soft px-3 py-2 text-[13.5px] font-semibold"
    >
      <span className="min-w-0 flex-1">
        Support visit to {company.name}, seen as {me.name}. View only, until{" "}
        {me.supportUntil && formatDateTime(me.supportUntil)}.
      </span>
      <Button
        size="sm"
        variant="secondary"
        onClick={async () => {
          await call(api.auth.logout.$post());
          window.location.href = "/login";
        }}
      >
        Leave
      </Button>
    </div>
  );
}

/** At the top of the menu: the company's logo, or its name. */
function MenuLogo() {
  const company = useCompany();
  if (company.logoUrl)
    return <CompanyLogo src={company.logoUrl} name={company.name} className="max-h-9 max-w-[150px]" />;
  if (company.logo) return <QuantumLogo />;
  return (
    <span
      className="line-clamp-2 min-w-0 break-words text-[15px] font-bold leading-tight text-ink"
      title={company.name}
    >
      {company.name}
    </span>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const company = useCompany();
  const counts = useCounts();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const leadNames = useLeadNames();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Names, pictures and who is online, for every avatar on every screen.
  useQuery(directoryQuery);
  const nav = navFor(me, useMenuNames());
  const sections = nav.map((s) => ({
    key: s.key,
    label: s.label,
    glyph: s.glyph,
    badge: badgeValue(s.railBadge, counts),
    items: s.items.map((i) => {
      const active = isActive(i, pathname);
      return {
        to: i.to,
        label: i.label,
        glyph: i.glyph,
        badge: badgeValue(i.badge, counts),
        active,
        exact: active && pathname === i.to,
      };
    }),
  }));
  const currentKey = currentSection(nav, pathname).key;
  const notes = (counts?.tasks ?? 0) + (counts?.leads ?? 0);
  const logout = async () => {
    await call(api.auth.logout.$post()).catch(() => {});
    qc.clear();
    navigate({ to: "/login" });
  };

  // Unread count in the tab title, as in Flask's live.js.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, "");
    const n = counts?.all ?? 0;
    document.title = n ? `(${n > 99 ? "99+" : n}) ${base}` : base;
  }, [counts?.all, pathname]);

  return (
    <>
      <ShellFrame
        pathname={pathname}
        sections={sections}
        current={sections.find((s) => s.key === currentKey)!}
        Link={MenuLink}
        home="/"
        mark={<CompanyMark />}
        logo={<MenuLogo />}
        railFoot={
          <>
            <Tip label="Search (Ctrl K)" side="right">
              <button type="button" className={railButton} onClick={openCommandPalette} aria-label="Search">
                <NavIcon name="search" />
              </button>
            </Tip>
            <NotificationsMenu count={notes}>
              <button type="button" className={railButton} aria-label="Notifications">
                <NavIcon name="bell" />
                <LiveBadge n={notes} rail />
              </button>
            </NotificationsMenu>
            <ThemeMenu>
              <button type="button" className={railButton} aria-label="Light or dark">
                <NavIcon name="theme" />
              </button>
            </ThemeMenu>
          </>
        }
        panelFoot={
          <>
            <StatusChip />
            <TimerChip />
          </>
        }
        person={{ id: me.id, name: me.name, about: me.roleNames.join(", "), to: `/profile/${me.id}` }}
        onLogout={logout}
        title={company.logo ? "Lead Desk" : company.name}
        unread={counts?.all ?? 0}
        mobileAction={
          me.modules.includes("leads") && (
            <Link
              to="/leads/add"
              aria-label={`Add ${leadNames.one}`}
              className="grid size-10 place-items-center rounded-control bg-brand text-white transition-transform active:scale-95 dark:bg-primary"
            >
              <Plus className="size-[22px]" strokeWidth={2} />
            </Link>
          )
        }
      >
        <SupportBanner />
        <Announcements />
        {children}
      </ShellFrame>
      <NavProgress />
      <CommandPalette />
    </>
  );
}

/** The top of the rail: the company's icon, else the QuantumLoop mark on its own site, else its logo or
    first letter. */
function CompanyMark() {
  const company = useCompany();
  if (company.iconUrl)
    return <CompanyLogo src={company.iconUrl} name={company.name} className="max-h-10 max-w-10" />;
  if (company.logo) return <RailMark />;
  if (company.logoUrl)
    return <CompanyLogo src={company.logoUrl} name={company.name} className="max-h-10 max-w-12" />;
  return (
    <span
      aria-hidden
      className="grid size-9 place-items-center rounded-control bg-accent text-[17px] font-bold text-accent-ink"
    >
      {company.name.charAt(0).toUpperCase()}
    </span>
  );
}
