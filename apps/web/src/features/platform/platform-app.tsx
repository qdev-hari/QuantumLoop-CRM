// The super admin site: companies, plans and billing, announcements, help requests, super admins, the record
// of what they did, and one's own account.
import { cleanAppearance, STANDARD } from "@crm/shared/appearance";
import { timeAgo } from "@crm/shared/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Link2,
  MoreHorizontal,
  Plus,
  UserCheck,
  UserX,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import { type Glyph, NavIcon, QuantumLogo, RailMark } from "@/components/layout/nav-icons";
import { OfflineNotice } from "@/components/layout/offline-notice";
import { PageHeader, railButton, ShellFrame } from "@/components/layout/shell-frame";
import { ThemeMenu } from "@/components/layout/theme-menu";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { ConfirmHost, confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, EmptyState, Panel } from "@/components/ui/display";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger, TipProvider } from "@/components/ui/menu";
import { call, errorMessage, setUnauthorizedHandler } from "@/lib/api";
import { applyAppearance, saving } from "@/lib/appearance";
import { useOffline } from "@/lib/online";
import { useOptimistic } from "@/lib/query";
import { useTheme } from "@/lib/theme";
import { Account } from "./account";
import { Announcements } from "./announcements";
import {
  type AuditFilter,
  adminMe,
  adminsQuery,
  auditFileUrl,
  auditQuery,
  helpQuery,
  PLATFORM,
  platform,
  tenantsQuery,
} from "./api";
import { AdminAppearance } from "./appearance";
import { BillingPage } from "./billing-page";
import { ActivityRows, LoadingRows, SearchBox, ShownOnce } from "./bits";
import { Companies } from "./companies";
import { CompanyPage } from "./company-page";
import { HelpList, HelpThread } from "./help";
import { Overview } from "./overview";
import { Plans } from "./plans";
import { Setup, SignIn } from "./sign-in";

const MENU: Array<{
  key: string;
  label: string;
  glyph: Glyph;
  items: Array<{ to: Page; label: string; glyph: Glyph }>;
}> = [
  {
    key: "platform",
    label: "Platform",
    glyph: "workspace",
    items: [
      { to: "overview", label: "Overview", glyph: "dashboard" },
      { to: "companies", label: "Companies", glyph: "companies" },
      { to: "help", label: "Help requests", glyph: "chat" },
      { to: "announcements", label: "Announcements", glyph: "bell" },
    ],
  },
  {
    key: "billing",
    label: "Billing",
    glyph: "billing",
    items: [
      { to: "billing", label: "Payments", glyph: "invoices" },
      { to: "plans", label: "Plans", glyph: "list" },
    ],
  },
  {
    key: "admin",
    label: "Administration",
    glyph: "admin",
    items: [
      { to: "account", label: "My account", glyph: "users" },
      { to: "appearance", label: "Appearance", glyph: "theme" },
      { to: "admins", label: "Super admins", glyph: "team" },
      { to: "activity", label: "Activity", glyph: "logs" },
    ],
  },
];
type Page =
  | "overview"
  | "companies"
  | "help"
  | "announcements"
  | "billing"
  | "plans"
  | "account"
  | "appearance"
  | "admins"
  | "activity";
const PAGES = new Set(MENU.flatMap((s) => s.items.map((i) => i.to as string)));
/** This site has no router: its pages are the part of the address after "#". */
const HashLink = ({ to, ...rest }: React.ComponentProps<"a"> & { to: string }) => (
  <a href={`#${to}`} {...rest} />
);
type At = { setup: string | null; page: Page; id: number | null };

/** "#company/12", "#help/3" or a page's name. */
function readHash(): At {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("setup=")) return { setup: hash.slice(6), page: "overview", id: null };
  const [name = "", rest] = hash.split("/");
  const id = rest && /^\d+$/.test(rest) ? Number(rest) : null;
  if (name === "company" && id) return { setup: null, page: "companies", id };
  if (name === "help" && id) return { setup: null, page: "help", id };
  return { setup: null, page: (PAGES.has(name) ? name : "overview") as Page, id: null };
}

