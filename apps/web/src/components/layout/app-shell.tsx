import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Dialog as D } from "radix-ui";
import { useEffect, useState } from "react";
import { spring, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/display";
import { Tip } from "@/components/ui/menu";
import { StatusChip } from "@/features/teamwork/status-chip";
import { api, call } from "@/lib/api";
import { useBackground, useSidebarGradient } from "@/lib/appearance";
import { type Me, useCompany, useMe } from "@/lib/auth";
import type { Ink } from "@/lib/backgrounds";
import { directoryQuery } from "@/lib/people";
import { COUNTS_KEY, type Counts } from "@/lib/realtime";
import { useLeadNames, useMenuNames } from "@/lib/setup";
import { cn, formatDateTime } from "@/lib/utils";
import { Announcements } from "./announcements";
import { BackgroundCanvas } from "./background-canvas";
import { CommandPalette, openCommandPalette } from "./command-palette";
import { CompanyLogo } from "./company-logo";
import { currentSection, isActive, type NavItem, type NavSection, navFor } from "./nav";
import { NavIcon, RailMark } from "./nav-icons";
import { NotificationsMenu } from "./notifications-menu";
import { ThemeMenu } from "./theme-menu";
import { TimerChip } from "./timer-chip";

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

/** The red unread pill used throughout the Flask navigation. */
function LiveBadge({ n, rail, className }: { n: number; rail?: boolean; className?: string }) {
  return (
    <AnimatePresence initial={false}>
      {n > 0 && (
        <motion.span
          key="badge"
          initial={{ scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.4, opacity: 0 }}
          transition={spring}
          aria-label={`${n} unread`}
          className={cn(
            "tabular grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#e31e24] px-[5px] text-[10.5px] font-bold leading-none text-white",
            rail && "absolute -right-1 -top-1 ring-2 ring-rail sbg:ring-white",
            className,
          )}
        >
          {n > 99 ? "99+" : n}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

const hoverTint = "hover:bg-[var(--sidebar-hover)] hover:text-ink";
const railButton = `relative inline-grid size-[42px] shrink-0 place-items-center rounded-control text-soft transition-colors duration-150 ${hoverTint} [&_svg]:size-5`;
const smallControl = `grid size-8 shrink-0 place-items-center rounded-control text-soft transition-colors ${hoverTint}`;

function Rail({
  sections,
  current,
  counts,
  collapsed,
  onToggle,
  onNavigate,
  ink,
}: {
  ink?: Ink;
  sections: NavSection[];
  current: NavSection;
  counts: Counts | null;
  collapsed: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
}) {
  const notes = (counts?.tasks ?? 0) + (counts?.leads ?? 0);
  return (
    <nav
      aria-label="Categories"
      data-ink={ink}
      className="relative flex w-16 shrink-0 flex-col items-center border-r border-line bg-rail"
    >
      <Link
        to="/"
        onClick={onNavigate}
        aria-label="Home"
        className="grid h-[62px] w-full shrink-0 place-items-center border-b border-line-strong"
      >
        <CompanyMark />
      </Link>
      <div className="grid gap-1.5 pt-3.5">
        {sections.map((s) => {
          const isCurrent = s.key === current.key;
          const badge = <LiveBadge n={badgeValue(s.railBadge, counts)} rail />;
          return (
            <Tip key={s.key} label={s.label} side="right">
              {isCurrent ? (
                <button
                  type="button"
                  onClick={onToggle}
                  aria-label={s.label}
                  aria-expanded={!collapsed}
                  className={cn(
                    railButton,
                    !collapsed &&
                      "bg-brand text-white shadow-[inset_0_0_0_1px_var(--nav-active-line)] hover:bg-brand hover:text-white dark:hover:bg-brand",
                  )}
                >
                  <NavIcon name={s.glyph} />
                  {badge}
                </button>
              ) : (
                <Link to={s.items[0]!.to} onClick={onNavigate} aria-label={s.label} className={railButton}>
                  <NavIcon name={s.glyph} />
                  {badge}
                </Link>
              )}
            </Tip>
          );
        })}
      </div>
      <div className="mt-auto mb-3 grid gap-1.5">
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
      </div>
    </nav>
  );
}

function Panel({
  me,
  section,
  pathname,
  counts,
  onClose,
  closeLabel,
  onNavigate,
  ink,
}: {
  ink?: Ink;
  me: Me;
  section: NavSection;
  pathname: string;
  counts: Counts | null;
  onClose: () => void;
  closeLabel: string;
  onNavigate?: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const company = useCompany();
  const logout = async () => {
    await call(api.auth.logout.$post()).catch(() => {});
    qc.clear();
    navigate({ to: "/login" });
  };
  return (
    <div
      data-ink={ink}
      className="relative flex w-[216px] min-w-0 flex-1 flex-col border-r border-line bg-panel"
    >
      <div className="flex h-[62px] shrink-0 items-center justify-between gap-2 border-b border-line-strong pl-4 pr-3">
        {company.logoUrl ? (
          <CompanyLogo src={company.logoUrl} name={company.name} className="max-h-9 max-w-[150px]" />
        ) : company.logo ? (
          <>
            <img
              src="/logo.svg"
              alt="Quantum"
              className="h-auto w-[104px] max-w-[65%] dark:hidden inkl:hidden inkd:block"
            />
            <img
              src="/logo-light.svg"
              alt="Quantum"
              className="hidden h-auto w-[104px] max-w-[65%] dark:block inkl:block inkd:hidden"
            />
          </>
        ) : (
          <span className="min-w-0 truncate text-[15px] font-bold text-ink" title={company.name}>
            {company.name}
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className={smallControl}
        >
          <NavIcon name="collapse" />
        </button>
      </div>
      <nav
        aria-labelledby={`group-${section.key}`}
        className="min-h-0 flex-1 overflow-y-auto px-2.5 py-[15px]"
      >
        <h2 id={`group-${section.key}`} className="mx-1.5 mb-3 text-[16px] font-bold leading-[1.3] text-ink">
          {section.label}
        </h2>
        {section.items.map((item) => {
          const active = isActive(item, pathname);
          const exact = active && pathname === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={onNavigate}
              aria-current={active ? (exact ? "page" : "location") : undefined}
              className={cn(
                "mb-[3px] flex items-center gap-[9px] rounded-control border px-[9px] py-[5px] text-[14px] leading-[1.45] transition-colors duration-150",
                active
                  ? "border-nav-active-line bg-nav-active font-bold text-nav-active-ink"
                  : `border-transparent text-soft ${hoverTint}`,
              )}
            >
              <NavIcon name={item.glyph} />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <LiveBadge n={badgeValue(item.badge, counts)} />
            </Link>
          );
        })}
      </nav>
      <div className="px-3 pb-2 empty:hidden">
        <StatusChip />
        <TimerChip />
      </div>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line-strong py-3 pl-4 pr-3">
        <Link
          to="/profile/$id"
          params={{ id: String(me.id) }}
          aria-label="My profile"
          title="My profile"
          className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-control py-0.5 pr-1 transition-colors ${hoverTint}`}
        >
          <Avatar name={me.name} id={me.id} />
          <span className="grid min-w-0 gap-[3px]">
            <strong className="break-words text-[14px] font-bold leading-[1.5]">{me.name}</strong>
            <span className="text-[12px] leading-[1.5] text-soft">{me.roleNames.join(", ")}</span>
          </span>
        </Link>
        <button type="button" onClick={logout} aria-label="Log out" title="Log out" className={smallControl}>
          <NavIcon name="logout" />
        </button>
      </div>
    </div>
  );
}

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

/** Whether the panel is collapsed to the rail on wide screens (remembered on this device). */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("nav-panel-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem("nav-panel-collapsed", c ? "0" : "1");
      } catch {
        // ignore
      }
      return !c;
    });
  return [collapsed, toggle] as const;
}

/** True on screens wide enough for the fixed sidebar (the `nav` breakpoint). On phones the fixed
 *  sidebar is hidden, so its gradient is not started at all. */
function useWide() {
  const query = "(min-width: 901px)";
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setWide(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return wide;
}

function MobileTopBar({
  counts,
  onOpen,
  open,
}: {
  counts: Counts | null;
  onOpen: () => void;
  open: boolean;
}) {
  const company = useCompany();
  const leads = useMe().modules.includes("leads");
  const names = useLeadNames();
  return (
    <div className="vt-topbar sticky top-0 z-30 flex items-center gap-3 border-b border-transparent bg-rail px-3.5 py-3 shadow-[0_8px_24px_rgb(25_30_40/0.08)] nav:hidden dark:bg-[radial-gradient(circle_at_90%_-30%,rgb(227_30_36/0.18),transparent_48%),linear-gradient(90deg,#141820,#0e1117)] dark:shadow-[0_8px_24px_rgb(0_0_0/0.22)]">
      <button
        type="button"
        onClick={onOpen}
        aria-label="Open menu"
        aria-expanded={open}
        aria-controls="sidebar-drawer"
        className="relative grid size-10 place-items-center rounded-control border border-transparent bg-white/45 text-ink dark:bg-white/5"
      >
        <span className="grid gap-[4px]" aria-hidden>
          <span className="block h-[2px] w-[18px] rounded bg-current" />
          <span className="block h-[2px] w-[18px] rounded bg-current" />
          <span className="block h-[2px] w-[18px] rounded bg-current" />
        </span>
        <LiveBadge n={counts?.all ?? 0} rail />
      </button>
      <span className="min-w-0 flex-1 truncate text-[16px] font-extrabold">
        {company.logo ? "Lead Desk" : company.name}
      </span>
      {leads && (
        <Link
          to="/leads/add"
          aria-label={`Add ${names.one}`}
          className="grid size-10 place-items-center rounded-control bg-brand text-white transition-transform active:scale-95 dark:bg-primary"
        >
          <Plus className="size-[22px]" strokeWidth={2} />
        </Link>
      )}
    </div>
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

export function AppShell({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const counts = useCounts();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Names, pictures and who is online, for every avatar on every screen.
  useQuery(directoryQuery);
  const sections = navFor(me, useMenuNames());
  const current = currentSection(sections, pathname);
  const [collapsed, toggleCollapsed] = useCollapsed();
  const [drawer, setDrawer] = useState(false);
  const gradient = useSidebarGradient();
  const background = useBackground();
  const railInk = gradient ? background.railInk : undefined;
  const panelInk = gradient ? background.panelInk : undefined;
  const wide = useWide();
  const reduce = useReducedMotion();
  const slide = reduce ? { duration: 0 } : { duration: 0.18, ease: "easeOut" as const };

  // Close the phone drawer after navigating.
  useEffect(() => setDrawer(false), [pathname]);

  // Unread count in the tab title, as in Flask's live.js.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, "");
    const n = counts?.all ?? 0;
    document.title = n ? `(${n > 99 ? "99+" : n}) ${base}` : base;
  }, [counts?.all, pathname]);

  return (
    <div className="min-h-dvh bg-canvas">
      <a
        href="#main"
        className="sr-only z-[70] rounded-control bg-primary px-4 py-2 font-semibold text-primary-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      {/* Wide screens: fixed rail + panel */}
      <aside
        aria-label="CRM navigation"
        data-sidebar={gradient ? "gradient" : undefined}
        className={cn(
          "vt-sidebar fixed inset-y-0 left-0 z-50 hidden overflow-hidden transition-[width] duration-[180ms] ease-out nav:flex",
          collapsed ? "w-16" : "w-[280px]",
        )}
      >
        {gradient && wide && (
          <BackgroundCanvas background={background} className="absolute inset-y-0 left-0 w-[280px]" />
        )}
        <Rail
          ink={railInk}
          sections={sections}
          current={current}
          counts={counts}
          collapsed={collapsed}
          onToggle={toggleCollapsed}
        />
        <motion.div
          className="flex shrink-0"
          initial={false}
          animate={{ x: collapsed ? -216 : 0, opacity: collapsed ? 0 : 1 }}
          transition={slide}
          aria-hidden={collapsed || undefined}
          inert={collapsed || undefined}
        >
          <Panel
            ink={panelInk}
            me={me}
            section={current}
            pathname={pathname}
            counts={counts}
            onClose={toggleCollapsed}
            closeLabel="Close navigation panel"
          />
        </motion.div>
      </aside>

      {/* 900px and below: top bar + drawer */}
      <MobileTopBar counts={counts} open={drawer} onOpen={() => setDrawer(true)} />
      <D.Root open={drawer} onOpenChange={setDrawer}>
        <AnimatePresence>
          {drawer && (
            <D.Portal forceMount>
              <D.Overlay asChild forceMount>
                <motion.div
                  className="fixed inset-0 z-50 bg-[var(--scrim)] nav:hidden"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={slide}
                />
              </D.Overlay>
              <D.Content
                asChild
                forceMount
                aria-describedby={undefined}
                // Focus the drawer itself, not the first rail icon (which would pop its tooltip).
                onOpenAutoFocus={(e) => {
                  e.preventDefault();
                  (e.currentTarget as HTMLElement | null)?.focus();
                }}
              >
                <motion.aside
                  id="sidebar-drawer"
                  aria-label="CRM navigation"
                  tabIndex={-1}
                  data-sidebar={gradient ? "gradient" : undefined}
                  className="fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-full overflow-hidden outline-none nav:hidden"
                  initial={{ x: "-100%" }}
                  animate={{ x: 0 }}
                  exit={{ x: "-100%" }}
                  transition={slide}
                >
                  <D.Title className="sr-only">Navigation</D.Title>
                  {gradient && (
                    <BackgroundCanvas
                      background={background}
                      className="absolute inset-y-0 left-0 w-[280px]"
                    />
                  )}
                  <Rail
                    ink={railInk}
                    sections={sections}
                    current={current}
                    counts={counts}
                    collapsed={false}
                    onNavigate={() => setDrawer(false)}
                  />
                  <Panel
                    ink={panelInk}
                    me={me}
                    section={current}
                    pathname={pathname}
                    counts={counts}
                    onClose={() => setDrawer(false)}
                    closeLabel="Close menu"
                    onNavigate={() => setDrawer(false)}
                  />
                </motion.aside>
              </D.Content>
            </D.Portal>
          )}
        </AnimatePresence>
      </D.Root>

      <div
        className={cn(
          "transition-[padding] duration-[180ms] ease-out",
          collapsed ? "nav:pl-16" : "nav:pl-[280px]",
        )}
      >
        <main
          id="main"
          tabIndex={-1}
          className="vt-content min-w-0 px-[17px] pb-10 pt-6 outline-none nav:px-11 nav:pb-14 nav:pt-[38px]"
        >
          <SupportBanner />
          <Announcements />
          {children}
        </main>
      </div>
      <NavProgress />
      <CommandPalette />
    </div>
  );
}

/** Standard page heading, as in Flask: 28px title at weight 630, subtitle, actions on the right. */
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

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  className,
  titleTransition,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  back?: React.ReactNode;
  className?: string;
  /** view-transition-name for a shared element transition from a list row */
  titleTransition?: string;
}) {
  return (
    <div className={cn("mb-4 flex min-w-0 flex-wrap items-end gap-x-4 gap-y-3 nav:mb-5", className)}>
      <div className="min-w-0 flex-1 basis-64">
        {back && <div className="mb-1.5">{back}</div>}
        <h1
          className="break-words text-[24px] font-semibold leading-[1.2] tracking-[-0.01em] nav:text-[28px]"
          style={titleTransition ? { viewTransitionName: titleTransition } : undefined}
        >
          {title}
        </h1>
        {subtitle && <div className="mt-1 text-[14px] text-soft">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
