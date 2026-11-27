import type { QueryKey } from "@tanstack/react-query";
import { ExternalLink, Mail, Phone, Trash2, UserRound } from "lucide-react";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Avatar, Badge, EmptyState } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

type Contact = {
  id: number;
  name: string;
  designation: string | null;
  phone: string | null;
  email: string | null;
  linkedin: string | null;
  isPrimary: boolean;
};

/** Contacts of a company with delete; used on the company page and on a lead's company panel. */
export function ContactsList({
  contacts,
  currentContactId,
  cacheKey,
  field,
  invalidate,
}: {
  contacts: Contact[];
  /** The lead's own contact, marked "This lead" */
  currentContactId?: number | null;
  /** The cached query holding `contacts` and the property they live under, for the optimistic remove. */
  cacheKey: QueryKey;
  field: "contacts" | "companyContacts";
  invalidate: QueryKey[];
}) {
  const remove = useOptimistic({
    mutationFn: (c: Contact) => call(api.contacts[":id"].$delete({ param: { id: String(c.id) } })),
    apply: (c) => [
      [
        cacheKey,
        (old: Record<string, Contact[]>) => ({ ...old, [field]: old[field]!.filter((x) => x.id !== c.id) }),
      ],
    ],
    invalidate: [cacheKey, ["companies"], ...invalidate],
    success: (r) => r.message,
  });

  if (!contacts.length)
    return (
      <EmptyState icon={<UserRound />} title="No contacts yet" className="py-8">
        No contacts saved for this company yet.
      </EmptyState>
    );

  return (
    <AnimatedList className="divide-y divide-line">
      {contacts.map((c) => (
        <ListItem key={c.id} className="flex min-w-0 items-start gap-3 px-4 py-3">
          <Avatar name={c.name} id={c.id} size="sm" className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate font-bold">{c.name}</span>
              {c.isPrimary && <Badge tone="accent">Primary</Badge>}
              {currentContactId === c.id && <Badge>This lead</Badge>}
            </div>
            {c.designation && <p className="truncate text-[13px] text-soft">{c.designation}</p>}
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              {c.phone && (
                <a
                  href={`tel:${c.phone}`}
                  className="inline-flex min-h-8 items-center gap-1.5 tabular text-link hover:underline"
                >
                  <Phone className="size-3.5" aria-hidden /> {c.phone}
                </a>
              )}
              {c.email && (
                <a
                  href={`mailto:${c.email}`}
                  className="inline-flex min-h-8 min-w-0 items-center gap-1.5 text-link hover:underline"
                >
                  <Mail className="size-3.5 shrink-0" aria-hidden />{" "}
                  <span className="truncate">{c.email}</span>
                </a>
              )}
              {c.linkedin && (
                <a
                  href={c.linkedin.startsWith("http") ? c.linkedin : `https://${c.linkedin}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-8 items-center gap-1.5 text-link hover:underline"
                >
                  <ExternalLink className="size-3.5" aria-hidden /> LinkedIn
                </a>
              )}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="-mr-2 shrink-0 text-faint hover:text-danger"
            aria-label={`Delete contact ${c.name}`}
            onClick={async () => {
              const ok = await confirmAction({
                title: `Delete ${c.name}?`,
                description: "Leads linked to this contact keep existing without a contact.",
                confirmLabel: "Delete contact",
                danger: true,
              });
              if (ok) remove.mutate(c);
            }}
          >
            <Trash2 />
          </Button>
        </ListItem>
      ))}
    </AnimatedList>
  );
}
