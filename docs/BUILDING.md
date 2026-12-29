# Building a v2 module — conventions

Read this before writing code. The product spec is `../../docs/rewrite/SPEC.md` (behaviour, exact log
strings, decisions) and `../../docs/rewrite/PLAN.md` (stack, rules). The Flask app (`../../app.py`,
`../../templates/`, `../../static/`) is the behaviour reference: read the module's code before porting.

## Companies (read this first)

One server runs many companies, each with its own database. The address of a request decides which
(`apps/api/src/tenancy/middleware.ts`), and everything below that runs inside `runInTenant()`.

- `db` is always the current company's database. There is no company id in any table and none is needed.
- **Never keep per-user or per-record state in a plain module-level `Map` or variable.** Ids repeat
  between companies. Use `perTenant(() => new Map())` from `tenancy/context.ts`.
- `registerJob({ run })` runs once for every active company. Give it a `module` if it belongs to one. Each
  company's turn has connections of its own that are closed when it ends (`withOwnConnections` in
  `db/client.ts`), so going round every company never holds a connection open for each. Use the same for
  anything else that visits many companies; work that outlives its turn falls back to the ordinary pool.
- Hash and check passwords only through `lib/passwords.ts`. Each one takes 64 MB and the service has 300 MB,
  so they run two at a time; a sign-in counts its failed attempts again inside `passwordWork`.
- Callbacks that start outside a request (a socket event) must be put back with `runInTenant`.
- Files go through `storage`, which adds the company's folder. Links to the app use `tenantOrigin()`.
- Nothing may say "QuantumLoop" or use its details for other companies: use `currentTenant().name`. That
  includes where it is: the state a company sells from, for GST, is the one its own GSTIN names
  (`homeState` in `modules/invoices/service.ts`).
- A company's own domain is never under `PLATFORM_DOMAIN` (`moveCompany` refuses it), and may start with
  anything, "admin." included: the web app asks the server whether an address is the super admin site.
- Anything taken from this server's settings (`env`) that grants access belongs to the first company only.
- Tables for companies and super admins live in the control database: `tenancy/schema.ts`, then
  `bun run db:generate:control` in `apps/api`.
- `tenancy/tenancy.test.ts` runs two companies with the same ids side by side. Add to it when you add
  something that is shared between requests.

Locally: `http://localhost:5173` is the first company, `http://<name>.localhost:5173` the others and
`http://admin.localhost:5173` the super admin site (`bun run create-admin you@example.com "Your Name"` in
`apps/api` prints the first setup link).

## Who sees whom

A role has modules, a **reach** (own, team, branch, region, everyone) and **permissions**
(`packages/shared/src/access.ts`). What a person's roles add up to is `user.grants`, kept per module:
seeing everyone's attendance never widens their view of leads.

- `user.role === "manager"` and `managerOnly` mean the Manager level: the whole company. Someone whose role
  only reaches a branch is **not** a manager there, so a new manager-only feature is closed to them until you
  open it on purpose.
- To open one: `overseesIn(module)` or `requirePermission(key)` on the route, **and** limit the result with
  `seenIn(user, module)` / `allowedFor(user, permission)` from `lib/scope.ts`. The first says they may do it
  for somebody; only the second says for whom. `null` means everyone.
- Something out of reach answers 404, the same as something that does not exist.
- Nobody manages someone with a stronger role, or gives a role stronger than their own
  (`modules/users/manage.ts`, `roleWithin`).
- Someone in a branch no longer sees other branches' loose tasks or Team Work board. Companies without
  branches are unaffected.
- Log changes with `logActivity(..., changesIn(old, set))` so the log keeps before and after, and a reason
  where one is asked for. The database refuses to change or delete log rows.
- **Who can be given cases** is `worksCases(roles)` (`shared/access.ts`, on the viewer as
  `worksCases`): a role that includes cases and reaches only its own records, or may manage cases, or is
  the Manager level. Roles that see everyone but manage nothing (the auditor, Accounts) cannot. It decides
  who is offered as an assignee and who owes the daily note.
- `modules/users/access.test.ts` has two regions, three branches and every template role. Add to it.
- In a subquery inside a select list, write `outer(users.id)` from `lib/sqlx.ts`, never `users.id`. Drizzle
  shortens the latter to `"id"` when the query reads one table, which inside the subquery quietly means
  another table's id.

