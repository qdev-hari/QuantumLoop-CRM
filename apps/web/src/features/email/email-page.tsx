// Administration → Email notifications, for managers. docs/EMAIL.md explains how it works.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel, Skeleton } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { DesignTab } from "./design-tab";
import { EmailsTab } from "./emails-tab";
import { SendingTab } from "./sending-tab";
import { SentTab } from "./sent-tab";
import { EMAIL_KEY, type EmailSetup, emailQuery } from "./shared";

export const EMAIL_TABS = ["emails", "design", "sending", "sent"] as const;
export type EmailTab = (typeof EMAIL_TABS)[number];

export function EmailPage({ tab, email }: { tab?: EmailTab; email?: string }) {
  const navigate = useNavigate();
  const { data: setup, error } = useQuery(emailQuery);
  // Nothing can be sent before this, so a company starts there.
  const at = tab ?? (setup && !setup.smtp.host ? "sending" : "emails");
  return (
    <>
      <PageHeader
        title="Email notifications"
        subtitle="Which emails your CRM sends, what they say and how they look."
        actions={setup && <MainSwitch setup={setup} />}
      />
      <div className="grid gap-4 pb-24">
        <div>
          <Segmented
            label="Email notifications"
            value={at}
            onChange={(t) => navigate({ to: "/email-notifications", search: { tab: t } })}
            options={[
              { value: "emails", label: "Emails" },
              { value: "design", label: "Design" },
              { value: "sending", label: "Sending" },
              { value: "sent", label: "Sent" },
            ]}
          />
        </div>
        {error && <p className="py-10 text-center text-danger">{errorMessage(error)}</p>}
        {!setup && !error && <Skeleton className="h-64" />}
        {setup && (
          <>
            {setup.smtp.lastError && at !== "sending" && (
              <Panel className="flex flex-wrap items-center gap-3 bg-danger-soft px-4 py-3">
                <p className="min-w-0 flex-1 text-[13.5px] font-semibold text-danger">
                  Emails are not going out. {setup.smtp.lastError}
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => navigate({ to: "/email-notifications", search: { tab: "sending" } })}
                >
                  Open Sending
                </Button>
              </Panel>
            )}
            {at === "emails" && <EmailsTab setup={setup} kind={email} />}
            {at === "design" && <DesignTab key={JSON.stringify(setup.design)} setup={setup} />}
            {at === "sending" && <SendingTab setup={setup} />}
            {at === "sent" && <SentTab />}
          </>
        )}
      </div>
    </>
  );
}

function MainSwitch({ setup }: { setup: EmailSetup }) {
  const save = useOptimistic({
    mutationFn: (enabled: boolean) => call(api.email.enabled.$put({ json: { enabled } })),
    invalidate: [EMAIL_KEY],
    success: (r) => r.message,
  });
  if (setup.enabled)
    return (
      <>
        <Badge tone="success">Emails are on</Badge>
        <Button
          variant="secondary"
          loading={save.isPending}
          onClick={async () => {
            if (
              await confirmAction({
                title: "Switch emails off?",
                description:
                  "Nothing more is sent, and emails still waiting are dropped. Your setup is kept.",
                confirmLabel: "Switch off",
                danger: true,
              })
            )
              save.mutate(false);
          }}
        >
          Switch off
        </Button>
      </>
    );
  return (
    <>
      <Badge>Emails are off</Badge>
      <Button
        loading={save.isPending}
        disabled={!setup.smtp.checkedAt}
        title={setup.smtp.checkedAt ? undefined : "Set up sending first"}
        onClick={() => save.mutate(true)}
      >
        Switch on
      </Button>
    </>
  );
}
