import { initials } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  ExternalLink,
  MapPinned,
  Phone,
  UserRound,
} from "lucide-react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn, motion, quick, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { cn, formatDateTime, formatDay } from "@/lib/utils";
import { type Visit, type VisitDetail, visitQuery } from "./api";
import { CheckInPanel } from "./check-in";
import { CompleteForm } from "./complete-form";
import { PhotoGallery } from "./photo-gallery";
import { ReviewPanel } from "./review-panel";
import { locationQuality, MapPreview, mapsSearchUrl, StatusBadge, sessionDuration } from "./status";

const route = getRouteApi("/_app/field-visits/$id");

const executiveOf = (v: Visit) => v.executiveName ?? (v.assignedTo ? "Former user" : "Unassigned");

export function VisitPage() {
  const { id } = route.useParams();
  const { data } = useSuspenseQuery(visitQuery(Number(id)));
  const v = data.visit;
  const hasGps = v.checkinLat !== null && v.checkinLng !== null;

  return (
    <>
      <PageHeader
        back={
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to="/field-visits">
              <ArrowLeft /> Field Sales
            </Link>
          </Button>
        }
        title={
          <span className="flex min-w-0 items-center gap-3">
            <span
              className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-[15px] font-bold text-accent sm:size-12"
              aria-hidden
            >
              {initials(v.title)}
            </span>
            <span className="min-w-0 break-words">{v.title}</span>
          </span>
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge status={v.status} />
            <span>
              {v.origin === "manager_assigned" ? "Assigned by a manager" : "Started by the executive"}
            </span>
            <span className="text-faint">· Visit #{v.id}</span>
          </span>
        }
        actions={
          <>
            {v.leadId && (
              <Button asChild variant="secondary" size="sm">
                <Link to="/leads/$id" params={{ id: String(v.leadId) }}>
                  <UserRound /> Open lead
                </Link>
              </Button>
            )}
            {v.companyId && (
              <Button asChild variant="secondary" size="sm">
                <Link to="/contacts/companies/$id" params={{ id: String(v.companyId) }}>
                  <Building2 /> Open company
                </Link>
              </Button>
            )}
            <Button asChild variant="secondary" size="sm">
              <a href={mapsSearchUrl(v.locationAddress)} target="_blank" rel="noopener noreferrer">
                <ExternalLink /> Open in Maps
              </a>
            </Button>
          </>
        }
      />

      {v.reviewStatus === "returned" && (
        <FadeIn className="mb-4">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-panel border border-danger/30 bg-danger-soft px-4 py-3 text-[14px]"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <p className="min-w-0 break-words">
              <strong className="text-danger">Returned for correction:</strong> {v.reviewComment}
            </p>
          </div>
        </FadeIn>
      )}
      {v.reviewStatus === "accepted" && (
        <FadeIn className="mb-4">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-panel border border-success/30 bg-success-soft px-4 py-3 text-[14px]"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            <p className="min-w-0">
              Accepted by {v.reviewerName ?? "a manager"}
              {v.reviewedAt && ` on ${formatDateTime(v.reviewedAt)}`}.
              {v.reviewComment ? ` “${v.reviewComment}”` : ""}
            </p>
          </div>
        </FadeIn>
      )}

      <Timeline visit={v} />
      <Summary detail={data} />

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-5">
        <div className="grid min-w-0 content-start gap-4">
          {data.can.checkin && <CheckInPanel key={`checkin-${v.id}`} detail={data} />}
          {data.can.complete && <CompleteForm key={`complete-${v.id}-${v.status}`} detail={data} />}
          {data.can.review && (
            <div className="lg:hidden">
              <ReviewPanel detail={data} />
            </div>
          )}
          {v.completedAt && <Report visit={v} />}
          <Brief visit={v} />
          {v.checkinAt && <CheckInInfo detail={data} hasGps={hasGps} />}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          {data.can.review && (
            <div className="hidden lg:block">
              <ReviewPanel detail={data} />
            </div>
          )}
          <PhotoGallery photos={data.photos} />
        </div>
      </div>
    </>
  );
}

type StepState = "done" | "next" | "alert" | "todo";