## Each company's own setup

A company can rename, require and hide built-in fields, add its own, and set its lists and stages
(`packages/shared/src/records.ts`, saved in `record_settings`, read with `leadConfig()`). So for leads:

- Never compare with a stage's name. Use its `kind`: `stagesOf(config, "won")`, `closedStages(config)`.
- Never print a stored value. Use `stageLabel`, `optionLabel` or `showValue`: the key stays, the label changes.
- Draw forms with `RecordSections` and details with `RecordDetails`; check them with `formProblems`.
- Say what the company calls them: `useLeadNames()`.
- A new built-in field goes in `LEAD_BUILT_INS`. Companies that already saved a setup get it hidden.
- Another kind of record (Cases) joins by adding it to `RECORD_TYPES`, its built-ins and its table in
  `modules/customize/service.ts`; it needs `stage` and `custom` columns.
- Five kinds of record have a setup: lead, case, task, project and company (`RECORD_INFO` in
  `shared/records.ts`). To make something new built in, add it to that kind's `*_BUILT_INS`; `later` means it
  can't be required, `typed` that people may type an option of their own.
- Screens take names, labels and options from `useSetup`, `useNames` and `useOption`, never from a constant.
- A company made along the way (a lead, an import) starts in `newCompanyStatus()`.

## Recovery cases

Module `cases`, off for the first company. API in `modules/cases`, screens in `features/cases`, setup in
`records.ts` (the `case` record type: fields, stages, lists), so everything on the Customise page works for
cases as it does for leads.

- **Who sees a case** is only in `cases/policy.ts`: people it is given to (the case, or an open visit or
  follow-up on it) and those whose role reaches its branch or people. Others get 404. Use `visibleCase`,
  `caseFor` (with a permission) or `mayWork`; never query a case by id alone.
- **Borrower details stay on the case.** Notifications, the activity log and titles use `C-000012` only. The
  account number is masked in lists and for people without `cases.manage`.
- **Location is read only when someone taps a button** (`lib/location.ts`). Being far away, weak GPS, no
  location or odd hours ask for a reason (409 with `concerns`) and never block. The blocks are a pause on the
  borrower and, if set, the notice rule.
- **Anyone working on a case may add a visit of their own** (`scheduleVisit`); sending someone else needs
  `cases.manage`. The case's manager is told.
- **A visit goes to the case's address**; nobody types one. Editing it moves the visits still to be made.
- **The daily report** (`cases/daily.ts`, Recovery → Daily report) is worked out from the records, never
  copied: a visit counts for the person it was given to on the day it ended, a payment or promise for
  whoever recorded it, a closed case for its assignee, a follow-up for whoever set it (a promise sets one
  too). The note is Team Work's `work_reports` row, so a person writes one note a day whichever page they use.
- **Joining details** (`users/hr.ts`): department and designation come from the company's lists
  (Customise → Company); a name taken off a list stays on the people who have it. Only *that* documents
  were checked is kept, with who and when, never a number or a copy. Address and second number are
  private like the date of birth, and kept out of the activity log.
- **Visit photos** come from the camera only, while the visit is under way, by the person making it. Once
  submitted they cannot be added to or removed. A visit rule can ask for one; without it a reason is given.
- **The outcome decides what a visit's form asks** (`outcomeAsks` in `shared/records.ts`, by the option's key,
  so renaming one changes nothing): a reported payment asks how much and whether that was all of it, a
  commitment asks for the promise, a call back asks for the day. The server refuses the first two without it.
- **What a visitor needs is on the visit page** (`BorrowerCard`): photo, amount due, promises, payments and the
  last visit. It goes from someone's past visits together with the phone number, unless the case is theirs.
- **A borrower's photo** (`setBorrowerPhoto`) belongs to the borrower, so all their cases show it. Anyone
  working on one may change it, and it is served only through a case they can see.
- **No money passes through.** Promises and reported payments are notes; someone else verifies them, and
  someone else confirms a promise as kept. A mistake is **withdrawn** (status `withdrawn`, with a reason),
  and a decision can be undone with a reason. **Every total leaves withdrawn rows out**, as it does rejected
  ones: `caseMoney()`, the daily report, the dashboard and the payments report. A new sum over
  `case_payments` must do the same.
