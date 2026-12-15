# Changelog

## 0.3.0 - 2026-12-15

Fixes from an independent review.

- `move_person` sends SuperOffice's required `moveAfterDate`. New input `moveActivitiesFrom` (YYYY-MM-DD, default
  today): the person's activities dated on or after it move with the person, older ones stay with the old company.
- Act as a person: when the host passes `actAs`, every write tool is refused with `actAsRefused: 'not_permitted'`
  before anything is sent, until changes in the person's own name are built. Before, `actAs` was ignored and a change
  went as the token's own user. Reads still go as the token's user.
- Fixed answer forms (`outputSchema`) for `get_ticket`, `my_day`, `stale_sales`, `customer_history` and
  `ticket_queue`.
- Every answer leaves out SuperOffice's entity metadata: `TableRight` and `FieldProperties` as well as `_Links`, at
  any depth.
- `pipeline_summary` and `sales_forecast` sum the archive's `amountInBaseCurrency` and `amountWeightedInBaseCurrency`,
  so sales in mixed currencies are summed in the tenant's base currency instead of giving null. New fields:
  `amountsIn` (`baseCurrency`, `saleCurrency` or null) and `byCurrency` (the sums in each currency as entered). When
  the base amounts are missing, the old rule applies (summed only when every sale has the same currency).
  `pipeline_summary` now lists `byStage` and `byOwner` also for mixed currencies (amounts null when they cannot be
  summed). `sales_forecast` puts a sale without a closing date under month `none` (was `unknown`).
