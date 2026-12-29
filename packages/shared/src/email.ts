// Email notifications: what can be sent, the standard words, the placeholders, and how an email is drawn.
// The preview in the browser and the email that goes out both come from renderEmail(), so they can't differ.
// docs/EMAIL.md explains the whole of it.
import type { ModuleKey } from "./access";

// ---------- placeholders ----------

/** What can be written as {{name}}, with an example for previews and tests. */
export const PLACES = {
  first_name: { label: "Their first name", sample: "Asha" },
  person_name: { label: "Their full name", sample: "Asha Rao" },
  actor_name: { label: "Who did it", sample: "Ravi Kumar" },
  title: { label: "What happened", sample: "Ravi Kumar assigned you a task" },
  details: { label: "More about it", sample: "Please finish it before the review." },
  item: { label: "The task, case or record", sample: "Prepare the weekly report" },
  project: { label: "Project", sample: "Website launch" },
  priority: { label: "Priority", sample: "High" },
  due_date: { label: "Due date", sample: "19 Dec 2026" },
  when: { label: "Date and time", sample: "19 Dec 2026, 15:00 IST" },
  meet_link: { label: "Google Meet link", sample: "https://meet.google.com/abc-defg-hij" },
  count: { label: "How many", sample: "3" },
  tasks: {
    label: "List of tasks",
    sample:
      "• Prepare the weekly report, due today\n• Call the supplier, due today\n• File last month's bills, 2 days late",
  },
  company_name: { label: "Company", sample: "Your company" },
  link: { label: "Link to open it", sample: "https://crm.example.com/tasks/1" },
  today: { label: "Today's date", sample: "19 Dec 2026" },
  year: { label: "This year", sample: "2026" },
} as const;
export type PlaceKey = keyof typeof PLACES;
export type EmailValues = Partial<Record<PlaceKey, string>>;

/** Only in a design: the parts of the email it puts in place. */
export const BLOCKS = {
  logo: "The logo",
  logo_url: "The logo's address, for your own image tag",
  intro: "The message",
  highlight: "The highlighted line",
  outro: "The text after it",
  button: "The button",
  signoff: "The sign-off",
  footer: "The footer",
  subject: "The subject",
  snippet: "The first words, for the inbox list",
} as const;
export type BlockKey = keyof typeof BLOCKS;

const TOKEN = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g;
export const placesIn = (text: string) => [...text.matchAll(TOKEN)].map((m) => m[1]!.toLowerCase());
const unknown = (text: string, known: object) => [
  ...new Set(placesIn(text).filter((k) => !Object.hasOwn(known, k))),
];
const named = (keys: string[]) => keys.map((k) => `{{${k}}}`).join(", ");

// ---------- the emails ----------

export type EmailTemplate = {
  subject: string;
  intro: string;
  /** One line shown large, such as the task's name. */
  highlight: string;
  outro: string;
  /** Blank: no button. */
  button: string;
  /** Its own HTML instead of the company's design. */
  html: string | null;
};

export type EmailEvent = {
  /** The notification's kind (modules/notifications). */
  kind: string;
  label: string;
  about: string;
  group: string;
  module?: ModuleKey;
  /** On until a manager says otherwise. */
  on: boolean;
  /** Placeholders that mean something here, beside the ones every email has. */
  places: PlaceKey[];
  template: EmailTemplate;
};

const HELLO = "Hello **{{first_name}}**!";
const standard = (over: Partial<EmailTemplate> = {}): EmailTemplate => ({
  subject: "{{title}}",
  intro: `${HELLO}\n\n{{title}}.`,
  highlight: "",
  outro: "{{details}}",
  button: "Open it",
  html: null,
  ...over,
});
const COMMON: PlaceKey[] = ["first_name", "person_name", "title", "company_name", "link", "today", "year"];
const BY: PlaceKey[] = ["actor_name", "details"];
const TASK: PlaceKey[] = [...BY, "item", "project", "priority", "due_date"];