- **A person with recovery records is deactivated, never removed**: `DELETE /api/users/:id` refuses with
  409. A deactivated assignee counts as "Not assigned" (`notAssigned()` in `cases/policy.ts`), and they stay
  in the daily report totals of the days they worked.
- **A new case's manager** is the assignee's supervisor when that person may manage cases, otherwise
  whoever added it. Unassigning leaves planned visits and open follow-ups with nobody until the next
  assignee, and nobody may unassign a case they would then lose sight of.
- A visit's result carries a `clientId`, so sending it twice counts once. The form is kept in the browser
  until the server has it.
- `case_events` is append-only, like the activity log. Corrections log what was there before.
- **Files** on leads and cases go through `/api/files`: uploaded first, tied to the record on save
  (`tieFiles`), opened only by people who see the record, cleared after a day if never used. Nothing in the
  database ties a file to its record, so whatever deletes a record calls `dropFilesOf`, and deleting a File
  field calls `dropFilesOfFields`. The hourly `clearOrphanedFiles` is only the net under those.
- **Punching with a selfie or location** (`attendance/evidence.ts`) is a setting. The plain punch routes
  refuse when it is on.
- For an action that needs a reason or a day, describe it as an `Ask` (`components/ui/ask.tsx`).

## Tasks

- `modules/tasks/rules.ts` decides who may do what. A task is *controlled* when it is linked to a case, or when
  the company switched strict task rules on (`task_settings`, Customise → Company). On a controlled task only
  a manager, its creator, someone who manages the case, or a role with `tasks.manage` that reaches its people
  may reassign, move, cancel or reopen it, with a reason. Cancelled and Unsuccessful always need a reason.
- A task belongs to a project or to a case, never both. An open task opens its case to whoever has it
  (`givenTo` in `cases/policy.ts`), so giving one to someone else takes `cases.manage`.
- Notifications name a task on a case by the case's number only. They show on lock screens.
- Companies name their own task and project statuses, so code never compares a status. What it means is kept
  beside it in `closed_as` (`won`, `lost`, `stopped`, or null while open): `openTasks` in SQL, `isFinished()`
  elsewhere. Write both together with `closedAs(config, status)`; `syncClosed` puts them right after a setup
  change or an import.
- On the web, `useSetStatus`, `useSetDates` and `useUpdateTask` ask for the reason themselves.

## Starting, supporting and deleting a company

- Ready-made setups are in `shared/templates.ts`; `tenancy/templates.ts` puts them in a new database and must
  stay safe to repeat.
- Support access (`tenancy/support.ts`): a manager there allows it for some hours; a super admin then gets a
  one-time pass and a session with `sessions.support` set. `auth/middleware.ts` refuses every change and
  download on such a session. A GET that writes or exports must be covered there.
- Deleting (`tenancy/deletion.ts`): pause, type the name, then a week in which it can be kept. The hourly
  purge drops the database and the files. An active company never has a `delete_after`: whatever makes one
  active must refuse or clear it, and the purge takes a mark off a company that was paused after it was given. Backups keep their own retention (`deploy/backup.sh`).
- Plans and billing (`platform/billing.ts`): written down by hand, no payment gateway. The paid-until day is
  the furthest day any payment covers. `billingTick` runs hourly: reminders to the company's managers a week
  before and when it ends, and a pause `GRACE_DAYS` later for companies with auto-pause; a payment lifts only
  that automatic pause.
- Help requests and announcements live in the control database (`platform/help.ts`,
  `platform/announcements.ts`); the company side is `modules/help/routes.ts`.
- A company's data as a zip (`platform/companies.ts`): its managers any time; a super admin only while it is
  paused. A support visit never allows it: managers are told support can download nothing. Columns named like
  password, token, secret or hash are left out. It is written as it is downloaded (`lib/xlsx-stream.ts`, a
  cursor for each table, each file straight from disk), so never build it in memory: the service has 300 MB.
  That work runs after the request's code has returned, so it cannot use `db` or `currentTenant()`.
- Development only: `DEV_ADMIN_CODE` is a super admin code that always works. `env.ts` refuses it in production.

## Email

Read `docs/EMAIL.md`. In short: send through `notify()`, and list the notification's `kind` in `EMAIL_EVENTS`
(`packages/shared/src/email.ts`) to make it an email too. Never send one directly, and never put a borrower's
details in its values (`modules/email/queue.ts`).

