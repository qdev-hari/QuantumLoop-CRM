// The frame around every signed-in page: the icon rail and the menu beside it, or a top bar with a drawer on
// phones. The CRM (app-shell.tsx) and the super admin site (features/platform) both draw themselves with it,
// so the two always look the same.
import { AnimatePresence, motion } from "motion/react";
import { Dialog as D } from "radix-ui";
import { useEffect, useState } from "react";
import { spring, useReducedMotion } from "@/components/motion";
import { Avatar } from "@/components/ui/display";
import { Tip } from "@/components/ui/menu";
import { useBackground, useSidebarGradient } from "@/lib/appearance";
import type { Ink } from "@/lib/backgrounds";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { BackgroundCanvas } from "./background-canvas";
import { type Glyph, NavIcon } from "./nav-icons";

export type FrameItem = {
  to: string;
  label: string;
  glyph: Glyph;
  badge: number;
  active: boolean;
  /** This very page, not one below it. */
  exact: boolean;
};
export type FrameSection = { key: string; label: string; glyph: Glyph; badge: number; items: FrameItem[] };

type LinkProps = React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  to: string;
  ref?: React.Ref<HTMLAnchorElement>;
};

type Frame = {
  sections: FrameSection[];
  current: FrameSection;
  /** The router's link, or a plain one where there is no router. */
  Link: React.ComponentType<LinkProps>;
  home: string;
  /** At the top of the rail. */
  mark: React.ReactNode;
  /** At the top of the menu. */
  logo: React.ReactNode;
  /** Buttons at the foot of the rail. */
  railFoot: React.ReactNode;
  /** Above the person, such as a running timer. */
  panelFoot?: React.ReactNode;
  person: { id: number; name: string; about: string; to: string };
  onLogout: () => void;
};