const event = (
  group: string,
  module: ModuleKey | undefined,
  kind: string,
  label: string,
  about: string,
  on: boolean,
  places: PlaceKey[],
  template: Partial<EmailTemplate> = {},
): EmailEvent => ({ group, module, kind, label, about, on, places, template: standard(template) });

/** By number only, without what was typed about it: a borrower's details never go into an email. */
const caseEvent = (kind: string, label: string, about: string, on = false) =>
  event("Cases", "cases", kind, label, about, on, ["actor_name", "item"], {
    outro: "",
    button: "Open the case",
  });

const MEETING: PlaceKey[] = ["actor_name", "item", "when", "meet_link"];
/** Google Meet meetings. "Join" emails open the Meet link itself; the others open the meeting in the CRM. */
const MEETINGS: EmailEvent[] = [
  event(
    "Meetings",
    undefined,
    "meeting_invite",
    "Invited to a meeting",
    "To each person invited to a scheduled meeting.",
    true,
    MEETING,
    {
      subject: "Meeting: {{item}}",
      intro: `${HELLO}\n\n{{actor_name}} invited you to a meeting:`,
      highlight: "{{item}}",
      outro: "When: **{{when}}**\nJoin link: {{meet_link}}",
      button: "Open the meeting",
    },
  ),
  event(
    "Meetings",
    undefined,
    "meeting_started",
    "Meeting started now",
    "To each person invited, when someone starts a meeting on the spot.",
    true,
    MEETING,
    {
      subject: "Join now: {{item}}",
      intro: `${HELLO}\n\n{{actor_name}} started a meeting and is waiting for you:`,
      highlight: "{{item}}",
      outro: "",
      button: "Join the meeting",
    },
  ),
  event(
    "Meetings",
    undefined,
    "meeting_soon",
    "Meeting in 5 minutes",
    "Five minutes before a meeting starts, to everyone in it.",
    true,
    ["item", "when", "meet_link"],
    {
      subject: "{{title}}: {{item}}",
      intro: `${HELLO}\n\nYour meeting is about to start:`,
      highlight: "{{item}}",
      outro: "Starts: **{{when}}**",
      button: "Join the meeting",
    },
  ),
  event(
    "Meetings",
    undefined,
    "meeting_changed",
    "Meeting moved or cancelled",
    "To the people invited, when its time changes, it is cancelled, or they are taken off it.",
    true,
    ["actor_name", "item", "when", "details"],
    {
      subject: "{{title}}",
      intro: `${HELLO}\n\n{{title}}:`,
      highlight: "{{item}}",
      outro: "{{details}}",
      button: "Open my meetings",
    },
  ),
];

