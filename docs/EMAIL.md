# Email notifications

Administration → **Email notifications**. Managers only (`managerOnly`); everyone picks which emails they
want for themselves on their profile.

## What it does

| Tab | What a manager does there |
|---|---|
| Emails | Switches each email on or off and edits its subject, words, highlighted line, button and placeholders, beside a live preview |
| Design | Picks the **default design** (the CRM's own logo, colours, font, sign-off and footer, all editable) or pastes **their own HTML** |
| Sending | Enters the SMTP server, sign-in and sender. Saving tries the connection; a test email can be sent |
| Sent | Sees what was sent, what is waiting and what failed and why, and can try again |

Nothing is sent until the connection has worked once and a manager switches emails on.

## How an email is made

1. `notify()` writes the notification and, in the same transaction, a row in `email_outbox` with the values
   for its placeholders. So there is an email only if the change was saved, and never a wait for a mail server.
2. `deliver()` claims rows, draws them with `renderEmail()` and sends them with Nodemailer: a moment after the
   change, and from a job each minute. Failures are tried again after 1, 5, 30 and 120 minutes.
3. Once a day, at the time set under Sending, `task_daily` sends each person one list of what is due and late.

`packages/shared/src/email.ts` holds the events, their standard words, the placeholders and the drawing. The
preview in the browser and the email itself come from the same function, so they cannot differ.

## Rules

- **To add an email:** send the notification through `notify()` with a new `kind`, then add that kind to
  `EMAIL_EVENTS`. Nothing else.
- **Borrowers' details never go into an email.** A case, and a task on a case, is named by its number only.
- What people type is escaped (`renderEmail`). A line whose placeholders are all empty is left out.
- The SMTP password is sealed (`lib/seal.ts`), never sent back to the browser or written in the activity log,
  and has to be typed again when the server or the user name changes, so it cannot be sent to another server.
- In production the mail server must be on the public internet (`modules/email/host.ts`): a company must not
  reach this server's own network through it. The address that was checked is the one connected to.
- The logo is linked to, at an address that stays the same when the logo changes (`modules/email/logo.ts`).
  Packed inside the email, Gmail would list it as an attachment. It is a PNG: Gmail and Outlook show no SVG
  (one that is uploaded becomes a PNG in the browser). On a developer's computer, which mail services can't
  reach, it does travel inside.
- Pasted HTML is shown in a sandboxed frame and refused if it has scripts, forms or frames.
