// The super admin site: companies, plans and billing, announcements, help requests, super admins, the record
// of what they did, and one's own account.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Link2, LogOut, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { OfflineNotice } from "@/components/layout/offline-notice";
import { Button } from "@/components/ui/button";
import { ConfirmHost, confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, Skeleton } from "@/components/ui/display";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import { call, errorMessage, setUnauthorizedHandler } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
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
import { BillingPage } from "./billing-page";
import { detail, ShownOnce, when } from "./bits";
import { Companies } from "./companies";
import { CompanyPage } from "./company-page";
import { HelpList, HelpThread } from "./help";
import { Overview } from "./overview";
import { Plans } from "./plans";
import { Setup, SignIn } from "./sign-in";

const PAGES = {
  overview: "Overview",
  companies: "Companies",
  plans: "Plans",
  billing: "Billing",
  announcements: "Announcements",
  help: "Help requests",
  activity: "Activity",
  admins: "Super admins",
  account: "My account",
} as const;
type Page = keyof typeof PAGES;
type At = { setup: string | null; page: Page; id: number | null };

/** "#company/12", "#help/3" or a page's name. */
function readHash(): At {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("setup=")) return { setup: hash.slice(6), page: "overview", id: null };
  const [name = "", rest] = hash.split("/");
  const id = rest && /^\d+$/.test(rest) ? Number(rest) : null;
  if (name === "company" && id) return { setup: null, page: "companies", id };
  if (name === "help" && id) return { setup: null, page: "help", id };
  return { setup: null, page: (name in PAGES ? name : "overview") as Page, id: null };
}

export function PlatformApp() {
  const qc = useQueryClient();
  const [theme] = useTheme();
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
    content = (
      <div className="min-h-dvh">
        <header className="border-b border-line bg-panel">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
            <span className="mr-auto text-[15px] font-bold lg:mr-0">Super admin</span>
            <nav
              className="order-last -mx-1 flex w-full min-w-0 gap-0.5 overflow-x-auto pb-1 lg:order-none lg:mx-0 lg:w-auto lg:flex-1 lg:flex-wrap lg:pb-0"
              aria-label="Super admin"
            >
              {(Object.entries(PAGES) as Array<[Page, string]>)
                .filter(([key]) => key !== "account")
                .map(([key, label]) => (
                  <a
                    key={key}
                    href={`#${key}`}
                    aria-current={at.page === key ? "page" : undefined}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control px-2.5 py-1.5 text-[13.5px] font-semibold no-underline",
                      at.page === key
                        ? "bg-accent-soft text-accent"
                        : "text-soft hover:bg-panel-tint hover:text-ink",
                    )}
                  >
                    {label}
                    {key === "help" && open > 0 && (
                      <span className="tabular grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#e31e24] px-[5px] text-[10.5px] font-bold text-white">
                        {open}
                      </span>
                    )}
                  </a>
                ))}
            </nav>
            <a
              href="#account"
              aria-current={at.page === "account" ? "page" : undefined}
              className="text-[13px] font-semibold text-soft no-underline hover:text-ink"
            >
              {admin.name}
            </a>
            <Button variant="ghost" size="sm" onClick={logout}>
              <LogOut /> Sign out
            </Button>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6">
          {at.page === "overview" && <Overview />}
          {at.page === "companies" && (at.id ? <CompanyPage id={at.id} /> : <Companies />)}
          {at.page === "plans" && <Plans />}
          {at.page === "billing" && <BillingPage />}
          {at.page === "announcements" && <Announcements />}
          {at.page === "help" && (at.id ? <HelpThread id={at.id} /> : <HelpList />)}
          {at.page === "activity" && <Activity />}
          {at.page === "admins" && <Admins meId={admin.id} />}
          {at.page === "account" && <Account />}
        </main>
      </div>
    );
  }

  return (
    <>
      {content}
      <OfflineNotice />
      <ConfirmHost />
      <Toaster theme={theme} position="bottom-right" duration={5000} />
    </>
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
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        <ul className="divide-y divide-line">
          {data?.admins.map((a) => (
            <li key={a.id} className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 basis-64">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">{a.name}</span>
                  {a.id === meId && <Badge tone="accent">You</Badge>}
                  {a.disabled && <Badge tone="danger">No access</Badge>}
                  {!a.disabled && !a.ready && <Badge tone="warning">Setup not finished</Badge>}
                </div>
                <p className="truncate text-[13px] text-soft">
                  {a.email}
                  {a.lastLoginAt && ` · last sign-in ${when(a.lastLoginAt)}`}
                </p>
              </div>
              {a.id !== meId && !a.disabled && (
                <Button variant="secondary" onClick={() => newLink(a)}>
                  <Link2 /> New setup link
                </Button>
              )}
              {a.id !== meId && (
                <Button variant={a.disabled ? "secondary" : "danger"} onClick={() => change(a)}>
                  {a.disabled ? "Restore access" : "Remove access"}
                </Button>
              )}
            </li>
          ))}
        </ul>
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
        <Input
          aria-label="Search activity"
          placeholder="Search"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="min-w-0 flex-1 basis-48"
        />
        <Select
          aria-label="Company"
          value={f.tenantId}
          onChange={(e) => set({ tenantId: e.target.value })}
          placeholder="Every company"
          options={(tenants?.tenants ?? []).map((t) => ({ value: String(t.id), label: t.name }))}
          className="w-48"
        />
        <Select
          aria-label="Super admin"
          value={f.adminId}
          onChange={(e) => set({ adminId: e.target.value })}
          placeholder="Everyone"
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
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && (
          <div className="p-4">
            <Skeleton />
          </div>
        )}
        {data && !data.entries.length && <p className="px-4 py-6 text-center text-soft">Nothing matches.</p>}
        <ul className="divide-y divide-line">
          {data?.entries.map((e) => (
            <li key={e.id} className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 px-4 py-2.5 text-[13.5px]">
              <span className="tabular w-44 shrink-0 text-faint">{when(e.createdAt)}</span>
              <span className="min-w-0 flex-1 basis-64 break-words">
                <b>{e.adminName}</b> · {e.action}
                {e.tenantName &&
                  (e.tenantId ? (
                    <>
                      {" · "}
                      <a href={`#company/${e.tenantId}`}>{e.tenantName}</a>
                    </>
                  ) : (
                    ` · ${e.tenantName}`
                  ))}
                {detail(e.details) && <span className="block text-soft">{detail(e.details)}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      {data && pages > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-[13px]">
          <span className="tabular text-soft">
            Page {f.page} of {pages} · {data.total} entries
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={f.page <= 1}
            onClick={() => setF({ ...f, page: f.page - 1 })}
          >
            Newer
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={f.page >= pages}
            onClick={() => setF({ ...f, page: f.page + 1 })}
          >
            Older
          </Button>
        </div>
      )}
    </>
  );
}