/** Every email the CRM can send. A new one only needs its notification's kind listed here. */
export const EMAIL_EVENTS: EmailEvent[] = [
  event("Tasks", "tasks", "task_assigned", "Task assigned", "To the person a task is given to.", true, TASK, {
    subject: "New task: {{item}}",
    intro: `${HELLO}\n\n{{actor_name}} assigned you a task:`,
    highlight: "{{item}}",
    outro: "Due: **{{due_date}}**\nPriority: {{priority}}\nProject: {{project}}",
    button: "Open the task",
  }),
  event(
    "Tasks",
    "tasks",
    "task_daily",
    "Daily list of due tasks",
    "Once each working day, to everyone with tasks due today or late.",
    true,
    ["count", "tasks"],
    {
      subject: "Your tasks for {{today}}",
      intro: `${HELLO}\n\nTasks due today or late:`,
      highlight: "{{count}}",
      outro: "{{tasks}}",
      button: "Open my tasks",
    },
  ),
  event(
    "Tasks",
    "tasks",
    "task_changed",
    "Task changed",
    "When someone moves, cancels or reopens it.",
    false,
    TASK,
    { button: "Open the task" },
  ),
  event(
    "Tasks",
    "tasks",
    "task_comment",
    "Comment on a task",
    "To its people. Can be many emails a day.",
    false,
    TASK,
    { button: "Open the task" },
  ),
  event(
    "Leads",
    "leads",
    "lead_assigned",
    "Lead assigned",
    "To the person a lead is given to.",
    true,
    [...BY, "item"],
    {
      subject: "New lead: {{item}}",
      intro: `${HELLO}\n\n{{actor_name}} gave you a lead:`,
      highlight: "{{item}}",
      outro: "",
      button: "Open the lead",
    },
  ),
  event(
    "Leads",
    "leads",
    "lead_followup",
    "Follow-up handed over",
    "To the manager asked to follow up a lead.",
    true,
    [...BY, "item"],
    {
      intro: `${HELLO}\n\n{{title}}:`,
      highlight: "{{item}}",
      outro: "",
      button: "Open the lead",
    },
  ),
  caseEvent(
    "case_assigned",
    "Case assigned",
    "To the person a case is given to, or who now manages it.",
    true,
  ),
  caseEvent("case_visit", "Visit planned", "When a visit is given to someone, changed or cancelled."),
  caseEvent("case_visit_due", "Visit today", "On the day, to the person making it."),
  caseEvent("case_visit_late", "Visit did not happen", "The day after, to the case's manager."),
  caseEvent("case_followup", "Follow-up given", "To the person a follow-up is given to."),
  caseEvent("case_followup_soon", "Follow-up coming up", "A few days before, as set for cases."),
  caseEvent("case_followup_due", "Follow-up today", "On the day."),
  caseEvent("case_followup_late", "Follow-up overdue", "The day after, also to the case's manager."),
  caseEvent("case_result", "Visit result", "To the case's manager."),
  caseEvent("case_payment", "Payment to verify", "To the people who may verify a reported payment."),
  caseEvent("case_stage", "Case moved on", "When a case changes stage."),
  event(
    "Attendance",
    "attendance",
    "attendance_decision",
    "Request decided",
    "Leave, correction or work from home approved or rejected.",
    true,
    BY,
    { button: "Open attendance" },
  ),
  event(
    "Attendance",
    "attendance",
    "attendance_request",
    "Request to decide",
    "Leave or a correction, to the people who decide it.",
    false,
    BY,
    { button: "Open approvals" },
  ),
  event(
    "Attendance",
    "attendance",
    "attendance_wfh",
    "Working from home to decide",
    "To the people who decide it.",
    false,
    BY,
    { button: "Open approvals" },
  ),
  event(
    "Attendance",
    "attendance",
    "attendance_missing",
    "Punch without a selfie or location",
    "To the people who decide attendance.",
    false,
    BY,
    { button: "Open approvals" },
  ),
  event(
    "Renewals",
    "renewals",
    "renewal_due",
    "Renewal coming up",
    "To its owner, and to managers in the last week.",
    false,
    ["details", "item"],
    { button: "Open the renewal" },
  ),
  event(
    "Renewals",
    "renewals",
    "renewal_overdue",
    "Renewal overdue",
    "To its owner and managers.",
    false,
    ["details", "item"],
    { button: "Open the renewal" },
  ),
  event(
    "Team Work",
    "team_work",
    "teamwork_reminder",
    "Write today's summary",
    "To people who worked today and have not written it.",
    false,
    ["details"],
    { button: "Write it" },
  ),
  event(
    "Team Work",
    "team_work",
    "teamwork_digest",
    "The day in one line",
    "To managers, each evening.",
    false,
    ["details"],
    { button: "Open the digest" },
  ),
  event(
    "Daily report",
    "cases",
    "recovery_reminder",
    "Write today's daily report",
    "To people who worked on cases today and have not written their note.",
    false,
    ["details"],
    { button: "Write it" },
  ),
  event(
    "Daily report",
    "cases",
    "recovery_digest",
    "Daily report in one line",
    "To managers, each evening: reports in, visits and amounts reported.",
    false,
    ["details"],
    { button: "Open the daily report" },
  ),
  ...MEETINGS,
  event("Account", undefined, "billing", "Plan and payment reminders", "To managers.", false, ["details"], {
    button: "Open the plan",
  }),
  event(
    "Account",
    undefined,
    "help_reply",
    "Support answered",
    "To the manager who asked.",
    false,
    ["details"],
    { button: "Read the answer" },
  ),
];
export const emailEvent = (kind: string) => EMAIL_EVENTS.find((e) => e.kind === kind);
export const placesFor = (e: EmailEvent) => [...new Set([...COMMON, ...e.places])];

