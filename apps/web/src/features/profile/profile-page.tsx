import { employmentLabel } from "@crm/shared/people";
import { timeAgo } from "@crm/shared/time";
import { queryOptions, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Camera, Laptop, MessageSquare, Pencil, Smartphone, Trash2, UserCheck, UserX } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { api, call, errorMessage, upload } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { DIRECTORY_KEY, presenceLabel } from "@/lib/people";
import { useOptimistic } from "@/lib/query";
import { formatDateTime, formatDay } from "@/lib/utils";
import { MyEmails } from "../email/my-emails";
import { CalendarPanel } from "./calendar-panel";
import { PasswordForm } from "./password-form";

const fetchProfile = (id: number) => call(api.profiles[":id"].$get({ param: { id: String(id) } }));
const fetchSessions = () => call(api.profiles.me.sessions.$get());

export type Profile = Awaited<ReturnType<typeof fetchProfile>>["profile"];
type Session = Awaited<ReturnType<typeof fetchSessions>>["sessions"][number];

export const profileKey = (id: number) => ["profile", String(id)] as const;
export const profileQuery = (id: number) =>
  queryOptions({ queryKey: profileKey(id), queryFn: () => fetchProfile(id), staleTime: 30_000 });
const sessionsQuery = queryOptions({ queryKey: ["my-sessions"], queryFn: fetchSessions });

const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

/** "03-09" → "9 March" */
function birthdayLabel(monthDay: string | null) {
  if (!monthDay) return null;
  return formatDay(`2000-${monthDay}`, { year: undefined, weekday: undefined, month: "long" });
}

/** Crop the middle square of a photo and shrink it, so uploads are small and all the same shape. */
async function squareJpeg(file: File, size = 384): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("This browser cannot prepare the picture.");
  g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("The picture could not be prepared."))),
      "image/jpeg",
      0.9,
    ),
  );
}

