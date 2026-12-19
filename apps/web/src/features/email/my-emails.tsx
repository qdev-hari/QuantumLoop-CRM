// On a person's own profile: which of the company's emails they want.
import { emailEvent } from "@crm/shared/email";
import { useQuery } from "@tanstack/react-query";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

const KEY = ["email", "mine"];
const fetchMine = () => call(api.email.mine.$get());
type Mine = Awaited<ReturnType<typeof fetchMine>>;

export function MyEmails() {
  const { data } = useQuery({ queryKey: KEY, queryFn: fetchMine });
  const save = useOptimistic({
    mutationFn: (off: string[]) => call(api.email.mine.$put({ json: { off } })),
    apply: (off) => [[KEY, (old: Mine) => ({ ...old, off })]],
    invalidate: [KEY],
  });
  // Nothing to choose until the company sends email.
  if (!data?.on || !data.kinds.length) return null;
  return (
    <Panel>
      <PanelHeader
        title="Emails"
        description={
          data.email
            ? `Sent to ${data.email}. You still get every notification in the CRM.`
            : "You have no email address here, so you get notifications in the CRM only."
        }
      />
      {data.email && (
        <div className="grid gap-x-6 px-4 pb-3 sm:grid-cols-2">
          {data.kinds.map((kind) => (
            <Checkbox
              key={kind}
              label={emailEvent(kind)?.label ?? kind}
              checked={!data.off.includes(kind)}
              onChange={(e) =>
                save.mutate(e.target.checked ? data.off.filter((k) => k !== kind) : [...data.off, kind])
              }
            />
          ))}
        </div>
      )}
    </Panel>
  );
}
