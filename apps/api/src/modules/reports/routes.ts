// Reports (mounted at /api/reports). Only for people whose roles show them others; each report also needs
// its own module. Downloads need the permission and are written to the activity log.
import { stageLabel } from "@crm/shared/records";
import { REPORTS, type ReportDef, type ReportKey, reportsFor } from "@crm/shared/reports";
import { daysBetween, istStamp, longDate, todayIst } from "@crm/shared/time";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { requirePermission } from "../../auth/middleware";
import { db } from "../../db/client";
import { branches, lenders, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import { type CurrentUser, router } from "../../lib/context";
import { badRequest, forbidden } from "../../lib/errors";
import { attachment } from "../../lib/pdf";
import { v } from "../../lib/validate";
import { caseConfig } from "../customize/service";
import { csvFile, excelFile } from "./files";
import { day, filterFields, filterOptions, readFilters } from "./filters";
import { readReport } from "./service";

const ON_SCREEN = 500;
const IN_FILE = 20_000;

const key = z.object({ key: z.enum(REPORTS.map((r) => r.key) as [ReportKey, ...ReportKey[]]) });
const query = z.object({
  ...filterFields,
  from: day,
  to: day,
  stage: z.string().max(120).optional(),
  status: z.string().max(40).optional(),
  outcome: z.string().max(120).optional(),
});
type Query = z.infer<typeof query>;

function reportFor(me: CurrentUser, k: ReportKey): ReportDef {
  const def = reportsFor(me.grants).find((r) => r.key === k);
  if (!def) throw forbidden("Your role does not include that report.");
  return def;
}

function range(q: Query) {
  const today = todayIst();
  const to = q.to ?? today;
  const from = q.from ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw badRequest("The first day must be before the last.");
  if (daysBetween(from, to) > 366) throw badRequest("Choose up to a year.");
  return { from, to };
}

/** The filters in words, for the file and the log. */
async function inWords(q: Query, def: ReportDef) {
  const out: string[] = [];
  if (q.place?.startsWith("b:")) {
    const [b] = await db
      .select()
      .from(branches)
      .where(eq(branches.id, Number(q.place.slice(2)) || 0));
    out.push(`branch ${b?.name ?? "?"}`);
  } else if (q.place?.startsWith("r:")) out.push(`region ${q.place.slice(2)}`);
  const who = Number(q.person?.replace("team:", "")) || 0;
  if (who) {
    const [u] = await db
      .select({ name: users.name })
      .from(users)
      .where(inArray(users.id, [who]));
    out.push(q.person!.startsWith("team:") ? `${u?.name ?? "?"}'s team` : (u?.name ?? "?"));
  }
  if (q.lender) {
    const [l] = await db.select().from(lenders).where(eq(lenders.id, q.lender));
    out.push(`lender ${l?.name ?? "?"}`);
  }
  if (q.priority) out.push(`priority ${q.priority}`);
  if (q.stage) out.push(`stage ${stageLabel(await caseConfig(), q.stage)}`);
  if (q.status) out.push(def.statuses?.find((s) => s.value === q.status)?.label ?? q.status);
  if (q.outcome) out.push(`outcome ${q.outcome}`);
  return out.join(", ");
}

export const reportsRoutes = router()
  .get("/filters", async (c) => c.json(await filterOptions(c.get("user"))))
  .get("/:key", v("param", key), v("query", query), async (c) => {
    const me = c.get("user");
    const k = c.req.valid("param").key;
    reportFor(me, k);
    const q = c.req.valid("query");
    const { columns, rows } = await readReport(k, {
      ...q,
      me,
      ...range(q),
      f: await readFilters(q),
      exporting: false,
      limit: ON_SCREEN + 1,
    });
    c.header("Cache-Control", "no-store");
    return c.json({ ...range(q), columns, rows: rows.slice(0, ON_SCREEN), more: rows.length > ON_SCREEN });
  })
  .get(
    "/:key/file",
    requirePermission("reports.export"),
    v("param", key),
    v("query", query.extend({ format: z.enum(["xlsx", "csv"]).default("xlsx") })),
    async (c) => {
      const me = c.get("user");
      const k = c.req.valid("param").key;
      const def = reportFor(me, k);
      const { format, ...q } = c.req.valid("query");
      const { from, to } = range(q);
      const { columns, rows } = await readReport(k, {
        ...q,
        me,
        from,
        to,
        f: await readFilters(q),
        exporting: true,
        limit: IN_FILE + 1,
      });
      if (rows.length > IN_FILE)
        throw badRequest("That is more than 20,000 rows. Choose fewer days or a filter.");
      const dates = def.noDates ? `as of ${longDate(todayIst())}` : `${longDate(from)} to ${longDate(to)}`;
      const filters = await inWords(q, def);
      await logActivity(
        db,
        me,
        "Report Exported",
        "report",
        null,
        def.label,
        [dates, filters, `${rows.length} rows`, format].filter(Boolean).join(" · "),
      );
      const bytes =
        format === "csv"
          ? csvFile(columns, rows)
          : await excelFile(
              def.label,
              [
                ["Report", def.label],
                ["Dates", dates],
                ["Filters", filters || "None"],
                ["Rows", String(rows.length)],
                ["Downloaded by", me.name],
                ["Downloaded at", istStamp(new Date())],
              ],
              columns,
              rows,
            );
      const name = `${def.label} ${def.noDates ? todayIst() : `${from} to ${to}`}.${format}`;
      return new Response(bytes, {
        headers: {
          "Content-Type":
            format === "csv"
              ? "text/csv; charset=utf-8"
              : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachment(name),
          "Cache-Control": "private, no-store",
        },
      });
    },
  );