## Meetings (Google Meet)

`modules/meetings`, mounted at `/api/meetings`. A meeting is made by one person with their own Google
account and has a list of colleagues (`meeting_people`, the maker included). Only the people in a
meeting can read it; only its maker can change or cancel it.

- **The link** comes from the Google Meet REST API (`createMeetSpace` in `calendar/google.ts`) and
  never changes. It needs one more Google permission than the calendar does,
  `meetings.space.created`, kept in `calendar_connections.scopes`.
- **Asking for it.** `GET /api/calendar/connect?meet=1&popup=1` opens Google's screen in a small
  window (`lib/google.ts` on the web), which ends on `/google-done` and tells the window that opened
  it over a `BroadcastChannel`. A working connection is never revoked or replaced on this path:
  revoking any token ends the person's whole grant. The profile's plain Connect still asks for the
  calendar only.
- **No permission yet:** `POST /api/meetings` answers 409 with `google: "connect" | "meet"`, and the
  dialog takes the person through Google's window and sends the same request again.
- **Telling people** is `notify()` with a `meeting_id`: `meeting_invite`, `meeting_started`,
  `meeting_soon` (the job `meeting-reminders`, every minute, once per person through
  `reminded_at`) and `meeting_changed`. All four are emails a manager can switch off. "Join" in an
  email is the Meet link; in the app it is `/api/meetings/:id/join`, which sends the browser on.
- **Google Calendar** is the existing sync with a fourth kind, `meeting`: each person in a meeting
  gets it in their own CRM calendar, and it leaves when the meeting is cancelled.
- **On Google's side**, once: enable the Google Meet REST API in the Cloud project and add the
  `meetings.space.created` scope to the consent screen. It is a sensitive scope, so Google asks for
  the app to be verified; until then people see an "unverified app" warning.
- **In tests** Google is `http.fetch` replaced by a fake (`meetings.test.ts`). No test calls Google.

## Dashboards and reports

- **Widgets** are listed in `packages/shared/src/dashboard.ts` with the module, permission and level each
  needs. To add one: an entry there, then a source in `modules/dashboard/numbers.ts` (a number) or a component
  in `PANELS` in `dashboard-page.tsx` (a panel). Tests fail if either half is missing.
- **Layouts** are in `dashboard_layouts`, one per role (managers) or person. Someone sees their own, else their
  strongest role's, else `defaultLayout(access)`. Always read one through `cleanLayout`: a layout never gives
  access, and the server filters the keys it is asked for again.
- **Reports** (`packages/shared/src/reports.ts`, `modules/reports/service.ts`) return columns and rows; the
  page, the Excel file and the CSV are drawn from the same result. Downloads need `reports.export`, are cut to
  what that permission reaches, and are logged.
- **Filters** (branch, region, person, team, lender, priority) are shared by both in `modules/reports/filters.ts`
  and only ever narrow.
- **Imports** check first and save on a second request, through the same code as the form (`createCase`), so a
  row can do nothing its sender could not do by hand.
- `transaction()` joins one that is already running; an inner failure you catch undoes only itself.
- `src/test/ratnam.test.ts` is the client's acceptance checklist, run in a company of its own.

## How the app looks

- `styles/globals.css` holds the standard colours. A person's own background, text, button colour and font
  come from fixed lists in `packages/shared/src/appearance.ts` and replace those variables, so use the
  variables (`bg-panel`, `text-soft`, `bg-primary`...) and never a colour of your own.
- To add a choice, add it to a list there, in light and dark. The test refuses one that is hard to read:
  every text colour, the palest included, must reach 4.5:1 on every surface.
- A theme (`THEMES`, same file) is a ready-made set of those choices. With `sidebar: true` (the standard
  look has it, with the moving gradient) a background from `lib/backgrounds.ts` goes behind the sidebar;
  without, the sidebar takes the page's own colours. Mark a background `deep` only if white text reads
  straight on it: then the whole sidebar is dark. `backgrounds.test.ts` checks every solid colour in
  light and in dark.
- It is saved in `users.appearance` (null: standard). `index.html` draws it before anything loads.
- The sidebar button switches light and dark only; the rest is on the Appearance page.
- No hairlines: the line colours are transparent. Set things apart by surface, fill or space.

## Ground rules