export function PlatformApp() {
  const qc = useQueryClient();
  const [theme] = useTheme();
  const offline = useOffline();
  const [at, setAt] = useState(readHash);
  const me = useQuery(adminMe);
  const admin = me.data?.admin;
  const waiting = useQuery({ ...helpQuery("open"), enabled: !!admin, refetchInterval: 60_000 });
  useEffect(() => {
    document.title = "Super admin";
    setUnauthorizedHandler(() => qc.setQueryData(adminMe.queryKey, { admin: null }));
    const read = () => {
      setAt(readHash());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [qc]);

  // This super admin's, not that of whoever used this device before.
  const look = admin && JSON.stringify(admin.appearance ?? STANDARD);
  useEffect(() => {
    if (look && !saving.on) applyAppearance(cleanAppearance(JSON.parse(look)));
  }, [admin?.id, look]);

  const logout = async () => {
    await call(platform.logout.$post());
    qc.removeQueries({ queryKey: ["platform"] });
    qc.setQueryData(adminMe.queryKey, { admin: null });
  };

  let content: React.ReactNode = null;
  if (at.setup)
    content = (
      <Setup
        token={at.setup}
        onDone={() => {
          window.location.hash = "overview";
        }}
      />
    );
  else if (me.isError)
    content = (
      <p className="grid min-h-dvh place-items-center px-6 text-center text-danger">
        {errorMessage(me.error)}
      </p>
    );
  else if (me.data && !admin) content = <SignIn />;
  else if (admin) {
    const open = waiting.data?.open ?? 0;
    const sections = MENU.map((x) => ({
      ...x,
      badge: x.items.some((i) => i.to === "help") ? open : 0,
      items: x.items.map((i) => ({
        ...i,
        badge: i.to === "help" ? open : 0,
        active: at.page === i.to,
        exact: at.page === i.to && !at.id,
      })),
    }));
    content = (
      <ShellFrame
        pathname={`${at.page}/${at.id ?? ""}`}
        sections={sections}
        current={sections.find((x) => x.items.some((i) => i.active)) ?? sections[0]!}
        Link={HashLink}
        home="overview"
        mark={<RailMark />}
        logo={<QuantumLogo />}
        railFoot={
          <ThemeMenu>
            <button type="button" className={railButton} aria-label="Light or dark">
              <NavIcon name="theme" />
            </button>
          </ThemeMenu>
        }
        person={{ id: admin.id, name: admin.name, about: "Super admin", to: "account" }}
        onLogout={logout}
        title="Super admin"
        unread={open}
      >
        {at.page === "overview" && <Overview />}
        {at.page === "companies" && (at.id ? <CompanyPage key={at.id} id={at.id} /> : <Companies />)}
        {at.page === "plans" && <Plans />}
        {at.page === "billing" && <BillingPage />}
        {at.page === "announcements" && <Announcements />}
        {at.page === "help" && (at.id ? <HelpThread key={at.id} id={at.id} /> : <HelpList />)}
        {at.page === "activity" && <Activity />}
        {at.page === "admins" && <Admins meId={admin.id} />}
        {at.page === "account" && <Account />}
        {at.page === "appearance" && <AdminAppearance />}
      </ShellFrame>
    );
  }

  return (
    <TipProvider>
      {content}
      <OfflineNotice />
      <ConfirmHost />
      <Toaster
        theme={theme}
        position="bottom-right"
        visibleToasts={4}
        duration={4500}
        offset={{ bottom: offline ? 72 : 20 }}
        mobileOffset={{ bottom: 76 }}
        toastOptions={{
          classNames: {
            toast: "!rounded-lg !border-line !bg-raised !text-ink !shadow-pop !font-sans",
            description: "!text-soft",
          },
        }}
      />
    </TipProvider>
  );
}

function Admins({ meId }: { meId: number }) {
  const { data, error } = useQuery(adminsQuery);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const invite = useOptimistic({
    mutationFn: (json: { name: string; email: string }) => call(platform.admins.$post({ json })),
    invalidate: PLATFORM,
    onSuccess: (r) => {
      setInviting(false);
      setLink(r.link);
    },
  });
  const access = useOptimistic({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      call(platform.admins[":id"].access.$post({ param: { id: String(id) }, json: { enabled } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });
  const newLink = async (a: { name: string; email: string }) => {
    const ok = await confirmAction({
      title: `New setup link for ${a.name}?`,
      description:
        "Use it when they lost their phone or password. Their current password works until they finish.",
      confirmLabel: "Create link",
    });
    if (ok) invite.mutate({ name: a.name, email: a.email });
  };
  const change = async (a: { id: number; name: string; disabled: boolean }) => {
    const ok =
      a.disabled ||
      (await confirmAction({
        title: `Remove ${a.name}'s access?`,
        description: "They are signed out at once and can't sign in again.",
        confirmLabel: "Remove access",
        danger: true,
      }));
    if (ok) access.mutate({ id: a.id, enabled: a.disabled });
  };
  return (
    <>
      <PageHeader
        title="Super admins"
        subtitle="They can create, change and pause every company. Keep this list short."
        actions={
          <Button onClick={() => setInviting(true)}>
            <Plus /> Add super admin
          </Button>
        }
      />
      <Panel>
        {error ? (
          <EmptyState title="The super admins could not be loaded">{errorMessage(error)}</EmptyState>
        ) : !data ? (
          <LoadingRows rows={2} />
        ) : (
          <AnimatedList className="divide-y divide-line">
            {data.admins.map((a) => (
              <ListItem key={a.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
                <Avatar name={a.name} id={a.id} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate font-bold">{a.name}</span>
                    {a.id === meId && <Badge>You</Badge>}
                    {a.disabled && <Badge tone="danger">No access</Badge>}
                    {!a.disabled && !a.ready && <Badge tone="warning">Setup not finished</Badge>}
                  </div>
                  <p className="mt-0.5 flex min-w-0 flex-wrap gap-x-3 text-[13px] text-soft">
                    <span className="truncate">{a.email}</span>
                    {a.lastLoginAt && (
                      <span className="text-faint">Last sign-in {timeAgo(a.lastLoginAt)}</span>
                    )}
                  </p>
                </div>
                {a.id !== meId && (
                  <Menu>
                    <MenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${a.name}`}>
                        <MoreHorizontal />
                      </Button>
                    </MenuTrigger>
                    <MenuContent>
                      {!a.disabled && (
                        <MenuItem onSelect={() => void newLink(a)}>
                          <Link2 /> New setup link
                        </MenuItem>
                      )}
                      <MenuItem danger={!a.disabled} onSelect={() => void change(a)}>
                        {a.disabled ? <UserCheck /> : <UserX />}
                        {a.disabled ? "Restore access" : "Remove access"}
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
              </ListItem>
            ))}
          </AnimatedList>
        )}
      </Panel>
      {inviting && (
        <InviteDialog busy={invite.isPending} onInvite={invite.mutate} onClose={() => setInviting(false)} />
      )}
      {link && (
        <ShownOnce
          title="Setup link"
          description="Works once, for 24 hours. Send it privately: whoever opens it becomes that super admin."
          value={link}
          onClose={() => setLink(null)}
        />
      )}
    </>
  );
}

function InviteDialog({
  busy,
  onInvite,
  onClose,
}: {
  busy: boolean;
  onInvite: (v: { name: string; email: string }) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add super admin" size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onInvite({ name, email });
          }}
        >
          <FormGrid cols={1}>
            <Field label="Name" required>
              {(p) => (
                <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
              )}
            </Field>
            <Field label="Email" required>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              )}
            </Field>
          </FormGrid>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Create setup link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const NO_FILTER: AuditFilter = { q: "", tenantId: "", adminId: "", from: "", to: "", page: 1 };

function Activity() {
  const [f, setF] = useState<AuditFilter>(NO_FILTER);
  const [typed, setTyped] = useState("");
  const set = (patch: Partial<AuditFilter>) => setF((x) => ({ ...x, page: 1, ...patch }));
  useEffect(() => {
    const t = window.setTimeout(() => set({ q: typed }), 350);
    return () => window.clearTimeout(t);
  }, [typed]);
  const { data, error } = useQuery(auditQuery(f));
  const { data: tenants } = useQuery(tenantsQuery);
  const { data: admins } = useQuery(adminsQuery);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <PageHeader
        title="Activity"
        subtitle="Everything super admins did, and what the system did by itself."
        actions={
          <Button variant="secondary" asChild>
            <a href={auditFileUrl(f)}>
              <Download /> Excel
            </a>
          </Button>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox
          label="Search activity"
          placeholder="Search action, company or person"
          value={typed}
          onChange={setTyped}
        />
        <Select
          aria-label="Company"
          value={f.tenantId}
          onChange={(e) => set({ tenantId: e.target.value })}
          placeholder="All companies"
          options={(tenants?.tenants ?? []).map((t) => ({ value: String(t.id), label: t.name }))}
          className="w-48"
        />
        <Select
          aria-label="Super admin"
          value={f.adminId}
          onChange={(e) => set({ adminId: e.target.value })}
          placeholder="All super admins"
          options={(admins?.admins ?? []).map((a) => ({ value: String(a.id), label: a.name }))}
          className="w-44"
        />
        <Input
          aria-label="From"
          type="date"
          value={f.from}
          onChange={(e) => set({ from: e.target.value })}
          className="w-40"
        />
        <Input
          aria-label="To"
          type="date"
          value={f.to}
          onChange={(e) => set({ to: e.target.value })}
          className="w-40"
        />
      </div>
      <Panel className="mt-4 overflow-hidden">
        {error ? (
          <EmptyState title="The activity could not be loaded">{errorMessage(error)}</EmptyState>
        ) : !data ? (
          <LoadingRows rows={8} />
        ) : (
          <ActivityRows entries={data.entries} empty="No activity matches these filters" />
        )}
      </Panel>
      {data && pages > 1 && (
        <nav className="mt-4 flex items-center justify-end gap-2" aria-label="Pages">
          <span className="mr-1 text-[13px] text-soft">
            Page {f.page} of {pages}
          </span>
          <Button
            variant="secondary"
            size="icon"
            aria-label="Previous page"
            disabled={f.page <= 1}
            onClick={() => setF({ ...f, page: f.page - 1 })}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            aria-label="Next page"
            disabled={f.page >= pages}
            onClick={() => setF({ ...f, page: f.page + 1 })}
          >
            <ChevronRight />
          </Button>
        </nav>
      )}
    </>
  );
}