/** Example values for one email. What it doesn't have is left out, as it will be. */
export function sampleValues(e: EmailEvent, company: string, firstName = "Asha"): EmailValues {
  const out: EmailValues = {};
  for (const k of placesFor(e)) out[k] = PLACES[k].sample;
  out.company_name = company;
  out.first_name = firstName;
  if (!e.kind.startsWith("task_assigned")) out.title = e.label;
  if (e.group === "Cases") out.item = "C-000012";
  if (e.group === "Leads") out.item = "Sunrise Bakery";
  if (e.group === "Renewals") out.item = "sunrisebakery.com";
  if (e.group === "Meetings") out.item = "Weekly review";
  return out;
}

export const TEMPLATE_LIMITS = {
  subject: 200,
  intro: 4000,
  highlight: 300,
  outro: 4000,
  button: 60,
} as const;

/** Problems with the words of an email, by field. Empty when it can be saved. */
export function templateProblems(t: EmailTemplate): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, max] of Object.entries(TEMPLATE_LIMITS)) {
    const text = t[k as keyof typeof TEMPLATE_LIMITS];
    const wrong = unknown(text, PLACES);
    if (text.length > max) out[k] = `Use at most ${max} characters.`;
    else if (wrong.length) out[k] = `There is no placeholder called ${named(wrong)}.`;
  }
  if (!t.subject.trim()) out.subject = "Write a subject.";
  if (t.html === null && !`${t.intro}${t.highlight}${t.outro}`.trim()) out.intro = "Write a message.";
  if (t.html !== null) {
    const problem = htmlProblem(t.html);
    if (problem) out.html = problem;
  }
  return out;
}

// ---------- the design ----------

export const EMAIL_FONTS = {
  sans: { label: "Clean (Helvetica, Arial)", stack: "Helvetica, Arial, sans-serif" },
  modern: { label: "Modern (Segoe UI, Roboto)", stack: "'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
  verdana: { label: "Wide (Verdana)", stack: "Verdana, Geneva, sans-serif" },
  serif: { label: "Classic (Georgia)", stack: "Georgia, 'Times New Roman', serif" },
} as const;
export type EmailFont = keyof typeof EMAIL_FONTS;

export type EmailDesign = {
  mode: "default" | "html";
  /** The company's own HTML, kept while the default design is in use. */
  html: string;
  logo: boolean;
  logoWidth: number;
  align: "left" | "center";
  page: string;
  card: string;
  text: string;
  /** The highlighted line and the band along the top. */
  accent: string;
  buttonColour: string;
  /** A second colour in the band along the top. Blank: no band. */
  band: string;
  font: EmailFont;
  signoff: string;
  footer: string;
  /** Small print under the footer. Each is left out when blank. */
  copyright: string;
  /** Opens in Google Maps. */
  address: string;
  privacyUrl: string;
  /** Rounded corners on the card and the button. */
  rounded: boolean;
};

/** The standard design. QuantumLoop's own has its navy and red; another company's is plain navy. */
export const standardDesign = (own = false): EmailDesign => ({
  mode: "default",
  html: "",
  logo: true,
  logoWidth: 190,
  align: "left",
  page: own ? "#f3f5f9" : "#f5f6f8",
  card: "#ffffff",
  text: "#253138",
  accent: own ? "#272e54" : "#293358",
  buttonColour: own ? "#272e54" : "#293358",
  band: own ? "#e31e23" : "",
  font: "sans",
  signoff: "Thank you,\nThe {{company_name}} Team",
  footer:
    "This email was sent to you because you use {{company_name}}'s CRM. You can choose which emails you get on your profile.",
  copyright: "© {{year}} {{company_name}}",
  address: own
    ? "H.No: 1-4-214/26P, P No 26, Sangamitra Enclave, ECIL, Secunderabad, Hyderabad - 500062, Telangana"
    : "",
  privacyUrl: own ? "https://www.quantumloop.cloud" : "",
  rounded: false,
});

const COLOUR = /^#[0-9a-f]{6}$/i;
const SIGN_PLACES = { company_name: 1, first_name: 1, person_name: 1, today: 1, year: 1 };
const WEB = /^https?:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i;
/** "www.example.com" as people type it. */
export const webAddress = (typed: string) => {
  const s = typed.trim();
  return s && !/^[a-z]+:/i.test(s) ? `https://${s}` : s;
};
export function designProblems(d: EmailDesign): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["page", "card", "text", "accent", "buttonColour"] as const)
    if (!COLOUR.test(d[k])) out[k] = "Use a colour such as #272e54.";
  if (d.band && !COLOUR.test(d.band)) out.band = "Use a colour such as #e31e23, or leave it blank.";
  if (!(d.logoWidth >= 60 && d.logoWidth <= 400)) out.logoWidth = "Between 60 and 400.";
  if (d.privacyUrl && !WEB.test(webAddress(d.privacyUrl)))
    out.privacyUrl = "Enter a web address, or leave it blank.";
  for (const k of ["signoff", "footer", "copyright", "address"] as const) {
    const wrong = unknown(d[k], SIGN_PLACES);
    if (wrong.length) out[k] = `${named(wrong)} can't be used here.`;
    else if (d[k].length > 1000) out[k] = "Use at most 1000 characters.";
  }
  if (d.mode === "html") {
    const problem = htmlProblem(d.html);
    if (problem) out.html = problem;
  }
  return out;
}