- **Git:** work on a branch and open a pull request into `main` (see `CONTRIBUTING.md`). Merging to
  `main` deploys to production automatically. Never commit `.env` files, `data/` folders or real customer data.
- **Stay in your lane.** Only create/edit files in the folders your brief assigns you. Shared files
  (`apps/api/src/app.ts`, `apps/api/src/db/schema.ts`, `apps/api/src/lib/*`, `apps/web/src/components/*`,
  `apps/web/src/lib/*`, `packages/shared/*`, package.json files) are owned by the integrator: if you need
  a change there, do NOT make it — describe the exact change in your final report and work around it
  locally (e.g. put a helper or a UI primitive in your own feature folder).
- **No new npm packages** and never run `bun add`/`bun install` (several builders share one lockfile).
  Installed and available: hono, drizzle-orm, postgres, zod 4, sharp, exceljs (api); react 19,
  @tanstack/react-query, @tanstack/react-router, @tanstack/react-virtual, motion, radix-ui, cmdk, sonner,
  lucide-react, react-hook-form, @hookform/resolvers, @dnd-kit/core, @dnd-kit/sortable, @dnd-kit/utilities,
  clsx, tailwind-merge, class-variance-authority (web).
- **Do not start or stop dev servers.** They are already running: API on http://localhost:3100 (bun
  --watch, restarts on save) and web on http://localhost:5173 (Vite, regenerates the route tree on save).
  Do not use the browser pane; the integrator verifies screens in the browser.
- Bun is at `C:\Users\Jasondeepmusic\.bun\bin\bun.exe`; in bash first run
  `export PATH="$USERPROFILE/.bun/bin:$PATH"`.

## Commands (run from `v2/`)

- API typecheck: `bun run --cwd apps/api typecheck`
- Web typecheck: `bun run --cwd apps/web typecheck` (regenerates the route tree first). Other builders
  are working at the same time, so you will see errors in files that are not yours: filter with
  `| grep "src/<your paths>"` and only fix your own. Errors about `to: "/some/route"` not existing are
  expected until the builder who owns that route has created it.
- API tests: `TEST_DB_NAME=crm_test_<yourmodule> bun run --cwd apps/api test src/modules/<yourmodule>`
  (each builder uses its own test database; it is created and migrated automatically).
- Lint/format your files: `bunx biome check --write apps/api/src/modules/<x> apps/web/src/features/<x> apps/web/src/routes/_app/<x>`
- Try the running API with a dev session: `curl -c /tmp/c -s "localhost:3100/api/auth/dev-login?user=13"`
  then `curl -b /tmp/c localhost:3100/api/...`. Users in the dev DB: 13 and 14 are managers,
  12 and 15 are telecallers, 1 is manager "allen". There is no field_sales user in the dev data; create
  one in your test DB via `makeUser("field_sales")`. Do not delete imported dev data.

## API conventions (apps/api/src)

Reference implementation: `modules/leads/{policy,service,routes}.ts`, `modules/companies/routes.ts`,
`modules/users/routes.ts`. Each module folder holds `routes.ts` (exports the router `app.ts` already
mounts), and as needed `policy.ts` (pure visibility/permission rules returning Drizzle `SQL`),
`service.ts` (business logic), `*.test.ts`.

- Router: `import { router } from "../../lib/context"` → `router().get(...).post(...)` — chain every
  route on ONE expression and export it, so the web client gets types. The mount path is already set in
  `app.ts` (e.g. `/api/field`, `/api/invoices`, `/api/settings`, `/api/projects`, `/api/tasks`,
  `/api/reminders`, `/api/chat`). Every route behind those mounts already requires a signed-in user:
  `c.get("user")` → `{ id, name, role, email }`.
- Roles: `managerOnly`, `fieldOrManager`, `requireRole(...)` from `../../auth/middleware`.
- Validation: `v("json" | "query" | "param", zodSchema)` from `../../lib/validate`, read with
  `c.req.valid("json")`. Helpers there: `str(max)` (trimmed string, missing → ""), `required(label)`,
  `optionOrBlank(list,label)`, `optId` (→ number | null), `optDate` (→ "YYYY-MM-DD" | null),
  `optNumber`, `idParam`, `isEmail`. Zod 4: use `.nullish()`/`.optional()` for optional keys.
