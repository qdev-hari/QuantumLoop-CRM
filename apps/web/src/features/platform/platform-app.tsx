// The super admin site: companies, super admins and the record of what they did.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Link2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Toaster, toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { OfflineNotice } from "@/components/layout/offline-notice";
import { Button } from "@/components/ui/button";
import { ConfirmHost, confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel } from "@/components/ui/display";
import { Field, FormGrid, Input } from "@/components/ui/field";
import { call, errorMessage, setUnauthorizedHandler } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { adminMe, adminsQuery, auditQuery, platform } from "./api";
import { Companies } from "./companies";
import { Setup, SignIn } from "./sign-in";

const PAGES = { companies: "Companies", admins: "Super admins", activity: "Activity" } as const;
type Page = keyof typeof PAGES;

function readHash() {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("setup=")) return { setup: hash.slice(6), page: "companies" as Page };
  return { setup: null, page: (hash in PAGES ? hash : "companies") as Page };
}

export function PlatformApp() {
  const qc = useQueryClient();
  const [theme] = useTheme();
  const [at, setAt] = useState(readHash);
  const me = useQuery(adminMe);
  useEffect(() => {
    document.title = "Super admin";
    setUnauthorizedHandler(() => qc.setQueryData(adminMe.queryKey, { admin: null }));
    const read = () => setAt(readHash());
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [qc]);

  const logout = async () => {
    await call(platform.logout.$post());
    qc.removeQueries({ queryKey: ["platform"] });
    qc.setQueryData(adminMe.queryKey, { admin: null });
  };

  let content: React.ReactNode = null;
  const admin = me.data?.admin;
  if (at.setup)
    content = (
      <Setup
        token={at.setup}
        onDone={() => {
          window.location.hash = "companies";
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
  else if (admin)
    content = (
      <div className="min-h-dvh">
        <header className="border-b border-line bg-panel">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5">
            <span className="text-[15px] font-bold">Super admin</span>
            <nav className="flex min-w-0 flex-1 flex-wrap gap-1" aria-label="Super admin">
              {Object.entries(PAGES).map(([key, label]) => (
                <a
                  key={key}
                  href={`#${key}`}
                  aria-current={at.page === key ? "page" : undefined}
                  className={cn(
                    "rounded-control px-3 py-1.5 text-[13.5px] font-semibold no-underline",
                    at.page === key
                      ? "bg-accent-soft text-accent"
                      : "text-soft hover:bg-panel-tint hover:text-ink",
                  )}
                >
                  {label}
                </a>
              ))}
            </nav>
            <span className="text-[13px] text-soft">{admin.name}</span>
            <Button variant="ghost" onClick={logout}>
              Sign out
            </Button>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-6">
          {at.page === "companies" && <Companies />}
          {at.page === "admins" && <Admins meId={admin.id} />}
          {at.page === "activity" && <Activity />}
        </main>
      </div>
    );

  return (
    <>
      {content}
      <OfflineNotice />
      <ConfirmHost />
      <Toaster theme={theme} position="bottom-right" duration={5000} />
    </>
  );
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

function Admins({ meId }: { meId: number }) {
  const { data, error } = useQuery(adminsQuery);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const keys = [
    ["platform", "admins"],
    ["platform", "audit"],
  ];
  const invite = useOptimistic({
    mutationFn: (json: { name: string; email: string }) => call(platform.admins.$post({ json })),
    invalidate: keys,
    onSuccess: (r) => {
      setInviting(false);
      setLink(r.link);
    },
  });
  const access = useOptimistic({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      call(platform.admins[":id"].access.$post({ param: { id: String(id) }, json: { enabled } })),
    invalidate: keys,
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
        <Dialog open onOpenChange={(o) => !o && setLink(null)}>
          <DialogContent
            title="Setup link"
            description="Works once, for 24 hours. Send it privately: whoever opens it becomes that super admin."
          >
            <p className="select-all break-all rounded-control border border-line bg-panel-tint p-3 font-mono text-[13px]">
              {link}
            </p>
            <DialogFooter>
              <Button
                onClick={() =>
                  navigator.clipboard.writeText(link).then(
                    () => toast.success("Copied."),
                    () => toast.error("Select the link and copy it."),
                  )
                }
              >
                <Copy /> Copy link
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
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

const LABELS: Record<string, string> = {
  name: "name",
  modules: "modules",
  maxUsers: "user limit",
  emailDomain: "email domain",
  notes: "notes",
};
function detail(d: Record<string, unknown>) {
  if (d.after && typeof d.after === "object")
    return `Changed: ${Object.keys(d.after)
      .map((k) => LABELS[k] ?? k)
      .join(", ")}`;
  if (typeof d.reason === "string") return d.reason;
  if (typeof d.for === "string") return d.for;
  return "";
}

function Activity() {
  const { data, error } = useQuery(auditQuery);
  return (
    <>
      <PageHeader title="Activity" subtitle="The last 200 things super admins did." />
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        <ul className="divide-y divide-line">
          {data?.entries.map((e) => (
            <li key={e.id} className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 px-4 py-2.5 text-[13.5px]">
              <span className="tabular w-44 shrink-0 text-faint">{when(e.createdAt)}</span>
              <span className="min-w-0 flex-1 basis-64 break-words">
                <b>{e.adminName}</b> · {e.action}
                {e.tenantName && ` · ${e.tenantName}`}
                {detail(e.details) && <span className="block text-soft">{detail(e.details)}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