function Timeline({ visit: v }: { visit: Visit }) {
  const reduce = useReducedMotion();
  const steps: Array<{ label: string; detail: string; state: StepState }> = [
    {
      label: "Scheduled",
      detail: `${formatDay(v.scheduledDate, { weekday: undefined })}${v.scheduledTime ? ` · ${v.scheduledTime}` : ""}`,
      state: "done",
    },
    {
      label: "Checked in",
      detail: v.checkinAt ? formatDateTime(v.checkinAt) : "Not yet",
      state: v.checkinAt ? "done" : v.status === "scheduled" ? "next" : "todo",
    },
    {
      label: "Report submitted",
      detail: v.submittedAt || v.completedAt ? formatDateTime(v.submittedAt ?? v.completedAt) : "Not yet",
      state: v.completedAt ? "done" : v.status === "checked_in" ? "next" : "todo",
    },
    {
      label: v.reviewStatus === "returned" ? "Returned for correction" : "Manager review",
      detail: v.reviewedAt
        ? formatDateTime(v.reviewedAt)
        : v.reviewStatus === "pending"
          ? "Waiting for review"
          : "Not yet",
      state:
        v.reviewStatus === "accepted"
          ? "done"
          : v.reviewStatus === "returned"
            ? "alert"
            : v.reviewStatus === "pending"
              ? "next"
              : "todo",
    },
  ];
  const dot: Record<StepState, string> = {
    done: "bg-success border-success",
    next: "bg-panel border-accent ring-4 ring-accent/15",
    alert: "bg-danger border-danger",
    todo: "bg-panel border-line-strong",
  };
  return (
    <Panel as="div" className="p-4">
      <ol
        aria-label="Visit progress"
        className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(4,minmax(0,1fr))] sm:gap-2"
      >
        {steps.map((s, i) => (
          <motion.li
            key={s.label}
            className="relative flex min-w-0 items-start gap-3 sm:flex-col sm:gap-2"
            initial={reduce ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...quick, delay: i * 0.05 }}
          >
            <span className="flex items-center gap-2 sm:w-full">
              <span
                className={cn(
                  "size-3.5 shrink-0 rounded-full border-2 transition-colors duration-200",
                  dot[s.state],
                )}
                aria-hidden
              />
              {i < steps.length - 1 && (
                <span
                  className={cn(
                    "hidden h-0.5 flex-1 rounded-full sm:block",
                    s.state === "done" ? "bg-success/50" : "bg-line",
                  )}
                  aria-hidden
                />
              )}
            </span>
            <span className="min-w-0">
              <strong
                className={cn(
                  "block text-[13.5px]",
                  s.state === "alert" && "text-danger",
                  s.state === "todo" && "text-soft",
                )}
              >
                {s.label}
                <span className="sr-only">
                  {s.state === "done"
                    ? " (done)"
                    : s.state === "next"
                      ? " (next)"
                      : s.state === "alert"
                        ? " (needs attention)"
                        : ""}
                </span>
              </strong>
              <small className="tabular block text-[12px] text-faint">{s.detail}</small>
            </span>
          </motion.li>
        ))}
      </ol>
    </Panel>
  );
}