- Errors: throw `badRequest(msg, fields?)`, `forbidden(msg)`, `notFound(msg)`, `conflict(msg, extra?)`,
  `new AppError(status, msg)`, or `found(row, msg)` from `../../lib/errors`. The app turns them into
  `{ error: { code, message, fields? } }`. Use the Flask flash messages as the error text.
- Transactions: `transaction(async (tx) => …)` from `../../lib/tx` (NOT `db.transaction`).
  `afterCommit(() => …)` runs after commit (realtime pushes, deleting files).
- Audit (exact Flask strings, see SPEC): `logActivity(tx, user, action, entityType, entityId, label, details)`,
  `logLeadEvent(tx, user, leadId, event, detail)`, `logProjectEvent(tx, user, projectId, event, detail)`,
  `logTaskEvent(tx, user, taskId, body, kind?, createdAt?)` from `../../lib/audit`. Always inside the
  same transaction as the change.
- Visibility: `visibleLeads(user)` (`modules/leads/policy`), `visibleProjects(user)`,
  `visibleProjectIds(user)`, `canManageProject(user, project)` (`modules/projects/policy`). Use these;
  never re-implement them.
- Notifications/realtime: `notify(tx, {...})`, `notifyTaskAssigned`, `notifyTaskComment`, `markRead`,
  `checkDueTasks`, `liveCounts` in `modules/notifications/service.ts`; `publish(userId, msg)`,
  `publishMany`, `broadcast`, `pushCounts(...userIds)` in `lib/realtime.ts` (message types in
  `packages/shared/src/realtime.ts`). Call pushes inside `afterCommit`.
- Time: business dates are IST. Use `todayIst()`, `addDays`, `istToDate(date, time)`, `isIsoDate`,
  `shortDate`, `durationLabel`, `parseDuration` … from `@crm/shared/time`; in SQL use
  `istDate(column)` from `../../lib/sqlx` for "the IST date of a timestamptz". Never `new Date()` for
  business dates. `ilike(col, term)` (escaped contains), `sameText(col, value)`, `countInt()` also there.
- **Never interpolate a JS `Date` inside a raw `` sql`…` `` template** — the driver cannot serialise it
  and the query fails at runtime. Use `now()` in SQL, or pass `date.toISOString()` with a cast
  (`${iso}::timestamptz`). Typed Drizzle helpers (`gte(table.col, date)`, `.set({ col: date })`) are fine.
- Schema: `apps/api/src/db/schema.ts` (Drizzle; snake_case columns, camelCase fields). Timestamps are
  `Date`, dates are `"YYYY-MM-DD"` strings, times `"HH:MM"` text, money `numeric` as number,
  `leads.services_required` text[], `personal_reminders.repeat_days` integer[]. Do not change the schema;
  if you truly need a column or index, report it.
- Files: `storage` from `lib/storage.ts` (`put/file/exists/delete/move/pruneEmpty`, keys like
  `field_visit_photos/<name>` or `task_files/<Project>/<Task>/<file>`). Imported files already live in
  `DATA_DIR`. Serve downloads with `new Response(storage.file(key), { headers })` after the permission check.
- PDFs: `renderPdf("invoice" | "project-report", payload)` and `attachment(filename)` from `lib/pdf.ts`
  (payload contracts: SPEC section 11).
- Scheduled work: `registerJob({ name, everyMinutes, run })` from `../../jobs` (one in-process minute tick).
- Uploads: `import { bodyLimit } from "hono/body-limit"` on the route, then `await c.req.formData()`.
- Responses: `return c.json({...})`. Dates serialise to ISO strings. Lists: `{ items, total, page, pageSize }`.
- Tests: `import { client, makeUser, resetDb } from "../../test/helpers"`; `beforeEach(resetDb)`;
  `const m = await makeUser("manager")`; `await client(m).json("POST", "/api/…", body)` (throws unless
  2xx) or `const res = await client(m).post(...)` then `expect(res.status).toBe(403)`.

## Web conventions (apps/web/src)

Reference implementation: `routes/_app/users.tsx`, `features/dashboard/*`, `components/layout/*`.

- Routes are files under `routes/_app/…` (TanStack Router file-based; `_app` is the signed-in layout with
  the shell). Examples: `routes/_app/field-visits/index.tsx` → `/field-visits`,
  `routes/_app/field-visits/$id.tsx` → `/field-visits/$id`, `routes/_app/field-visits/new.tsx`.
  `export const Route = createFileRoute("/_app/field-visits/")({ loader, component, validateSearch })`.
  Put screens and components in `features/<module>/`; keep route files thin.
