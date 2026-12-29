# AGENTS.md — read this before changing the code

Service-request ("HelpDesk") app: Express + PostgreSQL API, React (Vite + Tailwind) front end, deployed on Railway.

## Map
| Path | What lives there |
|---|---|
| `shared/` | **Source of truth used by both server and browser.** State machines (`ticketStatus`, `taskState`, `account`, `session`), the role policy (`roles`) and the Projects rules (`projects`: access, dependency cycles, recurrence, custom-field checks). Plain JS only — no Node or DOM APIs. |
| `server/` | `index.js` (app + `/api/machines`), `db.js` (schema, idempotent migrations, first-run seed), `auth.js`, `email.js`, `sla.js` (priority → due date), `projectAccess.js`, `routes/{auth,tickets,users,departments,projects,tasks}.js` |
| `src/` | `App.jsx`, `AuthContext.jsx`, `api.js` (all HTTP; handles a rejected session in one place), `lib/{meta,session,errors}.js`, `pages/`, `components/` |
| `tests/` | Unit tests (`node:test`, **no database needed**) |
| `docs/STATE_MACHINES.md` | Every lifecycle in the app, with diagrams generated from `shared/` |

## Commands
```
npm run dev              # API on :3001 + Vite on :3000 (needs DATABASE_URL, see .env.example)
npm run build            # production front-end build into dist/
npm start                # what Railway runs
npm test                 # unit tests
npm run test:api         # end-to-end Projects API check; needs DATABASE_URL pointing at an EMPTY scratch database
npm run check            # tests + "is docs/STATE_MACHINES.md up to date?"  ← run before you finish
npm run machines:docs    # regenerate the diagrams after editing shared/
```

## Rules that keep this codebase coherent
1. **Never decide anything from a status, role or account-state string literal.** Ask the machine:
   `ticketStatus.transition/can/targets`, `isDone`, `canManageRole`, `assignableRoles`, `accountState`. The server and the UI
   use the same functions, so they cannot disagree.
2. **Changing a lifecycle?** Edit the machine in `shared/`, implement any new *effect* (effects are names; `routes/tickets.js`
   performs them), add a test case, then `npm run machines:docs && npm run check`.
3. **Validate before you write.** A request must be fully validated before the first database write. A ticket update and its
   audit-log rows go through `applyTicketChange` (one transaction).
4. **API errors** are `{ error: "human text", code?: "machine_code", allowed?: [...] }`. In the UI show them with
   `notifyError(e)` (`src/lib/errors.js`) — it stays quiet when the session just ended.
5. **Permissions are enforced on the server.** The UI only mirrors them to hide buttons. Routes use `requireAuth`,
   `requireStaff`, `requireManageAccounts`, `requirePerm('departments'|'ratings')`; ticket scope via `inTicketScope`/`ticketVisible`; row-level rules (own tickets only, internal notes staff-only) live in the route.
6. **Schema changes** go in `server/db.js` as idempotent statements (`CREATE TABLE IF NOT EXISTS`,
   `ALTER TABLE … ADD COLUMN IF NOT EXISTS`) — they run on every start against the live database. There is no migration tool.
7. **Dates:** due dates are `YYYY-MM-DD` strings computed in the business time zone (`APP_TIMEZONE`, default `Asia/Manila`).

## Projects (staff only)
- **Tasks are not tickets.** A project *task* (`tasks`) has no ticket number or SLA and completes with `taskState` (complete / incomplete;
  workflow is the *section* it sits in). A form *ticket* can also be placed in projects. Both appear as a `project_items` row
  (exactly one of `task_id` / `ticket_id`), so one task or ticket can live in several projects.
- Access: only Owner/Admin/Manager. A project is `members`-private or `staff`-visible; only the Owner always sees all (an Admin sees projects
  they are in, plus staff-visible ones). Project owners, Admins who belong to the project, and the Owner manage settings, members, sections and custom fields. A project you may not see answers **404**, not 403.
