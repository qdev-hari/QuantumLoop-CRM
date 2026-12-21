// The mail server emails go through, and who they come from.
import { EMAIL_EVENTS, SMTP_PRESETS, type SmtpSecurity } from "@crm/shared/email";
import { Send } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";
import { EMAIL_KEY, type EmailSetup, useUnsaved } from "./shared";

const FIELDS = [
  "host",
  "port",
  "security",
  "username",
  "fromName",
  "fromEmail",
  "replyTo",
  "dailyAt",
] as const;

export function SendingTab({ setup }: { setup: EmailSetup }) {
  const { smtp } = setup;
  const start = () => ({
    host: smtp.host,
    port: String(smtp.port),
    security: smtp.security as SmtpSecurity,
    username: smtp.username,
    fromName: smtp.fromName || setup.company,
    fromEmail: smtp.fromEmail,
    replyTo: smtp.replyTo,
    dailyAt: smtp.dailyAt,
  });
  const [form, setForm] = useState(start);
  const [password, setPassword] = useState("");
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const saved = start();
  const dirty = !!password || FIELDS.some((k) => form[k] !== saved[k]);
  useUnsaved(dirty);
  const preset = SMTP_PRESETS.find((p) => p.host === form.host);
  // The server keeps the password for this server and user only.
  const moved = (["host", "port", "security", "username"] as const).some((k) => form[k] !== saved[k]);
  const save = useOptimistic({
    mutationFn: () =>
      call(api.email.smtp.$put({ json: { ...form, port: Number(form.port) || 0, password } })),
    invalidate: [EMAIL_KEY],
    success: (r) => (r.works ? r.message : undefined),
    onSuccess: () => setPassword(""),
    silent: true,
  });
  const errors = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const text = (
    key: "host" | "username" | "fromName" | "fromEmail" | "replyTo",
    label: string,
    more: { hint?: string; placeholder?: string; required?: boolean; type?: string } = {},
  ) => (
    <Field label={label} hint={more.hint} error={errors[key]} required={more.required}>
      {(p) => (
        <Input
          {...p}
          type={more.type}
          autoComplete="off"
          placeholder={more.placeholder}
          value={form[key]}
          onChange={(e) => set({ [key]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel>
        <PanelHeader
          title="Mail server"
          description="From your email service. The password is stored encrypted and never shown again."
        />
        <form
          className="grid gap-4 p-4"
          autoComplete="off"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Field label="Email service" hint={preset?.hint ?? "Choose one to fill in its server."}>
            {(p) => (
              <Select
                {...p}
                value={preset?.id ?? ""}
                placeholder="Another service"
                onChange={(e) => {
                  const next = SMTP_PRESETS.find((x) => x.id === e.target.value);
                  if (next)
                    set({
                      host: next.host,
                      port: String(next.port),
                      security: next.security,
                      ...(next.username ? { username: next.username } : {}),
                    });
                  else set({ host: "" });
                }}
                options={SMTP_PRESETS.map((x) => ({ value: x.id, label: x.name }))}
              />
            )}
          </Field>
          <FormGrid className="items-start">
            {text("host", "Server", { placeholder: "smtp.example.com", required: true })}
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
              <Field label="Port" error={errors.port} required>
                {(p) => (
                  <Input
                    {...p}
                    inputMode="numeric"
                    maxLength={5}
                    value={form.port}
                    onChange={(e) => set({ port: e.target.value.replace(/\D/g, "") })}
                  />
                )}
              </Field>
              <Field label="Security" error={errors.security}>
                {(p) => (
                  <Select
                    {...p}
                    value={form.security}
                    onChange={(e) => set({ security: e.target.value as SmtpSecurity })}
                    options={[
                      { value: "starttls", label: "STARTTLS (587)" },
                      { value: "tls", label: "SSL/TLS (465)" },
                      ...(setup.plainAllowed ? [{ value: "none", label: "None (testing)" }] : []),
                    ]}
                  />
                )}
              </Field>
            </div>
            {text("username", "User name")}
            <Field
              label="Password or key"
              hint={
                smtp.hasPassword && !moved
                  ? "One is saved. Leave this blank to keep it."
                  : "Encrypted when saved."
              }
              error={errors.password}
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="new-password"
                  placeholder={smtp.hasPassword && !moved ? "••••••••" : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            {text("fromName", "Sender name")}
            {text("fromEmail", "Sender address", {
              type: "email",
              placeholder: "notifications@example.com",
              hint: "Your email service must allow this address or its domain.",
              required: true,
            })}
            {text("replyTo", "Replies go to", { type: "email", hint: "Blank: the sender address." })}
            <Field
              label="Daily task list goes at"
              hint="India time, on your working days."
              error={errors.dailyAt}
            >
              {(p) => (
                <Input
                  {...p}
                  type="time"
                  value={form.dailyAt}
                  onChange={(e) => set({ dailyAt: e.target.value })}
                />
              )}
            </Field>
          </FormGrid>
          {save.isError && !Object.keys(errors).length && (
            <p className="text-[13px] font-semibold text-danger" role="alert">
              {errorMessage(save.error)}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={save.isPending} disabled={!dirty && !!smtp.checkedAt}>
              {dirty || !smtp.host ? "Save and check" : "Check again"}
            </Button>
            {dirty ? <p className="text-[13px] text-soft">Not saved yet.</p> : <Status smtp={smtp} />}
          </div>
        </form>
      </Panel>
      <TestPanel setup={setup} blocked={dirty} />
    </div>
  );
}

function Status({ smtp }: { smtp: EmailSetup["smtp"] }) {
  if (smtp.lastError)
    return (
      <p className="min-w-0 flex-1 text-[13px] font-semibold text-danger" role="alert">
        {smtp.lastError}
      </p>
    );
  if (smtp.checkedAt)
    return (
      <p className="text-[13px] font-semibold text-success">
        The connection works. Checked {formatDateTime(smtp.checkedAt)}.
      </p>
    );
  return <p className="text-[13px] text-soft">Not set up yet.</p>;
}

function TestPanel({ setup, blocked }: { setup: EmailSetup; blocked: boolean }) {
  const me = useMe();
  const [to, setTo] = useState(me.email ?? "");
  const [kind, setKind] = useState("task_assigned");
  const send = useOptimistic({
    mutationFn: () => call(api.email.test.$post({ json: { to, kind } })),
    invalidate: [EMAIL_KEY],
    success: (r) => r.message,
    silent: true,
  });
  const ready = !!setup.smtp.host && !blocked;
  return (
    <Panel>
      <PanelHeader title="Send a test" description="A real email, with example details." />
      <form
        className="grid gap-4 p-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Field label="To" required>
          {(p) => <Input {...p} type="email" value={to} onChange={(e) => setTo(e.target.value)} />}
        </Field>
        <Field label="Which email">
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              options={EMAIL_EVENTS.filter((e) => setup.events.some((x) => x.kind === e.kind)).map((e) => ({
                value: e.kind,
                label: `${e.group}: ${e.label}`,
              }))}
            />
          )}
        </Field>
        {send.isError && (
          <p className="text-[13px] font-semibold text-danger" role="alert">
            {errorMessage(send.error)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" loading={send.isPending} disabled={!ready || !to.trim()}>
            <Send /> Send test
          </Button>
          {!ready && (
            <p className="text-[13px] text-soft">
              {blocked ? "Save your changes first." : "Set up the mail server first."}
            </p>
          )}
        </div>
      </form>
    </Panel>
  );
}