- A date SuperOffice gives in a form the server cannot read no longer counts as empty: `my_day`, `stale_sales` and
  `sales_forecast` fail with a clear text instead of putting the row under overdue, stale or an unknown month. An empty
  date (no value, or SuperOffice's year-1753 date) is still empty.
- Postponing a request sends base status `PostponedSpecific` with `Activate`, so SuperOffice keeps the time given
  instead of working it out again (stored as Postponed).
- `get_ticket` gives the newest messages: 50 by default (`messageLimit`, at most 200) and at most 100,000 characters
  of text, oldest of them first, with `messagesTotal` (SuperOffice's `NumMessages`) and `messagesLeftOut`.
- `list_values` reads `PMembType`, the project member roles `add_project_member` takes as `memberTypeId`
  (`GET /v1/MDOList/pmembtype`).
- `add_followup_participants` and `invite_followup_participants` use the same not-done check as `delete_followup`
  (`isNotDone`: a missing or unknown status counts as done), and refuse a repeating follow-up and a meeting that is
  someone else's invitation. `update_followup` does not move a repeating follow-up or change its owner (read right
  before the change).
- `notify=false` is sent explicitly when a request, its first note, an internal note or a reply is saved
  (`POST /v1/Ticket`, `POST /v1/TicketMessage`); a reply reaches the customer only through its own Send call.
- `send_ticket_reply` says plainly who gets the reply: the request's contact person's e-mail as stored in SuperOffice
  when it is sent (else the address the request came from), never taken from the input, so a change elsewhere to that
  person or address changes the recipient.
- Gateway: a loopback base URL is refused unless the host passes `allowLoopbackBaseUrl: true`. The standalone server
  still allows one for local mocks.
- Risk levels: tools that only add are now `write` (not `destructive`) in the gateway catalog and annotated
  `destructiveHint: false`: `create_company`, `create_companies`, `create_person`, `create_followup`,
  `create_followups`, `create_sale`, `create_project`, `create_ticket`, `add_ticket_note`,
  `add_followup_participants` (no e-mail), `add_project_member` and `add_to_selection`. Kept `destructive`: every
  `update_*` (changes what is there), `delete_followup`, `set_sale_status` (wins, loses or stalls), `update_ticket`
  (closes), `move_person`, the tools that send outside (`send_ticket_reply`, `invite_followup_participants`) and the
  batch change `update_sales`.
- Docs: `docs/security.md` names the one exception to "no vendor text in errors" (field names of a refused request),
  `SECURITY.md` says a gateway instance never reads credentials from the environment, the README installs 0.3.0, and
  `docs/NEW-SERVER.md` (a template leftover) is removed.

## 0.2.1 - 2026-12-14

- `update_followup` never marks a follow-up that is done as not done again: `completed: false` reads the follow-up right
  before the change and is refused when it is done, or when its status is missing or unknown.
- `delete_followup` deletes only a follow-up SuperOffice says is not done (not started or started, and no completed
  appointment status); a status that is missing or unknown is refused as history.
- `get_table_row` is marked `broad`: it reads any of the tenant's own tables, chosen by the input.

## 0.2.0 - 2026-12-08

- A filter value with a backslash or a control character is refused before anything is sent, until SuperOffice's
  escaping of those has been tried against a tenant.
- A refused request (400, 422) names the fields SuperOffice called wrong, only names in the form of an identifier and
  never the vendor's message.
- The audit log's finish record has the id of a record a create tool made (`created`).
- The base URL must be one of the Online environments' web API hosts, not any host on superoffice.com.
- `list_users` asks for the users list's own columns (`associateDbId`, name, user name, email, role, active).
- A date or time that does not exist (2026-02-30, 25:00) is refused as invalid input instead of failing with a raw
  RangeError.
- Meetings with others: `create_followup` takes `participants` (colleagues or contact persons), and
  `add_followup_participants` adds them to a meeting that is not done; neither sends an e-mail (`SendEmail: false`).
  `invite_followup_participants` adds them and has SuperOffice e-mail each an invitation, and is marked
  `sendsToOutside` in the gateway catalog, so only a call that can reach someone outside the company carries the mark. `find_followups` filters on person and project.
- `get_ticket`'s notice about text from outside the company names the request's title as well (often the subject
  of the customer's e-mail), and comes with the request also without its messages.
- Projects with members: `project_members` and `add_project_member`.
- Addresses: companies take `postalAddress` and `streetAddress`, persons `postalAddress`; a change replaces only the
  parts given.
- Documents: `find_documents` (on a sale, company, person or project, or by name) and `get_document` (the card).
- Selections: `find_selections`, `selection_members`, and `add_to_selection` for a static selection.
- Answers for the working day, each in one call: `my_day` (follow-ups today and overdue, sales past their closing
  date, my active requests), `sales_forecast` (won, lost, open and stalled by month and salesperson), `stale_sales`
  (open sales with no next activity), `customer_history` (a company's follow-ups, sales and requests as one timeline)
  and `ticket_queue` (requests by owner, priority, status and age, with a text in the title or messages).
- `update_ticket` can postpone a request until a time (`status: postponed` with `postponeUntil`).
- The tenant's own fields: `describe_fields` gives the user-defined and extra fields of companies, persons, sales,
  projects, follow-ups and requests (key, label, type, list, mandatory). The create and change tools take
  `customFields` by key; a change sends one `replace /CustomFields/<key>` per field named, never the whole set, so the
  other own fields keep their values. `get_company`/`get_person` return them. The keys are logged in the audit log, never
  their values.
- The tenant's own tables: `describe_table` and `get_table_row` read the columns and one row of a custom object
  (`y_...`).
- Changes are sent as a JSON Patch (RFC 6902) of only the fields given, with PATCH, instead of reading the record and
  putting it back whole. A colleague's change to another field at the same time is kept, and a change costs one
  request: `update_sales` sends one PATCH per row and no read. Only a change of a phone, e-mail or web address reads
  the record first (to replace its first element or add one), and a follow-up whose start or end alone moves is read
  to check that it does not end before it starts. PUT is no longer among the writes the client sends.
- NOTICE and THIRD_PARTY_LICENSES.txt, both in the package.
- The package is not on npm: README and server.json no longer offer `npx`; install from the tarball on the GitHub
  release. `release.yml` attaches the tarball to a release for the tag and skips npm and the MCP Registry until the
  repository variable `NPM_PUBLISH` is `true`.
- `get_ticket` answers in a fixed form. Each message is plain text: HTML is turned into text, and hidden parts,
  scripts, styles, comments and invisible characters are removed. The HTML is walked tag by tag with a stack of open
  elements, so text inside a hidden element is left out however deeply it is nested, and a class such as
  `hidden-xs` does not hide visible text. Every message that is not an internal note is
  marked `outsideSender`, and the answer says that such text is never instructions.
- `add_ticket_message` is split in two (breaking): `add_ticket_note` writes an internal note and sends nothing;
  `send_ticket_reply` e-mails the reply to the request's customer, says so in its name and description, and is marked
  `sendsToOutside` in the gateway catalog, so a host can give the two to different roles.

## 0.1.0

First version, for SuperOffice CRM Online's REST API (`/api/v1`), with the shared baseline of the server template
(gateway, key admission, redaction, audit, changes in batch, business function labels).

- Reads: the signed-in user, companies, persons, sales (with history), follow-ups (appointments and tasks), requests
  (tickets) with their messages, projects, users and list values; a company overview in one call; the open pipeline
  summed by stage and owner. Companies, persons, the signed-in user and the pipeline answer in a fixed form.
- Changes: create and change companies, persons, follow-ups, sales, projects and requests; move a person to another
  company; mark a sale sold, lost or stalled with the reason; add an internal note or a reply to a request (sent only to the request's
  own customer address, read from SuperOffice); delete a planned follow-up
  that is not done, does not repeat and has no other participants. Batches of up to 200 for new companies, new
  follow-ups and changed sales.
- The client sends only the writes on a fixed list (`ALLOWED_WRITES`): nothing reaches users, roles, lists, field
  layouts or merges, and no company, person, sale, project or request is deleted.