- Dependencies (`task_deps`): a task cannot be completed while a task it waits on is incomplete (409 `code: "blocked"`); loops are refused.
- Recurring tasks: completing one creates the next copy (same sections, subtasks reset). Reopening and completing again creates another.
- Removing a task from its last project deletes it; deleting a project deletes only tasks that live nowhere else — never tickets.

## Roles (Owner > Admin > Manager > Requestor)
* **Staff** = Owner, Admin, Manager: see every ticket, edit any field, complete/close, subtasks, internal notes.
* **Accounts** (add / change role / reset password / remove): the **Owner** and **Admins in IT Support** (`dept-it`) only. IT/Owner also grant each Admin the switches `tickets` (see tickets of other departments), `departments` (departments & routing) and `ratings` (customer ratings), all off by default; IT and Owner hold them always. **Ticket scope:** an Admin outside IT sees only tickets in their own department plus tickets assigned to them, unless `tickets` is on; Managers, IT and Owner see all. Rules: `shared/roles.js` (`canManageAccounts`, `hasPerm`, `canSetPerms`).
* **Owner** alone manages Admin and Owner accounts. Nobody changes or deletes themselves; the last Owner cannot be removed.
* **Requestor**: only their own tickets; may reopen their own *resolved* ticket; may rate it once.
* There is no Agent role any more (old ones were converted to Manager on startup).

