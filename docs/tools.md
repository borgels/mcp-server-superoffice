# Tools

Reads (30):

| Tool | Purpose |
|---|---|
| `superoffice_whoami` | The signed-in user: associate id, name, role and tenant (fixed form). |
| `superoffice_my_day` | One user's day: follow-ups today and overdue ones not done, open sales past their closing date, and active requests (fixed form). A date SuperOffice gives in a form the server cannot read fails the tool instead of counting as overdue. |
| `superoffice_sales_forecast` | Won, lost, open (with weighted amount) and stalled sales by month and salesperson, for up to 24 months (fixed form). Amounts in the tenant's base currency (`amountsIn`), and per currency as entered (`byCurrency`). |
| `superoffice_stale_sales` | Open sales with no next activity planned, largest first (fixed form). |
| `superoffice_customer_history` | A company's follow-ups, sales and requests as one timeline, newest first (fixed form). |
| `superoffice_ticket_queue` | The request queue by owner, priority, status and age, optionally with a text in the title or messages; oldest first with age in days (fixed form). |
| `superoffice_find_companies` | Find companies by name, organisation number, category or owner. |
| `superoffice_get_company` | One company in a fixed form: name, numbers, category, owner, phones, emails, address. |
| `superoffice_company_overview` | A company with its persons, sales, follow-ups, requests and recent activities in one call. |
| `superoffice_find_persons` | Find persons by name, email or company. |
| `superoffice_get_person` | One person in a fixed form, with the company and whether the person has left. |
| `superoffice_find_sales` | Find sales by status, owner, company, stage or closing period. |
| `superoffice_get_sale` | One sale, optionally with its history of stages and amounts. |
| `superoffice_pipeline_summary` | The open pipeline summed by stage, owner and currency, total and weighted (fixed form). Amounts in the tenant's base currency (`amountsIn`), and per currency as entered (`byCurrency`). |
| `superoffice_find_followups` | Find meetings and tasks by owner, company, person, sale, project, period and whether they are done. |
| `superoffice_get_followup` | One meeting or task. |
| `superoffice_find_tickets` | Find requests (Service tickets) by title, status, company or person. |
| `superoffice_get_ticket` | One request with its newest messages in a fixed form: 50 by default (`messageLimit`, at most 200) and at most 100,000 characters of text; `messagesLeftOut` says how many older ones are not in the answer. Each message is plain text (markup, hidden parts, scripts and invisible characters removed); every message that is not an internal note is marked `outsideSender`, since the customer or anyone who e-mailed the request may have written it. |
| `superoffice_find_projects` | Find projects by name. |
| `superoffice_get_project` | One project. |
| `superoffice_project_members` | Who is on a project, with their role. |
| `superoffice_find_documents`, `superoffice_get_document` | Documents on a sale, company, person or project, or by name; one document's card (not its content). |
| `superoffice_find_selections`, `superoffice_selection_members` | Selections (saved lists of companies or persons) and who is in one. |
| `superoffice_list_users` | The users (associates) of the tenant, to find an owner's associate id. |
| `superoffice_list_values` | The values of a named list (stages, categories, reasons, currencies, project member roles `PMembType`, ...). |
| `superoffice_describe_fields` | The tenant's own fields (user-defined and extra fields) on companies, persons, sales, projects, follow-ups or requests: key, label, type, list, mandatory (fixed form). |
| `superoffice_describe_table`, `superoffice_get_table_row` | The columns of one of the tenant's own tables (custom object, `y_...`), and one row by id. `get_table_row` is broad: it reads any own table. |

Changes (24, off unless writes are enabled):

| Tool | Purpose |
|---|---|
| `superoffice_create_company`, `superoffice_update_company` | Create or change a company. |
| `superoffice_create_companies` *(batch)* | Create up to 200 companies, one request per row. |
| `superoffice_create_person`, `superoffice_update_person` | Create or change a person. |
| `superoffice_move_person` | Move a person to another company. Activities dated on or after `moveActivitiesFrom` (default today) move with the person; older ones stay with the old company. |
| `superoffice_create_followup`, `superoffice_update_followup` | Create or change a meeting or task, linked to a company, person, sale or project. One that is done is never marked not done again, and one that repeats is not moved or given another owner (checked right before the change). |
| `superoffice_create_followups` *(batch)* | Create up to 200 meetings or tasks. |
| `superoffice_add_followup_participants` | Add colleagues or contact persons to a meeting that SuperOffice says is not done, does not repeat and is not someone else's invitation, without e-mail (`create_followup` also takes `participants`, also without e-mail). |
| `superoffice_invite_followup_participants` | Add them and have SuperOffice e-mail each an invitation; a contact person is outside the company. Marked `sendsToOutside` in the gateway catalog. |
| `superoffice_delete_followup` | Delete a planned meeting or task that SuperOffice says is not done (a missing or unknown status counts as done), does not repeat and has no other participants or bookings (checked right before the delete). |
| `superoffice_create_sale`, `superoffice_update_sale` | Create or change a sale: amount, closing date, stage, probability, owner. |
| `superoffice_update_sales` *(batch)* | Change up to 200 sales, one PATCH per row. |
| `superoffice_set_sale_status` | Mark a sale sold, lost, stalled or open again, with the reason. |
| `superoffice_create_project`, `superoffice_update_project` | Create or change a project. |
| `superoffice_add_project_member` | Put a person on a project, with a role and a comment. |
| `superoffice_add_to_selection` | Add up to 200 companies or persons to a static selection. |
| `superoffice_create_ticket`, `superoffice_update_ticket` | Create a request with its first text; close, reopen or postpone it until a time, change its category, priority or owner. A new request and its first text are saved with `notify=false`. |
| `superoffice_add_ticket_note` | Add an internal note to a request. Only colleagues see it; nothing is sent (`notify=false`). |
| `superoffice_send_ticket_reply` | Send a reply by e-mail to the customer of the request (outside the company): the e-mail address of the request's contact person as stored in SuperOffice when the reply is sent (else the address it came from), never taken from the input; a change to that person or address made elsewhere changes who gets it. The reply is saved with `notify=false` and sent with its own Send call. A send without a clear answer is reported as possibly sent. Marked `sendsToOutside` in the gateway catalog. |

Every create and change tool of companies, persons, sales, projects, follow-ups and requests takes `customFields`: the tenant's own fields by the key `describe_fields` gives (`"SuperOffice:12"`, `"x_region"`); a change sends one `replace /CustomFields/<key>` per field named, so the other own fields keep their values. `get_company` and `get_person` return them in `customFields`. Companies take `postalAddress` and `streetAddress`, persons `postalAddress`; on a change only the address parts given change.

Every answer leaves out SuperOffice's entity metadata (`_Links`, `TableRight`, `FieldProperties`).

Risk levels in the gateway catalog: tools that only add (a new record, an internal note, participants or project and selection members added without e-mail) are `write`; tools that change or delete what is there, close or lose something (`set_sale_status`, `update_ticket`), send to someone outside the company, move a person or change many records in one call (`update_sales`) are `destructive`.

The client sends only the writes on a fixed list (`ALLOWED_WRITES` in `src/superoffice/client.ts`): nothing reaches users, roles, lists, field layouts, settings or merges, and no company, person, sale, project or request is deleted.