/** The red unread pill used throughout the Flask navigation. */
export function LiveBadge({ n, rail, className }: { n: number; rail?: boolean; className?: string }) {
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
export const railButton = `relative inline-grid size-[42px] shrink-0 place-items-center rounded-control text-soft transition-colors duration-150 ${hoverTint} [&_svg]:size-5`;
const smallControl = `grid size-8 shrink-0 place-items-center rounded-control text-soft transition-colors ${hoverTint}`;

function Rail({
  frame: { sections, current, Link, home, mark, railFoot },
  collapsed,
  onToggle,
  onNavigate,
  ink,
}: {
  frame: Frame;
  ink?: Ink;
  collapsed: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
}) {
  return (
    <nav
      aria-label="Categories"
      data-ink={ink}
      className="relative flex w-16 shrink-0 flex-col items-center border-r border-line bg-rail"
    >
      <Link
        to={home}
        onClick={onNavigate}
        aria-label="Home"
        className="grid h-[62px] w-full shrink-0 place-items-center border-b border-line-strong"
      >
        {mark}
      </Link>
      <div className="grid gap-1.5 pt-3.5">
        {sections.map((s) => {
          const isCurrent = s.key === current.key;
          const badge = <LiveBadge n={s.badge} rail />;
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
      <div className="mt-auto mb-3 grid gap-1.5">{railFoot}</div>
    </nav>
  );
}

function Panel({
  frame: { current: section, Link, logo, panelFoot, person, onLogout },
  onClose,
  closeLabel,
  onNavigate,
  ink,
}: {
  frame: Frame;
  ink?: Ink;
  onClose: () => void;
  closeLabel: string;
  onNavigate?: () => void;
}) {
  return (
    <div
      data-ink={ink}
      className="relative flex w-[216px] min-w-0 flex-1 flex-col border-r border-line bg-panel"
    >
      <div className="flex h-[62px] shrink-0 items-center justify-between gap-2 border-b border-line-strong pl-4 pr-3">
        {logo}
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
        {section.items.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            aria-current={item.active ? (item.exact ? "page" : "location") : undefined}
            className={cn(
              "mb-[3px] flex items-center gap-[9px] rounded-control border px-[9px] py-[5px] text-[14px] leading-[1.45] transition-colors duration-150",
              item.active
                ? "border-nav-active-line bg-nav-active font-bold text-nav-active-ink"
                : `border-transparent text-soft ${hoverTint}`,
            )}
          >
            <NavIcon name={item.glyph} />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            <LiveBadge n={item.badge} />
          </Link>
        ))}
      </nav>
      <div className="px-3 pb-2 empty:hidden">{panelFoot}</div>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line-strong py-3 pl-4 pr-3">
        <Link
          to={person.to}
          onClick={onNavigate}
          aria-label="My profile"
          title="My profile"
          className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-control py-0.5 pr-1 transition-colors ${hoverTint}`}
        >
          <Avatar name={person.name} id={person.id} />
          <span className="grid min-w-0 gap-px">
            <strong className="truncate text-[14px] font-bold leading-[1.45]">{person.name}</strong>
            <span title={person.about} className="line-clamp-2 text-[12px] leading-[1.4] text-soft">
              {person.about}
            </span>
          </span>
        </Link>
        <button
          type="button"
          onClick={onLogout}
          aria-label="Log out"
          title="Log out"
          className={smallControl}
        >
          <NavIcon name="logout" />
        </button>
      </div>
    </div>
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
  title,
  unread,
  action,
  onOpen,
  open,
}: {
  title: string;
  unread: number;
  action?: React.ReactNode;
  onOpen: () => void;
  open: boolean;
}) {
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
        <LiveBadge n={unread} rail />
      </button>
      <span className="min-w-0 flex-1 truncate text-[16px] font-extrabold">{title}</span>
      {action}
    </div>
  );
}

export function ShellFrame({
  pathname,
  title,
  unread,
  mobileAction,
  children,
  ...frame
}: Frame & {
  /** Changes with the page: the phone drawer closes after navigating. */
  pathname: string;
  /** On the phone's top bar. */
  title: string;
  unread: number;
  mobileAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [collapsed, toggleCollapsed] = useCollapsed();
  const [drawer, setDrawer] = useState(false);
  const gradient = useSidebarGradient();
  const background = useBackground();
  // In dark mode the background sits under a dark veil (globals.css), so both parts take white content.
  const [theme] = useTheme();
  const railInk = gradient ? (theme === "dark" ? "light" : background.railInk) : undefined;
  const panelInk = gradient ? (theme === "dark" ? "light" : background.panelInk) : undefined;
  const sidebar = gradient
    ? {
        "data-sidebar": "gradient",
        "data-moving": background.kind === "gradient" || undefined,
        "data-pale": background.railInk === "dark" || undefined,
        "data-deep": background.deep || undefined,
      }
    : {};
  const wide = useWide();
  const reduce = useReducedMotion();
  const slide = reduce ? { duration: 0 } : { duration: 0.18, ease: "easeOut" as const };

  useEffect(() => setDrawer(false), [pathname]);

  return (
    <div className="min-h-dvh bg-canvas">
      <button
        type="button"
        onClick={() => document.getElementById("main")?.focus()}
        className="sr-only z-[70] rounded-control bg-primary px-4 py-2 font-semibold text-primary-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </button>

      {/* Wide screens: fixed rail + panel */}
      <aside
        aria-label="Main navigation"
        {...sidebar}
        className={cn(
          "vt-sidebar fixed inset-y-0 left-0 z-50 hidden overflow-hidden transition-[width] duration-[180ms] ease-out nav:flex",
          collapsed ? "w-16" : "w-[280px]",
        )}
      >
        {gradient && wide && (
          <BackgroundCanvas background={background} className="absolute inset-y-0 left-0 w-[280px]" />
        )}
        <Rail frame={frame} ink={railInk} collapsed={collapsed} onToggle={toggleCollapsed} />
        <motion.div
          className="flex shrink-0"
          initial={false}
          animate={{ x: collapsed ? -216 : 0, opacity: collapsed ? 0 : 1 }}
          transition={slide}
          aria-hidden={collapsed || undefined}
          inert={collapsed || undefined}
        >
          <Panel frame={frame} ink={panelInk} onClose={toggleCollapsed} closeLabel="Close navigation panel" />
        </motion.div>
      </aside>

      {/* 900px and below: top bar + drawer */}
      <MobileTopBar
        title={title}
        unread={unread}
        action={mobileAction}
        open={drawer}
        onOpen={() => setDrawer(true)}
      />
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
                  aria-label="Main navigation"
                  tabIndex={-1}
                  {...sidebar}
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
                  <Rail frame={frame} ink={railInk} collapsed={false} onNavigate={() => setDrawer(false)} />
                  <Panel
                    frame={frame}
                    ink={panelInk}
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
          {children}
        </main>
      </div>
    </div>
  );
}

/** Standard page heading, as in Flask: 28px title at weight 630, subtitle, actions on the right. */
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