- Data: `call(api.<path>.$get({ query, param }))` from `@/lib/api` returns typed JSON and throws
  `ApiError`. Define fetchers as named functions and derive types from them
  (`type X = Awaited<ReturnType<typeof fetchX>>`) — `ReturnType<typeof q.queryFn>` does not work.
  `queryOptions({ queryKey, queryFn })`; preload in the route `loader` with
  `context.queryClient.ensureQueryData(...)`; read with `useSuspenseQuery`. Multipart uploads:
  `upload(path, formData)` from `@/lib/api`. Search params: `validateSearch: z.object({...})` and keep
  filters, tabs and pagination in the URL.
- Mutations: `useOptimistic({ mutationFn, apply, invalidate, success, onSuccess })` from `@/lib/query` —
  update the cache in `apply` so the UI changes on click; it rolls back and toasts on error. Toasts:
  `toast` from `sonner`. Confirmations: `await confirmAction({ title, description, confirmLabel, danger })`
  from `@/components/ui/confirm` — never `window.confirm`.
- Current user: `useMe()` from `@/lib/auth` (`role`: "manager" | "telecaller" | "field_sales"). Hide
  controls the server would refuse, but the server is the guard.
- UI kit (`@/components/ui/*`): `Button` (variants primary/secondary/ghost/danger/accent/link, sizes
  sm/md/lg/icon/icon-sm, `loading`, `asChild`), `Input`, `Textarea`, `Select` (native, `options`,
  `placeholder`), `Field` (label/hint/error render-prop: `{(p) => <Input {...p} />}`), `Checkbox`,
  `FormGrid cols`, `Dialog`/`DialogContent title description size`/`DialogFooter` (bottom sheet on
  phones), `Menu`/`MenuTrigger`/`MenuContent`/`MenuItem danger`/`MenuSeparator`/`MenuLabel`,
  `Popover*`, `Tip`, `Panel`, `PanelHeader`, `Badge tone`, `StageBadge`, `Avatar name id size`, `Tag`,
  `Skeleton`, `EmptyState icon title action`, `Facts items`, `Segmented`. Layout: `PageHeader` from
  `@/components/layout/app-shell`. Icons: `lucide-react`.
- Motion (`@/components/motion`): `FadeIn`, `Stagger`/`StaggerItem`, `AnimatedList` + `ListItem`
  (animated add/remove/reorder), `CountUp`, `Reveal`, `spring`, `quick`, `motion`, `AnimatePresence`,
  `useReducedMotion`. Rules: animate only transform and opacity (or Motion `layout`); 120–280 ms; springs
  for drags; respect reduced motion; every mutation is optimistic so the animation plays on click.
  Links use `viewTransition` for page changes (the router enables it by default).
- Styling: Tailwind 4 with theme tokens — colours `bg-canvas bg-panel bg-panel-tint bg-raised
  text-ink text-soft text-faint border-line border-line-strong text-accent bg-accent-soft bg-primary
  text-primary-ink text-danger bg-danger-soft text-success bg-success-soft text-warning bg-warning-soft
  text-link`, radii `rounded-panel rounded-control`, `shadow-pop shadow-card`, `tabular` for numbers.
  Light and dark both work through these tokens — never hard-code colours.
- Responsive (required for every screen): phone < 640, tablet 640–1023, laptop 1024–1535, 2K ≥ 1536.
  **Every grid track uses `minmax(0,1fr)`, never a bare `1fr`** (e.g. `grid-cols-[minmax(0,1fr)]
  sm:grid-cols-[repeat(2,minmax(0,1fr))]`). Tables become stacked cards below 640px. Detail pages go two
  columns → one. Touch targets ≥ 40px. Add `min-w-0` on flex/grid children that hold text.
- Accessibility: real buttons/links, labels on every control (`Field`), `aria-label` on icon buttons,
  visible focus (global), keyboard reachable menus/dialogs (Radix handles it).

## Finishing

Before you report: your API typecheck is clean, your web files have no type errors, your tests pass,
and you have exercised your endpoints against the running API. Your final report must list: files
created, endpoints, routes/screens, tests and their result, anything not done or not verified, and any
change you need in a shared file (exact diff).
