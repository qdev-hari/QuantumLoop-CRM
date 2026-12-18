// A super admin's own account: name, password, a new phone for codes, and where they are signed in.
import { useQuery } from "@tanstack/react-query";
import { KeyRound, LogOut, Smartphone } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/shell-frame";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input } from "@/components/ui/field";
import { ApiError, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { accountQuery, adminMe, PLATFORM, platform } from "./api";
import { LoadingRows, when } from "./bits";

const codeInput = {
  inputMode: "numeric",
  autoComplete: "one-time-code",
  maxLength: 6,
  placeholder: "6 digits",
} as const;
const digits = (s: string) => s.replace(/\D/g, "");

/** "Chrome on Windows" from a browser's description of itself. */
function device(ua: string | null) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "A browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iPhone"
        : /Mac OS/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

export function Account() {
  const { data, error } = useQuery(accountQuery);
  const [name, setName] = useState<string | null>(null);
  const [password, setPassword] = useState(false);
  const [phone, setPhone] = useState(false);
  const rename = useOptimistic({
    mutationFn: (n: string) => call(platform.account.name.$put({ json: { name: n } })),
    invalidate: [...PLATFORM, adminMe.queryKey],
    success: (r) => r.message,
    onSuccess: () => setName(null),
  });
  const end = useOptimistic({
    mutationFn: (handle: string) => call(platform.account.sessions[":handle"].$delete({ param: { handle } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data)
    return (
      <Panel className="overflow-hidden">
        <LoadingRows rows={3} />
      </Panel>
    );
  return (
    <>
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <Avatar name={data.admin.name} id={data.admin.id} size="lg" />
            <span className="min-w-0 break-words">{data.admin.name}</span>
          </span>
        }
        subtitle={data.admin.email}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader title="Name" description="Shown in the activity record and on help replies." />
          <form
            className="flex flex-wrap gap-2 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              rename.mutate(name ?? data.admin.name);
            }}
          >
            <Input
              aria-label="Name"
              value={name ?? data.admin.name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="secondary" loading={rename.isPending} disabled={name === null}>
              Save
            </Button>
          </form>
        </Panel>
        <Panel>
          <PanelHeader
            title="Signing in"
            description="Your password and a code from your authenticator app."
          />
          <div className="flex flex-wrap gap-2 p-4">
            <Button variant="secondary" onClick={() => setPassword(true)}>
              <KeyRound /> Change password
            </Button>
            <Button variant="secondary" onClick={() => setPhone(true)}>
              <Smartphone /> Move to a new phone
            </Button>
          </div>
        </Panel>
      </div>
      <Panel className="mt-4">
        <PanelHeader title="Where you are signed in" description="Each sign-in lasts 12 hours." />
        <ul className="divide-y divide-line">
          {data.sessions.map((s) => (
            <li key={s.handle} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-[13.5px]">
              <span className="min-w-0 flex-1 basis-60">
                <span className="font-semibold">{device(s.userAgent)}</span>{" "}
                {s.current && <Badge tone="accent">This one</Badge>}
                <span className="block text-soft">
                  Since {when(s.createdAt)} · until {when(s.expiresAt)}
                </span>
              </span>
              {!s.current && (
                <Button size="sm" variant="secondary" onClick={() => end.mutate(s.handle)}>
                  <LogOut /> Sign out there
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      {password && <PasswordDialog onClose={() => setPassword(false)} />}
      {phone && <PhoneDialog onClose={() => setPhone(false)} />}
    </>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ current: "", next: "", again: "", code: "" });
  const save = useOptimistic({
    mutationFn: () =>
      call(platform.account.password.$put({ json: { current: f.current, next: f.next, code: f.code } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const mismatch = f.again !== "" && f.again !== f.next;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Change password" description="Your other sessions are signed out." size="sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!mismatch) save.mutate(undefined);
          }}
        >
          <FormGrid cols={1}>
            <Field label="Current password" error={fields.password} required>
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="current-password"
                  value={f.current}
                  onChange={(e) => setF({ ...f, current: e.target.value })}
                  autoFocus
                />
              )}
            </Field>
            <Field label="New password" hint="At least 12 characters." error={fields.next} required>
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="new-password"
                  value={f.next}
                  onChange={(e) => setF({ ...f, next: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="New password again"
              error={mismatch ? "The passwords are different." : null}
              required
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="new-password"
                  value={f.again}
                  onChange={(e) => setF({ ...f, again: e.target.value })}
                />
              )}
            </Field>
            <Field label="Code from your app" error={fields.code} required>
              {(p) => (
                <Input
                  {...p}
                  {...codeInput}
                  value={f.code}
                  onChange={(e) => setF({ ...f, code: digits(e.target.value) })}
                />
              )}
            </Field>
          </FormGrid>
          {save.isError && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(save.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              Change password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PhoneDialog({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ password: "", code: "", newCode: "" });
  const [started, setStarted] = useState<{ secret: string; proof: string; uri: string } | null>(null);
  const start = useOptimistic({
    mutationFn: () =>
      call(platform.account.authenticator.$post({ json: { password: f.password, code: f.code } })),
    onSuccess: setStarted,
    silent: true,
  });
  const confirm = useOptimistic({
    mutationFn: () =>
      call(
        platform.account.authenticator.confirm.$post({ json: { proof: started!.proof, code: f.newCode } }),
      ),
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const err = started ? confirm.error : start.error;
  const fields = err instanceof ApiError ? (err.fields ?? {}) : {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Move to a new phone"
        description="Codes from the old app stop working once the new one is set up."
        size="sm"
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (started) confirm.mutate(undefined);
            else start.mutate(undefined);
          }}
        >
          {!started ? (
            <FormGrid cols={1}>
              <Field label="Your password" error={fields.password} required>
                {(p) => (
                  <Input
                    {...p}
                    type="password"
                    autoComplete="current-password"
                    value={f.password}
                    onChange={(e) => setF({ ...f, password: e.target.value })}
                    autoFocus
                  />
                )}
              </Field>
              <Field label="Code from your current app" error={fields.code} required>
                {(p) => (
                  <Input
                    {...p}
                    {...codeInput}
                    value={f.code}
                    onChange={(e) => setF({ ...f, code: digits(e.target.value) })}
                  />
                )}
              </Field>
            </FormGrid>
          ) : (
            <>
              <div className="grid gap-2 rounded-control border border-line bg-panel-tint p-3.5 text-[13px] leading-[1.5]">
                <p>
                  In the app on the new phone, choose <b>Enter a setup key</b>, then type this key. Pick{" "}
                  <b>Time based</b> if it asks.
                </p>
                <p className="select-all break-words font-mono text-[15px] font-bold tracking-wide">
                  {started.secret.match(/.{4}/g)!.join(" ")}
                </p>
                <a href={started.uri} className="font-semibold text-link hover:underline">
                  On that phone? Open it in your app
                </a>
              </div>
              <Field label="Code the new app shows now" error={fields.code} required>
                {(p) => (
                  <Input
                    {...p}
                    {...codeInput}
                    value={f.newCode}
                    onChange={(e) => setF({ ...f, newCode: digits(e.target.value) })}
                    autoFocus
                  />
                )}
              </Field>
            </>
          )}
          {err && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(err)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={start.isPending || confirm.isPending}>
              {started ? "Finish" : "Next"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