## Configuration (Railway variables)
`DATABASE_URL` (reference the Postgres service), `JWT_SECRET` (required in production), `NODE_ENV=production`,
`RESEND_API_KEY` + `MAIL_FROM` (Railway blocks SMTP on lower plans, so email goes through Resend's HTTPS API),
`APP_TIMEZONE` (optional), `CORS_ORIGIN` (optional), `PGSSL=false` only if the database connection reports an SSL error.

## Known gaps
* No automated API or browser tests are committed yet — only the unit tests above. Verify behaviour changes against a real
  Postgres before shipping.
* `tickets.status` has no database CHECK constraint (validation is in the API). Add one only after confirming no row holds
  an invalid value.
* Candidate for the next explicit machine: the App-shell navigation flags (see `docs/STATE_MACHINES.md`, #14).

## Service request form
The Create Ticket form replaces the Asana form (no due-date field: the due date is always set automatically from the urgency). Fields, option lists and the Concern → department map live in `shared/ticketForm.js` (edit that file to change them). Required: title, urgency, first/last name, email, client, site, concern, details. The server (`POST /api/tickets`) validates the same rules, and a Concern sets the ticket's department and category, so routing and Admin ticket scope follow it. `initDb` adds the Payroll and Recruitment departments and the Concern categories on existing databases.

## Delete and Archive
Deleting a ticket or task is a soft delete: `deleted_at`/`deleted_by` are set and every read filters `deleted_at IS NULL`. `GET /api/archive` (staff) lists what the caller may restore; `POST /api/tickets/:id/restore` and `POST /api/tasks/:id/restore` bring items back. Tickets: only the Owner, or an Admin who can see the ticket (`canDeleteTicket`), may delete/restore; Managers and Requestors cannot. Tasks: anyone who can work in one of the task's projects. There is no permanent delete. Any new query over tickets/tasks must exclude deleted rows.

## Files on comments
A comment can carry files: `POST /api/tickets/:id/messages` with `hasFiles: true` (the body may then be empty), then each file is uploaded with `X-Message-Id` (only the comment author may). Files on an internal note are staff-only: hidden from the ticket detail, download and activity log for Requestors.

## Mentions and comment emails
Staff can @mention other staff in ticket comments and internal notes (`mentions` on the message, `GET /api/tickets/:id/mentionable`; every other Owner/Admin/Manager can be mentioned). Emails on a comment: the Requestor (public staff comments only), everyone mentioned, the assignee, and staff who commented earlier; a Requestor comment on an unassigned ticket goes to that department's Admins. Never the author. Internal notes never reach the Requestor. Task comments work the same way (`GET /api/tasks/:id/mentionable`); emails go to the mentioned, the assignee and earlier commenters.

**Mention → collaborator.** Mentioning someone who cannot open the item adds them to `tickets.collaborators` / `tasks.collaborators` (TEXT[]). A collaborator opens that one ticket/task (and finds it in the list / My tasks), can comment, but sees nothing else of the department or project, cannot delete it, and cannot open the private project. `inTicketScope` honors `collaborators`; `canDeleteTicket` ignores it. The Owner (or an in-scope Admin / project member) removes collaborators with `DELETE /api/tickets|tasks/:id/collaborators/:uid`; anyone can remove themselves.


## Collaborators by hand, and editing comments
`POST /api/tickets|tasks/:id/collaborators {user_id}` adds a collaborator (same effect as an @mention); the panels show a "Collaborators" row with an "Add collaborator…" picker right below Assignee. Authors can correct or remove their own comments: `PATCH|DELETE /api/tickets|tasks/:id/messages/:mid` (author only, even the Owner cannot edit others'). Editing sets `edited_at` (shown as "edited"), keeps mentions whose name is still in the text and sends no new emails; deleting a ticket comment also deletes its files. There is no history of the old text.

## View as (Owner)
The Owner picks a person under "View as" (sidebar) and sees the app through their eyes, read-only. The client sends `X-View-As: <userId>`; `requireAuth` swaps `req.user` for that person for GET/HEAD requests only and answers 403 to anything else. Only the real Owner may use it (others get 403). `/auth/me` returns `view_as` (when active) and `can_view_as`. The choice lives in sessionStorage and starts/ends with a page reload; a yellow banner offers "Back to my account".

## Owner filter: tickets created by week
Owner-only "Created" filter in the Tickets filter bar: any time / this week / last week / pick a week (any date inside it). Weeks are Monday to Sunday in the viewer's own time zone (`src/lib/week.js`, tested in `tests/week.test.js`); filtering is on `created_at` in the browser.

## Email notifications (who is told what)
`server/notify.js` decides the audience: tickets → the Requestor, the assignee and every collaborator; tasks → the assignee and every collaborator. The person who made the change is never emailed. Emails: new ticket (Requestor confirmation, and the assignee when auto-routed); assigned by hand (new assignee, plus "updated" to the others); any field change on a ticket (status, priority, department, category, due date, subject, assignee) to all three; resolved (Requestor); reopened (assignee, collaborators); new comment (Requestor for public comments only, assignee, collaborators, earlier commenters, @mentioned); edited comment (same audience; Requestor only for public comments); collaborator added by hand (that person). Tasks: assigned, any change/completion, comments, edited comments, collaborator added. `GET /api/emails` (Owner/IT) shows the last 200.

**Emails tab.** People & Departments → "emails" (Owner / IT): shows the mail service in use (Resend / SMTP / test inbox), the From address, a "Send test email to me" button and the recent send log with each failure reason. `GET /api/emails/status`, `POST /api/emails/test`. Subtasks assigned to someone also email them.

## Ticket panel: link, full view, default tab
The ticket panel opens on **Comments** (not All activity). "Full view" shows it centered at 50% of the screen width over a dimmed page. "Get ticket link" copies `<site>/?ticket=<id>`; opening that link (signing in first if needed) selects the ticket on the Tickets page (`App.jsx`, `hd_open_ticket` in sessionStorage). People still need access to the ticket to see it.

**Email links.** Ticket emails have an "Open ticket #N" button to `APP_URL/?ticket=N` (APP_URL env, default the Railway address; `GET /api/tickets/by-num/:num` resolves the number for people who may see the ticket). Task emails have no link yet.

New tickets no longer get a default subtask; existing ones keep theirs (staff delete them with the subtask x). The panel header uses icon buttons (link, full view, delete) with tooltips.

## Icons
All icons are Bootstrap Icons (the `bootstrap-icons` npm package, font bundled via `src/main.jsx`). Use `<Bi name="trash" size={16} />` from `components/Icons.jsx`; the old `Icon*` exports are thin wrappers. Emails keep plain text/emoji because email apps cannot load icon fonts.

New Ticket form: files accumulate across several picks (or pasted screenshots), shown as a removable list; comment uploads continue past a failing file and report which ones failed.