export const HTML_MAX = 100_000;
const REFUSED: Array<[RegExp, string]> = [
  [/<\s*script/i, "scripts"],
  [/<\s*(iframe|frame|object|embed|applet)/i, "frames"],
  [/<\s*(form|input|textarea|select)\b/i, "forms"],
  [/<[^>]+[\s"'/]on[a-z]+\s*=/i, "script attributes such as onclick"],
  [/(href|src)\s*=\s*["']?\s*javascript:/i, "javascript links"],
  [/<\s*base\b|http-equiv\s*=\s*["']?refresh/i, "tags that change where links go"],
];
/** Why this HTML can't be a design, or null. */
export function htmlProblem(html: string): string | null {
  if (!html.trim()) return "Paste your HTML.";
  if (html.length > HTML_MAX)
    return `This is too long: Gmail cuts emails over about 100 KB. Use at most ${HTML_MAX.toLocaleString("en-IN")} characters.`;
  const bad = REFUSED.find(([re]) => re.test(html));
  if (bad) return `Email apps block ${bad[1]}. Take them out first.`;
  const used = placesIn(html);
  const wrong = unknown(html, { ...PLACES, ...BLOCKS });
  if (wrong.length) return `There is no placeholder called ${named(wrong)}.`;
  if (!used.some((k) => ["intro", "highlight", "outro", "title", "item", "tasks"].includes(k)))
    return "Put {{intro}} where the message goes, or every email would say the same thing.";
  return null;
}

// ---------- drawing ----------

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
/** Put values in. Anything without one becomes nothing. */
const put = (text: string, values: Record<string, string | undefined>, as: (v: string) => string) =>
  text.replace(TOKEN, (_, k: string) => as(values[k.toLowerCase()] ?? ""));

/** A line whose placeholders are all empty says nothing ("Project: "), so it goes. */
const filled = (text: string, values: EmailValues) =>
  text
    .split("\n")
    .filter((line) => {
      const used = placesIn(line) as PlaceKey[];
      return !used.length || used.some((k) => (values[k] ?? "").trim());
    })
    .join("\n")
    .trim();

/** Words to HTML: escaped, **bold**, a blank line between paragraphs. */
function paragraphs(text: string, values: EmailValues, style: string) {
  const body = filled(text, values);
  if (!body) return "";
  return body
    .split(/\n\s*\n/)
    .map((p) => {
      const html = esc(p.trim()).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      const done = put(html, values, (v) => esc(v)).replace(/\n/g, "<br>");
      return `<p style="margin:0 0 18px;${style}">${done}</p>`;
    })
    .join("\n");
}
const plain = (text: string, values: EmailValues) =>
  put(filled(text, values).replace(/\*\*(.+?)\*\*/g, "$1"), values, (v) => v);

/** White or navy, whichever reads better on a colour. */
export function inkOn(colour: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(colour.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#16233a" : "#ffffff";
}

/** The default design as HTML with its placeholders: what is sent, and what "start from it" copies. */
export function defaultHtml(d: EmailDesign) {
  const font = EMAIL_FONTS[d.font].stack;
  const corner = (at: string) => (d.rounded ? `border-radius:${at};` : "");
  const band = d.band
    ? `
          <tr>
            <td style="padding:0;font-size:0;line-height:0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="74%" height="6" bgcolor="${d.accent}" style="height:6px;${corner("10px 0 0 0")}">&nbsp;</td>
                  <td width="26%" height="6" bgcolor="${d.band}" style="height:6px;${corner("0 10px 0 0")}">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>{{subject}}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .pad { padding-left: 22px !important; padding-right: 22px !important; }
      .outer { padding: 0 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${d.page};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">{{snippet}}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${d.page}">
    <tr>
      <td class="outer" align="center" style="padding:32px 12px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${d.card}" style="width:100%;max-width:600px;background:${d.card};${corner("10px")}">${band}
          <tr>
            <td class="pad" align="${d.align}" style="padding:34px 44px 6px;">{{logo}}</td>
          </tr>
          <tr>
            <td class="pad" align="${d.align}" style="padding:22px 44px 12px;font-family:${font};font-size:16px;line-height:1.65;color:${d.text};">
{{intro}}
{{highlight}}
{{outro}}
{{button}}
{{signoff}}
            </td>
          </tr>
          <tr>
            <td class="pad" style="padding:6px 44px 0;"><div style="height:2px;font-size:0;line-height:0;background:#e7e8e9;">&nbsp;</div></td>
          </tr>
          <tr>
            <td class="pad" align="${d.align}" style="padding:18px 44px 30px;font-family:${font};font-size:12px;line-height:1.5;color:#5b6570;">
{{footer}}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderEmail(input: {
  template: EmailTemplate;
  design: EmailDesign;
  values: EmailValues;
  /** Where the logo is: an address in a preview, cid:logo in an email. Null: the company's name instead. */
  logo: string | null;
}): { subject: string; html: string; text: string } {
  const { template: t, design: d, values } = input;
  const company = values.company_name ?? "";
  const font = EMAIL_FONTS[d.font].stack;
  const link = values.link ?? "";
  // One line whatever was typed or named, so nothing can add a header.
  const subject =
    put(t.subject, values, (v) => v)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 250) || company;
  const intro = paragraphs(t.intro, values, "");
  const outro = paragraphs(t.outro, values, "");
  const big = plain(t.highlight, values).replace(/\s+/g, " ").trim();
  const button = plain(t.button, values).trim();
  const ink = inkOn(d.buttonColour);
  const round = d.rounded ? "border-radius:7px;" : "";
  const privacy = webAddress(d.privacyUrl);
  const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.address)}`;
  const small = (html: string) => `<p style="margin:0 0 8px;">${html}</p>`;
  const under = (href: string, words: string, colour: string) =>
    `<a href="${esc(href)}" style="color:${colour};text-decoration:underline;">${esc(words)}</a>`;
  const copyright = plain(d.copyright, values);
  const blocks: Record<BlockKey, string> = {
    subject: esc(subject),
    snippet: esc([plain(t.intro, values), big].join(" ").replace(/\s+/g, " ").trim().slice(0, 140)),
    logo_url: input.logo ? esc(input.logo) : "",
    logo: !d.logo
      ? ""
      : input.logo
        ? `<img src="${esc(input.logo)}" alt="${esc(company)}" width="${d.logoWidth}" style="display:inline-block;width:${d.logoWidth}px;max-width:100%;height:auto;border:0;">`
        : `<span style="font-family:${font};font-size:22px;font-weight:bold;color:${d.accent};">${esc(company)}</span>`,
    intro,
    // A short one, such as a code or a number, is larger than a long name.
    highlight: big
      ? `<div style="margin:10px 0 26px;font-family:${font};font-size:${big.length <= 12 ? 44 : big.length <= 40 ? 28 : 22}px;line-height:1.25;font-weight:600;color:${d.accent};word-break:break-word;">${esc(big)}</div>`
      : "",
    outro,
    button:
      button && link
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ${d.align === "center" ? 'align="center" ' : ""}style="margin:8px 0 28px;${d.align === "center" ? "margin-left:auto;margin-right:auto;" : ""}"><tr><td bgcolor="${d.buttonColour}" style="${round}"><a href="${esc(link)}" style="display:inline-block;padding:12px 24px;font-family:${font};font-size:15px;font-weight:bold;line-height:1.2;color:${ink};text-decoration:none;${round}">${esc(button)}</a></td></tr></table>`
        : "",
    signoff: paragraphs(d.signoff, values, ""),
    footer: [
      paragraphs(d.footer, values, ""),
      copyright && small(esc(copyright)),
      d.address.trim() && small(under(map, d.address.trim(), "#1155cc")),
      privacy && small(under(privacy, "Privacy Policy", "#253138")),
    ]
      .filter(Boolean)
      .join("\n"),
  };
  const layout = t.html ?? (d.mode === "html" ? d.html : defaultHtml(d));
  // One pass: a value that itself looks like a placeholder is never filled in again.
  const html = layout.replace(TOKEN, (_, raw: string) => {
    const k = raw.toLowerCase();
    if (Object.hasOwn(blocks, k)) return blocks[k as BlockKey];
    return esc(values[k as PlaceKey] ?? "").replace(/\n/g, "<br>");
  });
  const text = [
    plain(t.intro, values),
    big,
    plain(t.outro, values),
    button && link ? `${button}: ${link}` : "",
    plain(d.signoff, values),
    plain(d.footer, values),
    [copyright, d.address.trim(), privacy && `Privacy Policy: ${privacy}`].filter(Boolean).join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}

// ---------- sending ----------

export type SmtpSecurity = "tls" | "starttls" | "none";
/** Ready-made settings for the usual services; the user name and password are the person's own. */
export const SMTP_PRESETS: Array<{
  id: string;
  name: string;
  host: string;
  port: number;
  security: SmtpSecurity;
  username?: string;
  hint: string;
}> = [
  {
    id: "brevo",
    name: "Brevo",
    host: "smtp-relay.brevo.com",
    port: 587,
    security: "starttls",
    hint: "In Brevo, open SMTP & API. Use the SMTP login shown there and an SMTP key as the password.",
  },
  {
    id: "resend",
    name: "Resend",
    host: "smtp.resend.com",
    port: 465,
    security: "tls",
    username: "resend",
    hint: "The user name is always resend. The password is an API key made in Resend.",
  },
  {
    id: "gmail",
    name: "Gmail or Google Workspace",
    host: "smtp.gmail.com",
    port: 465,
    security: "tls",
    hint: "Use your full Gmail address and an app password: Google Account, Security, 2-Step Verification, App passwords. Your normal password will not work.",
  },
  {
    id: "microsoft",
    name: "Microsoft 365",
    host: "smtp.office365.com",
    port: 587,
    security: "starttls",
    hint: "Use the mailbox's full address. Your Microsoft 365 admin must allow SMTP sign-in for that mailbox.",
  },
  {
    id: "ses",
    name: "Amazon SES",
    host: "email-smtp.ap-south-1.amazonaws.com",
    port: 587,
    security: "starttls",
    hint: "Change ap-south-1 to your region. Use SMTP credentials made in SES, not your AWS keys.",
  },
];
