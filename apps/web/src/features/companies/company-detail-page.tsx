import { shortDate } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  ChevronLeft,
  ExternalLink,
  FileText,
  FolderKanban,
  History,
  MapPin,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, EmptyState, Facts, Panel, PanelHeader, Skeleton, StageBadge } from "@/components/ui/display";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { TimelineEntry } from "@/features/leads/lead-detail-panels";
import { CompanyRenewals } from "@/features/renewals/company-renewals";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useLeadNames } from "@/lib/setup";
import { formatMoney } from "@/lib/utils";
import { CompanyInitials } from "./companies-page";
import { CompanyFormDialog } from "./company-form";
import { ContactDialog } from "./contact-dialog";
import { ContactsList } from "./contacts-list";
import { companyQuery, STATUS_TONES } from "./queries";

export function CompanyDetailPage() {
  const { id } = useParams({ from: "/_app/contacts/companies/$id" });
  const companyId = Number(id);
  const { data } = useSuspenseQuery(companyQuery(companyId));
  const me = useMe();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const { company } = data;
  const status = company.status || "Prospect";
  const names = useLeadNames();
  const manager = me.role === "manager";

  const remove = useOptimistic({
    mutationFn: () => call(api.companies[":id"].$delete({ param: { id: String(companyId) } })),
    invalidate: [["companies"], ["leads"], ["lead"], ["dashboard"]],
    success: (r) => r.message,
    onSuccess: () => navigate({ to: "/contacts", replace: true }),
  });

  const del = async () => {
    const ok = await confirmAction({
      title: `Delete ${company.name}?`,
      description: `This deletes the company and its ${data.contacts.length === 1 ? "contact" : `${data.contacts.length} contacts`}. Leads, visits, projects and invoices keep existing without a company. This cannot be undone.`,
      confirmLabel: "Delete company",
      danger: true,
    });
    if (ok) remove.mutate();
  };

  const invoiceTotal = data.invoices.reduce((a, i) => a + Number(i.totalAmount ?? 0), 0);
  const invoiceReceived = data.invoices.reduce((a, i) => a + Number(i.receivedAmount ?? 0), 0);

  return (
    <>
      <PageHeader
        back={
          <Link
            to="/contacts"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
          >
            <ChevronLeft className="size-4" /> Companies
          </Link>
        }
        title={
          <span className="flex min-w-0 items-center gap-3">
            <CompanyInitials name={company.name} large />
            <span className="min-w-0 break-words">{company.name}</span>
          </span>
        }
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={STATUS_TONES[status] ?? "neutral"}>{status}</Badge>
            <span>{company.industry || "No industry set"}</span>
            {company.city && <span>· {company.city}</span>}
          </span>
        }
        actions={
          <>
            <Button size="sm" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setAddingContact(true)}>
              <Plus /> Add contact
            </Button>
            {(me.role === "manager" || me.role === "field_sales") && (
              <Button asChild size="sm" variant="secondary">
                <Link to="/field-visits/new" search={{ companyId }}>
                  <MapPin /> {manager ? "Assign visit" : "Start visit"}
                </Link>
              </Button>
            )}
            <Menu>
              <MenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label="More actions">
                  <MoreHorizontal />
                </Button>
              </MenuTrigger>
              <MenuContent>
                <MenuItem danger onSelect={del}>
                  <Trash2 /> Delete company
                </MenuItem>
              </MenuContent>
            </Menu>
          </>
        }
      />

      <FadeIn>
        <Panel className="mb-4 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px overflow-hidden bg-line sm:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(6,minmax(0,1fr))]">
          <Fact label="Contacts">{data.contacts.length}</Fact>
          <Fact label={names.Many}>{data.leads.length}</Fact>
          {manager ? (
            <Fact label="Invoices">{data.invoices.length}</Fact>
          ) : (
            <Fact label="Projects">{data.projects.length}</Fact>
          )}
          <Fact label="Phone">
            {company.phone ? (
              <a href={`tel:${company.phone}`} className="text-link hover:underline">
                {company.phone}
              </a>
            ) : (
              <span className="text-faint">Not set</span>
            )}
          </Fact>
          <Fact label="Email">
            {company.email ? (
              <a href={`mailto:${company.email}`} className="block truncate text-link hover:underline">
                {company.email}
              </a>
            ) : (
              <span className="text-faint">Not set</span>
            )}
          </Fact>
          <Fact label="Website">{company.website || <span className="text-faint">—</span>}</Fact>
        </Panel>
      </FadeIn>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-4">
          <Panel>
            <PanelHeader
              title="Contacts"
              actions={
                <Button variant="ghost" size="sm" onClick={() => setAddingContact(true)}>
                  <Plus /> Add contact
                </Button>
              }
            />
            <ContactsList
              contacts={data.contacts}
              cacheKey={["company", companyId]}
              field="contacts"
              invalidate={[["lead"]]}
            />
          </Panel>

          <Panel>
            <PanelHeader title={names.Many} actions={<Badge>{data.leads.length}</Badge>} />
            {data.leads.length === 0 ? (
              <EmptyState icon={<UserRound />} title="No leads yet for this company" className="py-8" />
            ) : (
              <ul className="divide-y divide-line">
                {data.leads.map((l) => (
                  <li key={l.id}>
                    <Link
                      to="/leads/$id"
                      params={{ id: String(l.id) }}
                      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-panel-tint"
                    >
                      <span className="min-w-0 flex-1 basis-40 truncate font-semibold">{l.name}</span>
                      <StageBadge stage={l.stage} />
                      <span className="w-28 truncate text-[13px] text-soft">
                        {l.ownerName ?? "Unassigned"}
                      </span>
                      <span className="tabular w-20 text-right text-[12.5px] text-faint">
                        {shortDate(l.createdAt.slice(0, 10))}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel>
            <PanelHeader title="Projects" actions={<Badge>{data.projects.length}</Badge>} />
            {data.projects.length === 0 ? (
              <EmptyState
                icon={<FolderKanban />}
                title={`No projects for this company${manager ? "" : " that you are part of"}`}
                className="py-8"
              />
            ) : (
              <ul className="divide-y divide-line">
                {data.projects.map((p) => (
                  <li key={p.id}>
                    <Link
                      to="/projects/$id"
                      params={{ id: String(p.id) }}
                      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-panel-tint"
                    >
                      <span className="min-w-0 flex-1 basis-40 truncate font-semibold">{p.name}</span>
                      {p.projectType && <span className="text-[13px] text-soft">{p.projectType}</span>}
                      <Badge>{p.status}</Badge>
                      <span className="tabular w-20 text-right text-[12.5px] text-faint">
                        {p.targetDate ? shortDate(p.targetDate) : "—"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <CompanyRenewals companyId={companyId} />

          {manager && (
            <Panel>
              <PanelHeader
                title="Invoices"
                description={
                  data.invoices.length
                    ? `${formatMoney(invoiceTotal)} billed · ${formatMoney(invoiceReceived)} received`
                    : undefined
                }
                actions={<Badge>{data.invoices.length}</Badge>}
              />
              {data.invoices.length === 0 ? (
                <EmptyState icon={<FileText />} title="No invoices yet for this company" className="py-8" />
              ) : (
                <ul className="divide-y divide-line">
                  {data.invoices.map((i) => {
                    const due = Number(i.totalAmount ?? 0) - Number(i.receivedAmount ?? 0);
                    return (
                      <li key={i.id}>
                        <Link
                          to="/invoices/$id"
                          params={{ id: String(i.id) }}
                          className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-panel-tint"
                        >
                          <span className="min-w-0 flex-1 basis-32 truncate font-semibold tabular">
                            {i.invoiceNo}
                          </span>
                          <span className="tabular text-[13px] text-soft">{shortDate(i.invoiceDate)}</span>
                          <span className="tabular w-28 text-right font-semibold">
                            {formatMoney(Number(i.totalAmount ?? 0))}
                          </span>
                          <Badge tone={due > 0.004 ? "warning" : "success"}>
                            {due > 0.004 ? `${formatMoney(due)} due` : "Paid"}
                          </Badge>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          )}

          <Panel>
            <PanelHeader title="Activity" description="Last 50 changes" />
            {data.activity.length === 0 ? (
              <EmptyState
                icon={<History />}
                title="No activity logged for this company yet"
                className="py-8"
              />
            ) : (
              <ol className="grid gap-4 p-4">
                {data.activity.map((a) => (
                  <li key={a.id}>
                    <TimelineEntry title={a.action} detail={a.details} who={a.userName} at={a.createdAt} />
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <div className="grid content-start gap-4">
          <Panel className="lg:sticky lg:top-20">
            <PanelHeader
              title="Company details"
              actions={
                <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                  <Pencil /> Edit
                </Button>
              }
            />
            <div className="grid gap-5 p-4">
              <Facts
                className="sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))]"
                items={[
                  ["Phone", company.phone],
                  ["Alternate phone", company.alternatePhone],
                  ["Email", company.email],
                  ["Website", company.website],
                  [
                    "Google Business Profile",
                    company.gbpLink ? (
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
                  ["Account owner", company.ownerName ?? "Unassigned"],
                ]}
              />
              <Sub title="Address">
                <Facts
                  className="sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))]"
                  items={[
                    [
                      "Address",
                      company.address ? (
                        <span key="addr" className="whitespace-pre-wrap">
                          {company.address}
                        </span>
                      ) : (
                        ""
                      ),
                    ],
                    ["City / State", [company.city, company.state].filter(Boolean).join(", ")],
                    ["Pincode", company.pincode],
                    ["Country", company.country],
                  ]}
                />
              </Sub>
              <Sub title="Billing and tax">
                <Facts
                  className="sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[repeat(2,minmax(0,1fr))]"
                  items={[
                    [
                      "Billing address",
                      company.billingAddress ? (
                        <span key="bill" className="whitespace-pre-wrap">
                          {company.billingAddress}
                        </span>
                      ) : (
                        ""
                      ),
                    ],
                    [
                      "GSTIN",
                      company.gstin ? (
                        <span key="gstin" className="tabular">
                          {company.gstin}
                        </span>
                      ) : (
                        ""
                      ),
                    ],
                    [
                      "PAN",
                      company.pan ? (
                        <span key="pan" className="tabular">
                          {company.pan}
                        </span>
                      ) : (
                        ""
                      ),
                    ],
                    [
                      "CIN",
                      company.cin ? (
                        <span key="cin" className="tabular">
                          {company.cin}
                        </span>
                      ) : (
                        ""
                      ),
                    ],
                  ]}
                />
              </Sub>
              {company.notes && (
                <Sub title="Notes">
                  <p className="whitespace-pre-wrap break-words text-[13.5px]">{company.notes}</p>
                </Sub>
              )}
            </div>
          </Panel>
        </div>
      </div>

      <CompanyFormDialog company={company} open={editing} onOpenChange={setEditing} />
      <ContactDialog
        companyId={companyId}
        companyName={company.name}
        open={addingContact}
        onOpenChange={setAddingContact}
        invalidate={[["lead"]]}
      />
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-panel px-4 py-3">
      <p className="text-[12px] font-semibold text-faint">{label}</p>
      <div className="tabular mt-1 min-w-0 truncate text-[14px]">{children}</div>
    </div>
  );
}

function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2.5 border-t border-line pt-4">
      <h3 className="text-[12px] font-bold uppercase tracking-wide text-faint">{title}</h3>
      {children}
    </section>
  );
}

export function CompanyDetailSkeleton() {
  return (
    <div role="status" aria-label="Loading company" className="grid gap-4">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-10 w-72" />
      <Skeleton className="h-20 w-full rounded-panel" />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Skeleton className="h-80 rounded-panel" />
        <Skeleton className="h-64 rounded-panel" />
      </div>
    </div>
  );
}
