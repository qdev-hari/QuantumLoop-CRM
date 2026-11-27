import { STAGES } from "@crm/shared/enums";
import { longDate } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  ChevronLeft,
  ExternalLink,
  FolderPlus,
  Mail,
  MapPin,
  MoreHorizontal,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Facts, Panel, PanelHeader, Skeleton, Tag } from "@/components/ui/display";
import { Select } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { ContactDialog } from "@/features/companies/contact-dialog";
import { ContactsList } from "@/features/companies/contacts-list";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { DueLabel, InterestBadge, OwnerLabel } from "./lead-bits";
import {
  AccessPanel,
  CallPanels,
  EditLeadDialog,
  FollowupBanner,
  LinkCompanyPanel,
  TimelinePanel,
  tempEvent,
} from "./lead-detail-panels";
import { splitTags } from "./lib";
import { LostDialog } from "./lost-dialog";
import {
  type KanbanData,
  type LeadDetail,
  type LeadPage,
  leadKeys,
  leadQuery,
  patchListRows,
  setKanbanStage,
} from "./queries";

export function LeadDetailPage() {
  const { id } = useParams({ from: "/_app/leads/$id" });
  const leadId = Number(id);
  const { data } = useSuspenseQuery(leadQuery(leadId));
  const me = useMe();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const [lost, setLost] = useState<{ id: number; name: string } | null>(null);
  const { lead, company, can } = data;
  // Mark this lead's notifications read only when the page is actually shown (not on hover preload).
  useEffect(() => {
    call(api.leads[":id"].seen.$post({ param: { id: String(leadId) } })).catch(() => {});
  }, [leadId]);

  const stage = useOptimistic({
    mutationFn: (s: string) =>
      call(api.leads[":id"].stage.$post({ param: { id: String(leadId) }, json: { stage: s } })),
    apply: (s) => [
      [
        ["lead", leadId],
        (old: LeadDetail) => ({
          ...old,
          lead: { ...old.lead, stage: s },
          can: { ...old.can, createProject: me.role === "manager" && s === "Won" },
          timeline: [tempEvent("Stage Changed", `${old.lead.stage} → ${s}`, me.name), ...old.timeline],
        }),
      ],
      [["leads", "kanban"], setKanbanStage(leadId, s)],
      [["leads", "list"], patchListRows(leadId, { stage: s })],
    ],
    invalidate: [...leadKeys(leadId)],
    success: (_r, s) => `Moved to ${s}.`,
  });

  const remove = useOptimistic({
    mutationFn: () => call(api.leads[":id"].$delete({ param: { id: String(leadId) } })),
    apply: () => [
      [
        ["leads", "list"],
        (old: { pages: LeadPage[]; pageParams: unknown[] }) => ({
          ...old,
          pages: old.pages.map((p) => ({ ...p, items: p.items.filter((l) => l.id !== leadId) })),
        }),
      ],
      [
        ["leads", "kanban"],
        (old: KanbanData) => ({ ...old, items: old.items.filter((l) => l.id !== leadId) }),
      ],
    ],
    invalidate: [["leads"], ["dashboard"], ["companies"]],
    success: (r) => r.message,
    onSuccess: () => navigate({ to: "/leads", replace: true }),
  });

  const onStage = (s: string) => {
    if (s === lead.stage) return;
    if (s === "Lost") setLost({ id: leadId, name: lead.name });
    else stage.mutate(s);
  };

  const focusCall = () => {
    const panel = document.getElementById("log-call");
    panel?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    panel?.querySelector<HTMLElement>("select")?.focus({ preventScroll: true });
  };

  const deleteLead = async () => {
    const ok = await confirmAction({
      title: `Delete ${lead.name}?`,
      description:
        "This removes the lead, its calls, timeline and shares. Visits and projects keep existing. This cannot be undone.",
      confirmLabel: "Delete lead",
      danger: true,
    });
    if (ok) remove.mutate();
  };

  const tags = splitTags(lead.tags);

  return (
    <>
      <PageHeader
        back={
          <Link
            to="/leads"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
          >
            <ChevronLeft className="size-4" /> Leads
          </Link>
        }
        title={lead.name}
        titleTransition={`lead-title-${leadId}`}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            {lead.designation && <span>{lead.designation}</span>}
            {lead.designation && company && <span>at</span>}
            {company ? (
              <Link
                to="/contacts/companies/$id"
                params={{ id: String(company.id) }}
                className="font-semibold text-link hover:underline"
              >
                {company.name}
              </Link>
            ) : (
              !lead.designation && <span>No company linked yet</span>
            )}
          </span>
        }
        actions={
          <>
            <Button size="sm" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
            <Button size="sm" variant="secondary" onClick={focusCall}>
              <PhoneCall /> Log call
            </Button>
            {can.createProject && (
              <Button asChild size="sm" variant="secondary">
                <Link to="/projects/new" search={{ leadId }}>
                  <FolderPlus /> Create project
                </Link>
              </Button>
            )}
            {can.visit && (
              <Button asChild size="sm" variant="secondary">
                <Link to="/field-visits/new" search={{ leadId }}>
                  <MapPin /> {me.role === "manager" ? "Assign visit" : "Start visit"}
                </Link>
              </Button>
            )}
            {can.delete && (
              <Menu>
                <MenuTrigger asChild>
                  <Button size="icon-sm" variant="ghost" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem danger onSelect={deleteLead}>
                    <Trash2 /> Delete lead
                  </MenuItem>
                </MenuContent>
              </Menu>
            )}
          </>
        }
      />

      <FadeIn>
        <Panel className="mb-4 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px overflow-hidden bg-line sm:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(6,minmax(0,1fr))]">
          <Fact label="Stage">
            <div className="flex min-w-0 flex-col items-start gap-1">
              <label className="sr-only" htmlFor="quick-stage">
                Change stage
              </label>
              <Select
                id="quick-stage"
                value={lead.stage}
                onChange={(e) => onStage(e.target.value)}
                options={STAGES}
                className="w-full max-w-44 [&_select]:h-8 [&_select]:text-[13px]"
              />
              {lead.stage === "Lost" && lead.lostReason && (
                <span className="text-[12px] text-soft">{lead.lostReason}</span>
              )}
            </div>
          </Fact>
          <Fact label="Interest">
            <InterestBadge level={lead.interestLevel} />
          </Fact>
          <Fact label="Priority">{lead.priority || <span className="text-faint">—</span>}</Fact>
          <Fact label="Follow-up">
            {lead.followUpDate ? (
              <span className="grid">
                <DueLabel date={lead.followUpDate} stage={lead.stage} />
                <span className="text-[12px] text-faint">{longDate(lead.followUpDate)}</span>
              </span>
            ) : (
              <span className="text-faint">None set</span>
            )}
          </Fact>
          <Fact label="Budget">{lead.budgetRange || <span className="text-faint">—</span>}</Fact>
          <Fact label="Owner">
            <OwnerLabel ownerId={lead.ownerId} ownerName={lead.ownerName} meId={me.id} />
          </Fact>
        </Panel>
      </FadeIn>

      <div className="mb-4 flex flex-wrap gap-2">
        {lead.phone && (
          <QuickLink href={`tel:${lead.phone}`} icon={<Phone />}>
            {lead.phone}
          </QuickLink>
        )}
        {lead.alternatePhone && (
          <QuickLink href={`tel:${lead.alternatePhone}`} icon={<Phone />}>
            Alt: {lead.alternatePhone}
          </QuickLink>
        )}
        {lead.email && (
          <QuickLink href={`mailto:${lead.email}`} icon={<Mail />}>
            {lead.email}
          </QuickLink>
        )}
      </div>

      <FollowupBanner data={data} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Panel>
            <PanelHeader
              title="Lead details"
              actions={
                <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                  <Pencil /> Edit
                </Button>
              }
            />
            <div className="grid gap-5 p-4">
              <Facts
                items={[
                  [
                    "Company",
                    company ? (
                      <Link
                        key="company"
                        to="/contacts/companies/$id"
                        params={{ id: String(company.id) }}
                        className="text-link hover:underline"
                      >
                        {company.name}
                      </Link>
                    ) : (
                      ""
                    ),
                  ],
                  ["Industry", lead.industry],
                  ["Source", lead.source],
                  ["Decision maker", lead.decisionMaker],
                  ["Estimated value", lead.estimatedProjectValue],
                  ["Expected timeline", lead.expectedTimeline],
                  ["Added", longDate(lead.createdAt.slice(0, 10))],
                  [
                    "Tags",
                    tags.length ? (
                      <span key="tags" className="flex flex-wrap gap-1">
                        {tags.map((t) => (
                          <Tag key={t} tag={t} />
                        ))}
                      </span>
                    ) : (
                      ""
                    ),
                  ],
                  [
                    "Google Business Profile",
                    company?.gbpLink ? (
                      <a
                        key="gbp"
                        href={company.gbpLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-link hover:underline"
                      >
                        Open profile <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    ) : (
                      ""
                    ),
                  ],
                ]}
              />
              <SubSection title="Online presence">
                <Facts
                  items={[
                    [
                      "Website",
                      lead.websiteUrl
                        ? `${lead.websiteUrl}${lead.websiteStatus ? ` · ${lead.websiteStatus}` : ""}`
                        : lead.websiteStatus,
                    ],
                    ["Website quality", lead.websiteQuality],
                    ["Google presence", lead.googlePresence],
                    ["Social presence", lead.socialPresence],
                  ]}
                />
              </SubSection>
              <SubSection title="Services required">
                {lead.servicesRequired.length ? (
                  <div className="grid gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {lead.servicesRequired.map((s) => (
                        <Badge key={s} tone="accent">
                          {s}
                        </Badge>
                      ))}
                    </div>
                    {lead.otherServiceDescription && (
                      <p className="text-[13.5px] text-soft">{lead.otherServiceDescription}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-[13.5px] text-faint">None selected yet.</p>
                )}
              </SubSection>
              {(lead.qualificationNotes || lead.requirementNotes || lead.internalNotes) && (
                <SubSection title="Notes">
                  <div className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
                    {(
                      [
                        ["Qualification", lead.qualificationNotes],
                        ["Requirement", lead.requirementNotes],
                        ["Internal", lead.internalNotes],
                      ] as const
                    )
                      .filter(([, v]) => v)
                      .map(([k, v]) => (
                        <div key={k} className="min-w-0 rounded-lg bg-panel-tint p-3">
                          <p className="text-[12px] font-semibold text-faint">{k}</p>
                          <p className="mt-0.5 whitespace-pre-wrap break-words text-[13.5px]">{v}</p>
                        </div>
                      ))}
                  </div>
                </SubSection>
              )}
            </div>
          </Panel>

          {company ? (
            <Panel>
              <PanelHeader
                title={`Contacts at ${company.name}`}
                actions={
                  <Button variant="ghost" size="sm" onClick={() => setAddingContact(true)}>
                    <Plus /> Add contact
                  </Button>
                }
              />
              <ContactsList
                contacts={data.companyContacts}
                currentContactId={lead.contactId}
                cacheKey={["lead", leadId]}
                field="companyContacts"
                invalidate={[["company", company.id]]}
              />
              <ContactDialog
                companyId={company.id}
                companyName={company.name}
                open={addingContact}
                onOpenChange={setAddingContact}
                invalidate={[["lead", leadId]]}
              />
            </Panel>
          ) : (
            <LinkCompanyPanel leadId={leadId} />
          )}

          <div className="hidden lg:block">
            <TimelinePanel data={data} />
          </div>
        </div>

        <div className="grid content-start gap-4">
          <CallPanels data={data} />
          <AccessPanel data={data} />
          <div className="lg:hidden">
            <TimelinePanel data={data} />
          </div>
        </div>
      </div>

      <EditLeadDialog data={data} open={editing} onOpenChange={setEditing} />
      <LostDialog lead={lost} onClose={() => setLost(null)} />
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-panel px-4 py-3">
      <p className="text-[12px] font-semibold text-faint">{label}</p>
      <div className="mt-1 min-w-0 text-[14px]">{children}</div>
    </div>
  );
}

function SubSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2.5 border-t border-line pt-4">
      <h3 className="text-[12px] font-bold uppercase tracking-wide text-faint">{title}</h3>
      {children}
    </section>
  );
}

function QuickLink({
  href,
  icon,
  children,
}: {
  href: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      className="inline-flex h-10 min-w-0 max-w-full items-center gap-2 rounded-full border border-line bg-panel px-3.5 text-[13.5px] font-semibold text-ink shadow-card transition-[transform,border-color] duration-150 hover:border-line-strong active:scale-[0.97] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-soft"
    >
      {icon}
      <span className="truncate tabular">{children}</span>
    </a>
  );
}

export function LeadDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading lead" className="grid gap-4">
      <Skeleton className="h-4 w-20" />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-20 w-full rounded-panel" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Skeleton className="h-80 rounded-panel" />
        <Skeleton className="h-64 rounded-panel" />
      </div>
    </div>
  );
}