function Summary({ detail }: { detail: VisitDetail }) {
  const v = detail.visit;
  const hasGps = v.checkinLat !== null && v.checkinLng !== null;
  const items: Array<[string, React.ReactNode]> = [
    ["Executive", executiveOf(v)],
    [
      "Contact",
      v.contactPerson || v.leadName ? (
        <span key="contact">
          {v.contactPerson || v.leadName}
          {v.contactDesignation && (
            <small className="block text-[12px] text-faint">{v.contactDesignation}</small>
          )}
        </span>
      ) : null,
    ],
    ["Outcome", v.outcome],
    ["Follow-up", v.followUpDate ? formatDay(v.followUpDate) : null],
    [
      "Check-in location",
      hasGps ? (
        <span key="gps">
          Captured
          {v.checkinAccuracy !== null && (
            <small className="ml-1 text-faint">±{Math.round(v.checkinAccuracy)} m</small>
          )}
        </span>
      ) : v.checkinAt ? (
        <span key="no-gps" className="text-faint">
          No GPS point
        </span>
      ) : null,
    ],
    ["Photos", String(detail.photos.length)],
  ];
  return (
    <dl className="mt-4 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px overflow-hidden rounded-panel border border-line bg-line sm:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(6,minmax(0,1fr))]">
      {items.map(([k, val]) => (
        <div key={k} className="min-w-0 bg-panel px-4 py-3">
          <dt className="text-[12px] font-semibold text-faint">{k}</dt>
          <dd className="mt-0.5 break-words text-[14px] font-semibold">
            {val === null || val === "" || val === undefined ? <span className="text-faint">—</span> : val}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Report({ visit: v }: { visit: Visit }) {
  return (
    <Panel>
      <PanelHeader
        title="Visit report"
        description={v.completedAt ? `Completed ${formatDateTime(v.completedAt)}` : undefined}
      />
      <div className="grid gap-4 p-4">
        <div>
          <h3 className="text-[12px] font-semibold text-faint">Discussion</h3>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px]">{v.discussion || "—"}</p>
        </div>
        {v.notes && (
          <div>
            <h3 className="text-[12px] font-semibold text-faint">Notes</h3>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px]">{v.notes}</p>
          </div>
        )}
        <Facts
          items={[
            ["People met", v.peopleMet],
            ["Outcome", v.outcome],
            ["Next action", v.nextAction],
            ["Follow-up date", v.followUpDate ? formatDay(v.followUpDate) : ""],
            ...(v.noCardReason
              ? ([
                  [
                    "No visiting card",
                    `${v.noCardReason}${v.noCardExplanation ? ` · ${v.noCardExplanation}` : ""}`,
                  ],
                ] as Array<[string, string]>)
              : []),
          ]}
        />
      </div>
    </Panel>
  );
}

function Brief({ visit: v }: { visit: Visit }) {
  const phone = v.contactPhone || v.leadPhone;
  return (
    <Panel>
      <PanelHeader title="Visit brief" />
      <div className="grid gap-4 p-4">
        <div>
          <h3 className="text-[12px] font-semibold text-faint">Purpose</h3>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px]">{v.purpose || "—"}</p>
        </div>
        <Facts
          items={[
            ["Scheduled", `${formatDay(v.scheduledDate)} · ${v.scheduledTime || "Time not set"}`],
            ["Executive", executiveOf(v)],
            ["Contact", v.contactPerson || v.leadName],
            ["Created by", v.creatorName ?? "Former user"],
            [
              "Address",
              <a
                key="addr"
                href={mapsSearchUrl(v.locationAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link underline-offset-4 hover:underline"
              >
                {v.locationAddress}
              </a>,
            ],
            [
              "Contact phone",
              phone ? (
                <a
                  key="tel"
                  href={`tel:${phone}`}
                  className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-link"
                >
                  <Phone className="size-4" aria-hidden /> {phone}
                </a>
              ) : null,
            ],
          ]}
        />
      </div>
    </Panel>
  );
}

function CheckInInfo({ detail, hasGps }: { detail: VisitDetail; hasGps: boolean }) {
  const v = detail.visit;
  const s = detail.session;
  const quality = locationQuality(v.checkinAccuracy);
  return (
    <Panel>
      <PanelHeader title="Check-in" description={formatDateTime(v.checkinAt)} />
      <div className="grid gap-3 p-4">
        <Facts
          items={[
            [
              "Location",
              <span key="loc" className="capitalize">
                {v.locationStatus || "unavailable"}
                {hasGps && (
                  <span className="tabular normal-case text-soft">
                    {" "}
                    · {v.checkinLat!.toFixed(6)}, {v.checkinLng!.toFixed(6)}
                  </span>
                )}
              </span>,
            ],
            ...(s
              ? ([
                  [
                    "Field session",
                    `${formatDay(s.workDate, { weekday: undefined })} · ${sessionDuration(s.startedAt, s.endedAt)}`,
                  ],
                ] as Array<[string, string]>)
              : []),
          ]}
        />
        {hasGps ? (
          <>
            <p className="flex flex-wrap items-center gap-2 text-[13.5px]">
              <Badge tone={v.checkinAccuracy !== null ? quality.tone : "neutral"}>
                GPS accuracy:{" "}
                {v.checkinAccuracy !== null ? `±${Math.round(v.checkinAccuracy)} metres` : "not reported"}
              </Badge>
            </p>
            <MapPreview lat={v.checkinLat!} lng={v.checkinLng!} title="Saved visit check-in location" />
            <a
              href={mapsSearchUrl(`${v.checkinLat},${v.checkinLng}`)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center gap-1.5 text-[13.5px] font-semibold text-link underline-offset-4 hover:underline"
            >
              <MapPinned className="size-4" aria-hidden /> Open check-in point in Google Maps
            </a>
          </>
        ) : (
          <p className="rounded-control bg-panel-tint px-3 py-2 text-[13.5px] text-soft">
            No coordinates were available at check-in. Location status: {v.locationStatus || "unavailable"}.
          </p>
        )}
      </div>
    </Panel>
  );
}
