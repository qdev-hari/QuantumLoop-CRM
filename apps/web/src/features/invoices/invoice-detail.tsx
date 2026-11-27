import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Download, ExternalLink, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { money, pct, shortCreated } from "./money";
import { type InvoiceDetail, invoiceQuery, pdfUrl } from "./queries";

type Invoice = InvoiceDetail["invoice"];

export function InvoiceDetailPage({ id }: { id: number }) {
  const { data } = useSuspenseQuery(invoiceQuery(id));
  const { invoice: inv, items, summary } = data;
  const navigate = useNavigate();

  const remove = useOptimistic({
    mutationFn: () => call(api.invoices[":id"].$delete({ param: { id: String(id) } })),
    apply: () => [
      [
        ["invoices", "list"],
        (old: { items: Array<{ id: number }>; total: number }) => ({
          ...old,
          items: old.items.filter((x) => x.id !== id),
          total: Math.max(0, old.total - 1),
        }),
      ],
    ],
    invalidate: [
      ["invoices", "list"],
      ["invoices", "next-number"],
    ],
    success: (r) => r.message,
    onSuccess: () => navigate({ to: "/invoices" }),
  });

  const askDelete = async () => {
    const ok = await confirmAction({
      title: `Delete invoice ${inv.invoiceNo}?`,
      description: "The invoice and its items are removed permanently. This cannot be undone.",
      confirmLabel: "Delete invoice",
      danger: true,
    });
    if (ok) remove.mutate(undefined);
  };

  return (
    <>
      <PageHeader
        back={
          <Link
            to="/invoices"
            className="inline-flex min-h-8 items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
          >
            <ArrowLeft className="size-4" /> Invoices
          </Link>
        }
        title={inv.invoiceNo}
        titleTransition={`invoice-${inv.id}`}
        subtitle={
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate">{inv.billName}</span>
            <span className="text-faint">·</span>
            <span>{inv.invoiceDate}</span>
            <Badge tone={summary.inter ? "blue" : "accent"}>{summary.inter ? "IGST" : "CGST + SGST"}</Badge>
            {summary.balance <= 0.004 && <Badge tone="success">Paid</Badge>}
          </span>
        }
        actions={
          <>
            <Button asChild>
              <a href={pdfUrl(id)} download>
                <Download /> Download PDF
              </a>
            </Button>
            <Button variant="secondary" asChild className="hidden sm:inline-flex">
              <a href={pdfUrl(id, true)} target="_blank" rel="noopener">
                <ExternalLink /> View PDF
              </a>
            </Button>
            <Button variant="secondary" asChild className="hidden sm:inline-flex">
              <Link to="/invoices/$id/edit" params={{ id: String(id) }}>
                <Pencil /> Edit
              </Link>
            </Button>
            <Button
              variant="danger"
              className="hidden sm:inline-flex"
              onClick={askDelete}
              loading={remove.isPending}
            >
              <Trash2 /> Delete
            </Button>
            <Menu>
              <MenuTrigger asChild>
                <Button variant="secondary" size="icon" aria-label="More actions" className="sm:hidden">
                  <MoreHorizontal />
                </Button>
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => window.open(pdfUrl(id, true), "_blank", "noopener")}>
                  <ExternalLink /> View PDF
                </MenuItem>
                <MenuItem onSelect={() => navigate({ to: "/invoices/$id/edit", params: { id: String(id) } })}>
                  <Pencil /> Edit
                </MenuItem>
                <MenuItem danger onSelect={askDelete}>
                  <Trash2 /> Delete
                </MenuItem>
              </MenuContent>
            </Menu>
          </>
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="grid min-w-0 content-start gap-4 lg:gap-5">
          <FadeIn className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[repeat(2,minmax(0,1fr))] lg:gap-5">
            <PartyPanel title="Bill to" inv={inv} kind="bill" />
            <PartyPanel title="Ship to" inv={inv} kind="ship" />
          </FadeIn>
          <FadeIn delay={0.04}>
            <ItemsPanel items={items} />
          </FadeIn>
          {(inv.notes || inv.terms) && (
            <FadeIn delay={0.08}>
              <Panel>
                <PanelHeader title="Notes and terms" />
                <div className="grid gap-4 px-4 py-4 text-[14px]">
                  {inv.notes && (
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold text-faint">Notes</p>
                      <p className="mt-0.5 whitespace-pre-line break-words">{inv.notes}</p>
                    </div>
                  )}
                  {inv.terms && (
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold text-faint">Terms and conditions</p>
                      <ul className="mt-1 grid list-disc gap-1 pl-5 text-soft">
                        {inv.terms
                          .split(/\r\n|\r|\n/)
                          .filter((t) => t.trim())
                          .map((t, i) => (
                            <li key={i} className="break-words">
                              {t}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </div>
              </Panel>
            </FadeIn>
          )}
        </div>

        <FadeIn delay={0.06} className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <SummaryPanel summary={summary} inv={inv} />
        </FadeIn>
      </div>
    </>
  );
}

function PartyPanel({ title, inv, kind }: { title: string; inv: Invoice; kind: "bill" | "ship" }) {
  // The PDF falls back to each Bill To field when a Ship To field is empty; show the same.
  const ship = (v: string | null, b: string | null) => v || b || "";
  const facts: Array<[React.ReactNode, React.ReactNode]> =
    kind === "bill"
      ? [
          ["Company", inv.billName],
          ["Contact", inv.billContactName],
          [
            "Email",
            inv.billContactEmail ? (
              <a key="email" className="text-link hover:underline" href={`mailto:${inv.billContactEmail}`}>
                {inv.billContactEmail}
              </a>
            ) : (
              ""
            ),
          ],
          [
            "Phone",
            inv.billContactPhone ? (
              <a key="phone" className="text-link hover:underline" href={`tel:${inv.billContactPhone}`}>
                {inv.billContactPhone}
              </a>
            ) : (
              ""
            ),
          ],
          ["GSTIN", inv.billGstin],
          ["PAN", inv.billPan],
          ["Website", inv.billWebsite],
          [
            "Address",
            inv.billAddress ? (
              <span key="address" className="whitespace-pre-line">
                {inv.billAddress}
              </span>
            ) : (
              ""
            ),
          ],
        ]
      : [
          ["Company", ship(inv.shipName, inv.billName)],
          ["State", inv.shipState],
          ["GSTIN", ship(inv.shipGstin, inv.billGstin)],
          ["PAN", ship(inv.shipPan, inv.billPan)],
          ["Website", ship(inv.shipWebsite, inv.billWebsite)],
          [
            "Address",
            <span key="a" className="whitespace-pre-line">
              {ship(inv.shipAddress, inv.billAddress)}
            </span>,
          ],
        ];
  return (
    <Panel>
      <PanelHeader
        title={title}
        actions={
          kind === "bill" && inv.companyId ? (
            <Link
              to="/contacts/companies/$id"
              params={{ id: String(inv.companyId) }}
              className="text-[13px] font-semibold text-link hover:underline"
            >
              {inv.companyName ? "Open company" : "Company"}
            </Link>
          ) : undefined
        }
      />
      <div className="px-4 py-4">
        <Facts items={facts} />
      </div>
    </Panel>
  );
}

function ItemsPanel({ items }: { items: InvoiceDetail["items"] }) {
  const th = "px-4 py-2.5 text-[12px] font-bold uppercase tracking-wide text-faint";
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Items" description={`${items.length} line${items.length === 1 ? "" : "s"}`} />
      <table className="hidden w-full text-[14px] sm:table">
        <thead className="border-b border-line bg-panel-tint">
          <tr>
            <th className={cn(th, "w-10 text-center")}>#</th>
            <th className={cn(th, "text-left")}>Item</th>
            <th className={cn(th, "hidden text-left md:table-cell")}>SAC / code</th>
            <th className={cn(th, "text-right")}>Qty</th>
            <th className={cn(th, "text-right")}>Rate</th>
            <th className={cn(th, "text-right")}>Tax</th>
            <th className={cn(th, "text-right")}>Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {items.map((x, i) => (
            <tr key={x.id}>
              <td className="px-4 py-3 text-center text-faint">{i + 1}</td>
              <td className="min-w-0 break-words px-4 py-3 font-semibold">
                {x.itemName}
                {x.code && <div className="text-[12px] font-normal text-faint md:hidden">{x.code}</div>}
              </td>
              <td className="hidden px-4 py-3 text-soft md:table-cell">{x.code || "—"}</td>
              <td className="tabular px-4 py-3 text-right">{x.qty}</td>
              <td className="tabular px-4 py-3 text-right">{money(x.rate)}</td>
              <td className="tabular px-4 py-3 text-right">{pct(x.taxPct)}</td>
              <td className="tabular px-4 py-3 text-right font-semibold">{money(x.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-line sm:hidden">
        {items.map((x, i) => (
          <li key={x.id} className="px-4 py-3">
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <span className="min-w-0 break-words font-semibold">
                <span className="mr-1.5 text-faint">{i + 1}.</span>
                {x.itemName}
              </span>
              <span className="tabular shrink-0 font-semibold">{money(x.amount)}</span>
            </div>
            <div className="tabular mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-soft">
              <span>
                {x.qty} × {money(x.rate)}
              </span>
              <span>Tax {pct(x.taxPct)}</span>
              {x.code && <span className="text-faint">SAC {x.code}</span>}
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function SummaryPanel({ summary: s, inv }: { summary: InvoiceDetail["summary"]; inv: Invoice }) {
  const row = (label: React.ReactNode, value: number, strong = false) => (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3",
        strong && "border-t border-line pt-2.5 font-bold",
      )}
    >
      <dt className={strong ? "" : "text-soft"}>{label}</dt>
      <dd className="tabular">{money(value)}</dd>
    </div>
  );
  return (
    <Panel>
      <PanelHeader title="Summary" description="Matches the PDF" />
      <dl className="grid gap-2.5 px-4 py-4 text-[14px]">
        {row("Taxable amount", s.taxable)}
        {s.inter ? (
          row(`IGST @ ${pct(inv.igstPct)}`, s.igst)
        ) : (
          <>
            {row(`CGST @ ${pct(inv.cgstPct)}`, s.cgst)}
            {row(`SGST @ ${pct(inv.sgstPct)}`, s.sgst)}
          </>
        )}
        {row("Total amount", s.grandTotal, true)}
        {row("Received", s.received)}
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5 text-[16px] font-bold">
          <dt>Balance</dt>
          <dd className={cn("tabular", s.balance > 0.004 ? "text-warning" : "text-success")}>
            {money(s.balance)}
          </dd>
        </div>
      </dl>
      {s.mixedRates && (
        <p className="border-t border-line px-4 py-3 text-[12.5px] text-faint">
          Some lines use a tax % other than the invoice's {pct(s.headerPct)}. Line amounts use each line's own
          rate, while the totals use {pct(s.headerPct)}, so the lines may not add up to the total (the PDF
          shows the same).
        </p>
      )}
      <div className="border-t border-line px-4 py-3 text-[12.5px] text-faint">
        Created {shortCreated(inv.createdAt)}
        {inv.createdByName ? ` by ${inv.createdByName}` : ""}
      </div>
    </Panel>
  );
}