export function ProfilePage({ id }: { id: number }) {
  const me = useMe();
  const qc = useQueryClient();
  const { data } = useSuspenseQuery(profileQuery(id));
  const p = data.profile;
  const mine = p.id === me.id;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const keys = [profileKey(id), [...DIRECTORY_KEY], ["users"], ["me"]];
  const refresh = () => {
    for (const key of keys) qc.invalidateQueries({ queryKey: key });
  };

  const choosePicture = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return void toast.error("Choose a photo (JPEG, PNG or WebP).");
    setBusy(true);
    try {
      const form = new FormData();
      form.set("photo", await squareJpeg(file), "avatar.jpg");
      const r = await upload<{ message: string }>(`/profiles/${id}/avatar`, form);
      toast.success(r.message);
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const removePicture = useOptimistic({
    mutationFn: () => call(api.profiles[":id"].avatar.$delete({ param: { id: String(id) } })),
    invalidate: keys,
    success: (r) => r.message,
  });
  const setActive = useOptimistic({
    mutationFn: (active: boolean) =>
      call(
        active
          ? api.profiles[":id"].reactivate.$post({ param: { id: String(id) } })
          : api.profiles[":id"].deactivate.$post({ param: { id: String(id) } }),
      ),
    invalidate: keys,
    success: (r) => r.message,
  });

  const status = p.active ? presenceLabel(p) : "Deactivated";

  return (
    <div className="grid gap-4">
      <PageHeader title={mine ? "My profile" : p.name} />
      <Panel className="p-4 sm:p-6">
        <div className="flex min-w-0 flex-col items-center gap-4 text-center sm:flex-row sm:items-start sm:gap-6 sm:text-left">
          <div className="relative shrink-0">
            <Avatar name={p.name} id={p.id} size="xl" presence={p.active} />
            {p.canEdit && (
              <>
                <input
                  ref={picker}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden
                  onChange={(e) => {
                    choosePicture(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Button
                  size="icon"
                  variant="secondary"
                  className="absolute -bottom-1 -right-1 rounded-full shadow-card"
                  aria-label={p.avatar ? "Change picture" : "Add a picture"}
                  title={p.avatar ? "Change picture" : "Add a picture"}
                  loading={busy}
                  onClick={() => picker.current?.click()}
                >
                  <Camera />
                </Button>
              </>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-[22px] font-bold leading-tight tracking-tight">{p.name}</h2>
            <p className="mt-1 text-[14px] text-soft">{p.roles.join(", ")}</p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              {status && (
                <Badge tone={!p.active ? "danger" : p.online ? "success" : "neutral"}>{status}</Badge>
              )}
              {mine && <Badge tone="accent">You</Badge>}
            </div>
            <div className="mt-4 flex flex-wrap justify-center gap-2 sm:justify-start">
              {!mine && p.active && (
                <Button asChild size="sm">
                  <Link to="/chat/$peerId" params={{ peerId: String(p.id) }}>
                    <MessageSquare /> Message
                  </Link>
                </Button>
              )}
              {p.canEdit && (
                <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                  <Pencil /> Edit details
                </Button>
              )}
              {p.canEdit && p.avatar && (
                <Button
                  variant="ghost"
                  size="sm"
                  loading={removePicture.isPending}
                  onClick={() => removePicture.mutate(undefined)}
                >
                  <Trash2 /> Remove picture
                </Button>
              )}
              {p.canManage && !mine && (
                <Button
                  variant="ghost"
                  size="sm"
                  className={p.active ? "text-danger" : undefined}
                  loading={setActive.isPending}
                  onClick={async () => {
                    if (!p.active) return setActive.mutate(true);
                    const ok = await confirmAction({
                      title: `Deactivate ${p.name}?`,
                      description:
                        "They are signed out everywhere and cannot sign in. Their leads, tasks and messages are kept, and you can reactivate them later.",
                      confirmLabel: "Deactivate",
                      danger: true,
                    });
                    if (ok) setActive.mutate(false);
                  }}
                >
                  {p.active ? <UserX /> : <UserCheck />} {p.active ? "Deactivate" : "Reactivate"}
                </Button>
              )}
            </div>
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader title="Contact and work" />
          <Facts
            className="p-4"
            items={[
              ["Email", p.email],
              ["Phone", p.phone],
              ...(p.designation ? [["Designation", p.designation] as const] : []),
              ...(p.department ? [["Department", p.department] as const] : []),
              ["Birthday", birthdayLabel(p.birthday)],
              ["Joined", p.joinedOn ? formatDay(p.joinedOn) : null],
              ...(p.branch ? [["Branch", p.region ? `${p.branch}, ${p.region}` : p.branch] as const] : []),
              ...(p.reportsTo ? [["Reports to", p.reportsTo] as const] : []),
              ...(p.territory ? [["Territory", p.territory] as const] : []),
            ]}
          />
        </Panel>
        {p.private && (
          <Panel>
            <PanelHeader
              title="Private details"
              description={
                mine ? "Only you and managers see these." : "Only this person and managers see these."
              }
            />
            <Facts
              className="p-4"
              items={[
                ["Date of birth", p.private.dob ? formatDay(p.private.dob) : null],
                ["Employee ID", p.private.employeeCode],
                ["Employment type", employmentLabel(p.private.employmentType)],
                ["Alternate number", p.private.altPhone],
                ["Residential address", p.private.homeAddress],
                ["Blood group", p.private.bloodGroup],
                ["Emergency contact", p.private.emergencyName],
                ["Emergency phone", p.private.emergencyPhone],
                [
                  "Documents verified",
                  p.private.documents
                    ? `${p.private.documents.label}${p.private.documents.by ? ` · by ${p.private.documents.by}` : ""}${p.private.documents.at ? `, ${formatDay(p.private.documents.at.slice(0, 10))}` : ""}`
                    : null,
                ],
                ["Last sign-in", p.private.lastLoginAt ? formatDateTime(p.private.lastLoginAt) : null],
              ]}
            />
          </Panel>
        )}
      </div>

      {mine && p.hasPassword && (
        <Panel>
          <PanelHeader title="Password" description="Changing it signs out your other devices." />
          <div className="max-w-sm p-4">
            <PasswordForm />
          </div>
        </Panel>
      )}
      {mine && <MyEmails />}
      {mine && <CalendarPanel />}
      {mine && <Sessions />}
      {editing && <EditDialog profile={p} onClose={() => setEditing(false)} invalidate={keys} />}
    </div>
  );
}

function EditDialog({
  profile: p,
  onClose,
  invalidate,
}: {
  profile: Profile;
  onClose: () => void;
  invalidate: Array<readonly unknown[]>;
}) {
  const [form, setForm] = useState({
    name: p.name,
    phone: p.phone ?? "",
    dob: p.private?.dob ?? "",
    joinedOn: p.joinedOn ?? "",
    employeeCode: p.private?.employeeCode ?? "",
    bloodGroup: p.private?.bloodGroup ?? "",
    emergencyName: p.private?.emergencyName ?? "",
    emergencyPhone: p.private?.emergencyPhone ?? "",
    altPhone: p.private?.altPhone ?? "",
    homeAddress: p.private?.homeAddress ?? "",
  });
  const upd = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useOptimistic({
    mutationFn: () => {
      const { name, joinedOn, employeeCode, ...own } = form;
      // The name, joining date and employee ID are only sent by a manager; the server refuses them otherwise.
      const json = p.canManage ? { ...own, name, joinedOn, employeeCode } : own;
      return call(api.profiles[":id"].$patch({ param: { id: String(p.id) }, json }));
    },
    invalidate: invalidate.map((k) => [...k]),
    success: "Profile saved.",
    onSuccess: onClose,
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Edit details" size="lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <FormGrid cols={2}>
            {p.canManage && (
              <Field label="Name" required>
                {(f) => (
                  <Input {...f} value={form.name} onChange={(e) => upd({ name: e.target.value })} required />
                )}
              </Field>
            )}
            <Field label="Phone">
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  value={form.phone}
                  onChange={(e) => upd({ phone: e.target.value })}
                />
              )}
            </Field>
            <Field label="Date of birth" hint="Colleagues see the day and month, never the year.">
              {(f) => (
                <Input {...f} type="date" value={form.dob} onChange={(e) => upd({ dob: e.target.value })} />
              )}
            </Field>
            <Field label="Blood group">
              {(f) => (
                <Select
                  {...f}
                  value={form.bloodGroup}
                  onChange={(e) => upd({ bloodGroup: e.target.value })}
                  placeholder="Not set"
                  options={BLOOD_GROUPS.map((g) => ({ value: g, label: g }))}
                />
              )}
            </Field>
            <Field label="Alternate number">
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  maxLength={30}
                  value={form.altPhone}
                  onChange={(e) => upd({ altPhone: e.target.value })}
                />
              )}
            </Field>
            <Field label="Residential address" className="sm:col-span-2">
              {(f) => (
                <Textarea
                  {...f}
                  rows={2}
                  maxLength={500}
                  value={form.homeAddress}
                  onChange={(e) => upd({ homeAddress: e.target.value })}
                />
              )}
            </Field>
            <Field label="Emergency contact name">
              {(f) => (
                <Input
                  {...f}
                  value={form.emergencyName}
                  onChange={(e) => upd({ emergencyName: e.target.value })}
                />
              )}
            </Field>
            <Field label="Emergency contact phone">
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  value={form.emergencyPhone}
                  onChange={(e) => upd({ emergencyPhone: e.target.value })}
                />
              )}
            </Field>
            {p.canManage && (
              <>
                <Field label="Date of joining">
                  {(f) => (
                    <Input
                      {...f}
                      type="date"
                      value={form.joinedOn}
                      onChange={(e) => upd({ joinedOn: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Employee ID">
                  {(f) => (
                    <Input
                      {...f}
                      value={form.employeeCode}
                      onChange={(e) => upd({ employeeCode: e.target.value })}
                    />
                  )}
                </Field>
              </>
            )}
          </FormGrid>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Chrome on Windows" from a user-agent string; good enough to tell your devices apart. */
function deviceLabel(ua: string | null) {
  if (!ua) return { name: "Unknown device", phone: false };
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return { name: os ? `${browser} on ${os}` : browser, phone: os === "Android" || os === "iOS" };
}

function Sessions() {
  const { data } = useQuery(sessionsQuery);
  const list = data?.sessions ?? [];
  const end = useOptimistic({
    mutationFn: (s: Session) =>
      call(api.profiles.me.sessions[":handle"].$delete({ param: { handle: s.id } })),
    apply: (s) => [
      [
        [...sessionsQuery.queryKey],
        (old: { sessions: Session[] }) => ({ sessions: old.sessions.filter((x) => x.id !== s.id) }),
      ],
    ],
    invalidate: [[...sessionsQuery.queryKey]],
    success: "Signed out of that device.",
  });
  const endOthers = useOptimistic({
    mutationFn: () => call(api.profiles.me.sessions["sign-out-others"].$post()),
    invalidate: [[...sessionsQuery.queryKey]],
    success: (r) =>
      r.signedOut
        ? `Signed out of ${r.signedOut} other ${r.signedOut === 1 ? "device" : "devices"}.`
        : "No other devices were signed in.",
  });

  return (
    <Panel>
      <PanelHeader
        title="Where you're signed in"
        description="Each browser or device that is signed in to your account."
        actions={
          list.length > 1 && (
            <Button
              variant="secondary"
              size="sm"
              loading={endOthers.isPending}
              onClick={async () => {
                const ok = await confirmAction({
                  title: "Sign out of all other devices?",
                  description: "This device stays signed in.",
                  confirmLabel: "Sign out others",
                  danger: true,
                });
                if (ok) endOthers.mutate(undefined);
              }}
            >
              Sign out others
            </Button>
          )
        }
      />
      <ul className="grid min-w-0">
        {list.map((s) => {
          const device = deviceLabel(s.userAgent);
          return (
            <li
              key={s.id}
              className="flex min-h-14 min-w-0 items-center gap-3 border-b border-line px-4 py-2 last:border-b-0"
            >
              <span
                className="grid size-9 shrink-0 place-items-center rounded-full bg-panel-tint text-soft"
                aria-hidden
              >
                {device.phone ? <Smartphone className="size-[18px]" /> : <Laptop className="size-[18px]" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{device.name}</span>
                <span className="block truncate text-[12.5px] text-soft">
                  Active {timeAgo(s.lastSeenAt)} · signed in {formatDateTime(s.createdAt)}
                </span>
              </span>
              {s.current ? (
                <Badge tone="success">This device</Badge>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => end.mutate(s)}>
                  Sign out
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
