# mcp-server-superoffice

A [Model Context Protocol](https://modelcontextprotocol.io) server for [SuperOffice CRM Online](https://www.superoffice.com). It lets an MCP client (Claude or any other MCP-capable assistant) work with a SuperOffice tenant through its REST API: find and read companies, persons, sales, follow-ups, projects and requests, and, when enabled, create and change them.

> This is an independent, unofficial project. It is not developed, endorsed or supported by SuperOffice.

- Read-only by default; writes are opt-in per instance.
- Calls go as the signed-in SuperOffice user whose access token the server holds, so SuperOffice's own rights for that user apply.
- Two transports: stdio for local clients, stateless streamable HTTP for containers and gateways.
- Embeddable: the `./gateway` export exposes the same tools, validation, policy and audit to a host application.

## Tools

Reads (30):

| Tool | Purpose |
|---|---|
| `superoffice_whoami` | The signed-in user: associate id, name, role and tenant (fixed form). |
| `superoffice_my_day` | One user's day: follow-ups today and overdue ones not done, open sales past their closing date, and active requests. |
| `superoffice_sales_forecast` | Won, lost, open (with weighted amount) and stalled sales by month and salesperson, for up to 24 months (fixed form). |
| `superoffice_stale_sales` | Open sales with no next activity planned, largest first. |
| `superoffice_customer_history` | A company's follow-ups, sales and requests as one timeline, newest first. |
| `superoffice_ticket_queue` | The request queue by owner, priority, status and age, optionally with a text in the title or messages; oldest first with age in days. |
| `superoffice_find_companies` | Find companies by name, organisation number, category or owner. |
| `superoffice_get_company` | One company in a fixed form: name, numbers, category, owner, phones, emails, address. |
| `superoffice_company_overview` | A company with its persons, sales, follow-ups, requests and recent activities in one call. |
| `superoffice_find_persons` | Find persons by name, email or company. |
| `superoffice_get_person` | One person in a fixed form, with the company and whether the person has left. |
| `superoffice_find_sales` | Find sales by status, owner, company, stage or closing period. |
| `superoffice_get_sale` | One sale, optionally with its history of stages and amounts. |
| `superoffice_pipeline_summary` | The open pipeline summed by stage and owner, total and weighted (fixed form). |
| `superoffice_find_followups` | Find meetings and tasks by owner, company, person, sale, project, period and whether they are done. |
| `superoffice_get_followup` | One meeting or task. |
| `superoffice_find_tickets` | Find requests (Service tickets) by title, status, company or person. |
| `superoffice_get_ticket` | One request with its messages in a fixed form. Each message is plain text (markup, hidden parts, scripts and invisible characters removed); every message that is not an internal note is marked `outsideSender`, since the customer or anyone who e-mailed the request may have written it. |
| `superoffice_find_projects` | Find projects by name. |
| `superoffice_get_project` | One project. |
| `superoffice_project_members` | Who is on a project, with their role. |
| `superoffice_find_documents`, `superoffice_get_document` | Documents on a sale, company, person or project, or by name; one document's card (not its content). |
| `superoffice_find_selections`, `superoffice_selection_members` | Selections (saved lists of companies or persons) and who is in one. |
| `superoffice_list_users` | The users (associates) of the tenant, to find an owner's associate id. |
| `superoffice_list_values` | The values of a named list (stages, categories, reasons, currencies, ...). |
| `superoffice_describe_fields` | The tenant's own fields (user-defined and extra fields) on companies, persons, sales, projects, follow-ups or requests: key, label, type, list, mandatory (fixed form). |
| `superoffice_describe_table`, `superoffice_get_table_row` | The columns of one of the tenant's own tables (custom object, `y_...`), and one row by id. |

Changes (24, off unless writes are enabled):

| Tool | Purpose |
|---|---|
| `superoffice_create_company`, `superoffice_update_company` | Create or change a company. |
| `superoffice_create_companies` *(batch)* | Create up to 200 companies, one request per row. |
| `superoffice_create_person`, `superoffice_update_person` | Create or change a person. |
| `superoffice_move_person` | Move a person to another company. |
| `superoffice_create_followup`, `superoffice_update_followup` | Create or change a meeting or task, linked to a company, person, sale or project. |
| `superoffice_create_followups` *(batch)* | Create up to 200 meetings or tasks. |
| `superoffice_add_followup_participants` | Add colleagues or contact persons to a meeting that is not done, without e-mail (`create_followup` also takes `participants`, also without e-mail). |
| `superoffice_invite_followup_participants` | Add them and have SuperOffice e-mail each an invitation; a contact person is outside the company. Marked `sendsToOutside` in the gateway catalog. |
| `superoffice_delete_followup` | Delete a planned meeting or task that is not done, does not repeat and has no other participants or bookings (checked right before the delete). |
| `superoffice_create_sale`, `superoffice_update_sale` | Create or change a sale: amount, closing date, stage, probability, owner. |
| `superoffice_update_sales` *(batch)* | Change up to 200 sales, one PATCH per row. |
| `superoffice_set_sale_status` | Mark a sale sold, lost, stalled or open again, with the reason. |
| `superoffice_create_project`, `superoffice_update_project` | Create or change a project. |
| `superoffice_add_project_member` | Put a person on a project, with a role and a comment. |
| `superoffice_add_to_selection` | Add up to 200 companies or persons to a static selection. |
| `superoffice_create_ticket`, `superoffice_update_ticket` | Create a request with its first text; close, reopen or postpone it until a time, change its category, priority or owner. |
| `superoffice_add_ticket_note` | Add an internal note to a request. Only colleagues see it; nothing is sent. |
| `superoffice_send_ticket_reply` | Send a reply by e-mail to the customer of the request (outside the company): the request's contact person, or the address it came from, read from SuperOffice and never taken from the input. A send without a clear answer is reported as possibly sent. Marked `sendsToOutside` in the gateway catalog. |

Every create and change tool of companies, persons, sales, projects, follow-ups and requests takes `customFields`: the tenant's own fields by the key `describe_fields` gives (`"SuperOffice:12"`, `"x_region"`); a change sends one `replace /CustomFields/<key>` per field named, so the other own fields keep their values. `get_company` and `get_person` return them in `customFields`. Companies take `postalAddress` and `streetAddress`, persons `postalAddress`; on a change only the address parts given change.

The client sends only the writes on a fixed list (`ALLOWED_WRITES` in `src/superoffice/client.ts`): nothing reaches users, roles, lists, field layouts, settings or merges, and no company, person, sale, project or request is deleted.

## Access token and tenant address

SuperOffice CRM Online uses OAuth 2.0 / OpenID Connect (authorization code flow) for an application registered at the [SuperOffice developer portal](https://docs.superoffice.com/en/developer-portal/). The server does not run the sign-in itself; it takes the result:

- `SUPEROFFICE_ACCESS_TOKEN`: the user's access token, sent as `Authorization: Bearer`. It lasts one hour. A host that embeds the server renews it with the refresh token and creates a new gateway with the new token; the standalone server must be restarted with a new token.
- `SUPEROFFICE_BASE_URL`: the tenant's web API address, as the `webapi_url` claim of the id token gives it, for example `https://online.superoffice.com/Cust12345/api` (`sod` for the development environment, `stage` for stage). It must be on one of the Online environments' web API hosts (`online`, `online2` ..., `app`; `sod`, `sod2` ..., `app-sod`; `stage`, `qaonline`, `app-stage`, all on `superoffice.com`) and end in `/{tenant}/api`.

The token is sent only to that address, and redirects are never followed.

Verified against the published REST and archive reference only; check in a development tenant before relying on it: the archive column names used by the list tools, the filter operators, and that the sale stage is the `Rating` list in the tenant.

## Quick start

Requires Node.js 22 or later, a SuperOffice access token and the tenant's web API address (see above). The package is not on npm; install it from the tarball attached to a [GitHub release](https://github.com/borgels/mcp-server-superoffice/releases) (replace `0.1.0` with the version you want):

```bash
npm install -g https://github.com/borgels/mcp-server-superoffice/releases/download/v0.1.0/mcp-server-superoffice-0.1.0.tgz
```

This puts the `mcp-server-superoffice` command (the stdio server) on your PATH. Or build from source:

```bash
git clone https://github.com/borgels/mcp-server-superoffice.git
cd mcp-server-superoffice
npm ci
npm run build
# the stdio server is then: node dist/transports/stdio.js
```

Claude Code:

```bash
claude mcp add superoffice   --env SUPEROFFICE_ACCESS_TOKEN=<token> --env SUPEROFFICE_BASE_URL=<webapi_url>   -- mcp-server-superoffice
```

Claude Desktop (`claude_desktop_config.json`), or any client that launches stdio servers:

```json
{
  "mcpServers": {
    "superoffice": {
      "command": "mcp-server-superoffice",
      "env": {
        "SUPEROFFICE_ACCESS_TOKEN": "<token>",
        "SUPEROFFICE_BASE_URL": "<webapi_url>"
      }
    }
  }
}
```

From a source checkout, use `"command": "node"` with `"args": ["/path/to/mcp-server-superoffice/dist/transports/stdio.js"]` instead.

### Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-superoffice`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name superoffice-mcp -p 127.0.0.1:3000:3000 \
  -e SUPEROFFICE_ACCESS_TOKEN=<token> \
  -e SUPEROFFICE_BASE_URL=<webapi_url> \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-superoffice:latest

claude mcp add --transport http superoffice http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `SUPEROFFICE_AUDIT_LOG` into it (e.g. `-v superoffice-audit:/audit -e SUPEROFFICE_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.

## Configuration

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `SUPEROFFICE_ACCESS_TOKEN` | – | **Required.** The user's OAuth access token. |
| `SUPEROFFICE_BASE_URL` | – | **Required.** The tenant's web API address (`webapi_url`). Must be `https` on `superoffice.com` (loopback `http` is allowed for local mocks). |
| `SUPEROFFICE_ALLOW_CUSTOM_BASE_URL` | `false` | Allow a base URL on another host than the Online web API hosts (an on-site installation). |
| `SUPEROFFICE_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `SUPEROFFICE_MAX_CONCURRENCY` | `4` | Maximum concurrent upstream requests. |
| `SUPEROFFICE_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `SUPEROFFICE_ENABLE_WRITES` | `false` | Enable the write tools. |
| `SUPEROFFICE_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `superoffice_` prefix. |
| `SUPEROFFICE_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with ids in clear text, free text hashed, duration, status and the caller passed by an embedding host. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Embedding (`./gateway`)

A host application can run the tools in-process instead of over MCP:

```ts
import { createSuperofficeGateway, superofficeToolCatalog } from 'mcp-server-superoffice/gateway';

const gateway = createSuperofficeGateway({ accessToken: tenant.accessToken, baseUrl: tenant.baseUrl });
const result = await gateway.callTool('find_sales', { status: 'open', top: 20 }, { caller: 'user@example.test' });
```

- **Explicit credentials.** `accessToken` and `baseUrl` are required; a missing value throws when the gateway is created. A gateway never reads `SUPEROFFICE_ACCESS_TOKEN` or `SUPEROFFICE_BASE_URL` from the environment, so one tenant cannot silently fall back to the process's credentials. The stdio and HTTP transports still read them from the environment.
- **Several tenants in one process.** Create one gateway per set of credentials. Each instance redacts error text, tool results and audit records with its own key only; no secret is kept in a process-wide registry, and a dropped instance releases its key.
- **Instance policy from the host.** Pass `policy` to `createSuperofficeGateway`: `enableWrites` (default false), `disabledTools` (must name known tools) and `audit`, a function that receives each audit record instead of `SUPEROFFICE_AUDIT_LOG` (without it the instance writes no audit; a write tool does not run if the sink throws on its start record). An instance with `policy` reads none of `SUPEROFFICE_ENABLE_WRITES`, `SUPEROFFICE_DISABLED_TOOLS`, `SUPEROFFICE_AUDIT_LOG` or `SUPEROFFICE_ALLOW_CUSTOM_BASE_URL`, so tenants in one process can have different settings. Without `policy` the instance uses the environment, like the MCP server. Each call runs in a scope of its own, so a call made from inside another instance's call never inherits its policy, sink or redactor, and every audit record is redacted as a whole with the instance's own key before the sink sees it. The limits (`SUPEROFFICE_TIMEOUT_MS`, ...) are still read from the environment and apply to every gateway in the process. Per-user and per-tenant authorization is the host's job.
- **Result format.** A successful `callTool` result has `structuredContent` and one text block: a short summary, a blank line, and the same data as compact JSON, as the MCP specification recommends (many clients read only the text). The JSON is built from the redacted result, so it holds exactly `structuredContent`. An error result has only its text (a batch in which every row failed also keeps its outcome per row in `structuredContent`), and, when the upstream API answered with an HTTP error, `failure: { httpStatus, requestId? }`: the status, and the vendor's request id from a response header (`REQUEST_ID_HEADERS` in `src/errors.ts`) only when it is a hex id of 8 to 64 characters (one run of hex digits, or groups of four or more joined by single hyphens, as in a UUID) and does not hold the shape of a personal number. A host can count failures from it without reading their text. Never the response body, the vendor's error code or message.
- **Answers in a fixed form.** A tool that declares an output form (`outputSchema` in the catalog and on `gateway.tools`, JSON Schema with an object root) returns its data as `structuredContent` in exactly that form: amounts as decimal strings with exactly two decimals and an ISO 4217 currency code (or integers in minor units, named so, also for a currency with 0 or 3 decimals), dates as ISO 8601, a value the vendor did not give as `null`. A host can list the form to its clients and check each answer against it. Over MCP the server checks the answer itself before it sends `structuredContent`; one that does not fit is never refused, it goes on as text only behind a note that the call succeeded, marked as an error for the protocol only (a client with the form refuses a successful answer without `structuredContent`). A tool without a form passes the vendor's data on as before.
- **Act as a person.** A host that has verified the person a call is made for passes `actAs: { email, name? }` in the call context (`src/act-as.ts`). A handler reads it with `currentActAs()` and makes the call's changes as the person's own user in the system, found by that email (a header or a user field, as the vendor documents it). When the person has no single active user there, or the key may not act for others, the handler throws `ActAsRefusedError` and the result is an error with `actAsRefused` (`no_user`, `not_permitted`) and a fixed text: a change is never made as the key's own user instead. A malformed `actAs` refuses the call (`invalid`) before anything is sent. Whether a read also goes as the person is decided per server and written in its README. The server adds the email to no audit record, text or field of its own; data the system returns is passed on as it is. Only an absent `actAs` means no person (`null` is refused). Without `actAs` every call runs as the key's own user. The SuperOffice tools do not act as another person yet: every call goes as the user whose token the server holds, which is the person the token was issued to when a host signs each person in.
- **Changes in batch.** A batch tool changes many independent rows in one call (`src/batch.ts`): its input is `items`, 1 to 200 rows (`MAX_BATCH_ITEMS`; a tool may set a lower limit for its API, never a higher one). Every row is checked before anything is sent (its schema, then the tool's own check, such as two rows for the same record); one bad row and nothing is sent, and the error names the row (`items[3].price`). Where the API has a batch endpoint the rows go through it, split into the vendor's own chunk size; otherwise each row is its own request, at most 4 at a time (`BATCH_CONCURRENCY`). After a 401, 403 or 429 the rows not yet sent are not sent. The answer's `structuredContent` has `total`, `ok`, `failed`, `unknown` and `items`, one outcome per row by its `index`: `ok`, `failed` (certainly not carried out, with the reason: never sent, or its write request itself was refused with a 4xx other than 408) or `unknown` (a timeout, a 3xx, a 408 or a 5xx on the write, or any error from a request after the write: it may have been carried out, so check it before repeating it). A server marks the one request that writes a row with `rowWrite`; an error from any other request leaves the row `unknown`. The person to act as is resolved once, before the rows are sent. A result withheld by the key check says that the rows may have been carried out. The text says first what happened to the rows; it says that the call changed nothing only when every row failed, and only then is the result an error. The catalog marks a batch tool with `batch: { itemsField: 'items', maxItems, itemLogFields }`: `itemLogFields` names the fields of a row a host may log (ids, numbers, amounts; never free text), so a host can write one log line per row before it calls the tool and one outcome per row after it. For the host's permission check a batch is one call to one tool.
- **Tool catalog.** `superofficeToolCatalog` is a frozen list of every tool: `name` (without the `superoffice_` prefix), `title`, `description`, `riskLevel` (`read`, `write` or `destructive`), `enabledByDefault`, `inputSchema` (JSON Schema), `outputSchema` (JSON Schema, only on a tool with a fixed answer form), `batch` (only on a batch tool, see above), `functions` (the business functions it carries out, see below), `broad` (true when a tool can read more than its name says, so a host gives it only to roles that may read everything) and `upstream`, the API requests the tool may make (`access`, `method` and path template). It is generated from the same tool table as the MCP server, so it cannot drift from the registered tools. `superofficeGatewayTools` holds the same definitions without `upstream` and `broad`; `gateway.tools` lists those enabled on the instance.
- **Business functions.** Every tool says which business functions it carries out against the vendor's API: `functions` on the tool definition, in the catalog and on `gateway.tools`, with ids from the shared, versioned list in `src/functions.ts` (`supplier.create`, `supplier.bank_details`, `payment.approve`, `payment.execute`, `payment.refund`, `payment.register`, `ledger.post`, `invoice.issue`, `credit_note.issue`, `payroll.change`, `user.create`, `user.assign_role`, `user.grant_admin`). A host uses them to warn about segregation of duties, for example that one person can both create a supplier and pay it. A read tool has `functions: []`. A write tool that carries out none of them also has `[]`, with a comment saying so (all the SuperOffice tools do). A tool that does two names both: one that creates a supplier together with its bank details has `['supplier.create', 'supplier.bank_details']`, and one that sends an invoice and posts it has `['invoice.issue', 'ledger.post']`. An id never changes meaning: a changed function gets a new id and the old one is marked `deprecated`; the list only grows, and each change raises `FUNCTIONS_VERSION`. `superofficeServerInfo` says which version of the list the tools are labelled against (`functionsVersion`) and, when it is known, the vendor's API version (`vendorApi`, null for the SuperOffice API), so a host can see when either changes. The conformance test runs `functionLabelProblems` on the catalog: a tool without `functions`, an unknown or deprecated id, or a function on a read tool fails it.

## Threat model

What this server guarantees about the API key, and what it does not. It is
the yardstick for every change that touches errors, results or audit.

**Scope.** Guarantees (a), (b) and (c) apply to the embeddable gateway
(`./gateway`), the surface a multi-tenant host uses. The standalone MCP
server, configured from the environment for one key, keeps best-effort
redaction: its errors and audit records are redacted with its key, but it is
not held to these guarantees.

**Guaranteed:**

- **(a) The key never reaches anything persisted or shared:** audit sinks and
  the audit log file, logs, error texts, export hooks or files. Errors are
  our own texts; audit records and everything a gateway instance returns are
  redacted with the instance's own key before they leave it.
- **(b) No vendor-controlled free text in errors.** An error carries our own
  fixed text, the HTTP status, numbers we parse (Retry-After), and codes from
  a fixed list we wrote down; never a response body, a vendor message or
  code, a redirect's `Location`, a type or field name from the vendor, or
  the message of an error thrown while reading a response. A failure kept
  inside an otherwise returned result is the status or a fixed text as well.
  Errors never quote the key, the configured address or a refused configuration value (a timeout names its limit in milliseconds).
- **(c) Results go only to the tenant whose key it is.** One gateway
  instance per tenant; every call runs in a scope of its own; nothing about a
  tenant is kept in process-wide state. The MCP server serves one key.

**Not guaranteed (residual risk):** a vendor that deliberately echoes the
customer's own key back in data. Results are redacted on a best-effort
basis: the exact key and its URL- and JSON-encoded forms, in strings, object
keys and the string form of numbers and booleans, are replaced by
`"‹redacted›"` before anything is serialised. Only the whole key is matched
in a result or an error text: the system's data is passed on as it came, and
a text that only shares some characters with the key is ordinary data. A key
that comes back otherwise transformed (cut short, split into pieces,
reversed, re-encoded, hashed) is not recognised. Such data reaches only the
tenant whose key it is, which already holds the key. **What leaves a gateway does not hold the key.** This is checked at
the sink, not inferred from our texts: every output is checked in its final
form, and one that fails the check is replaced by a fixed fallback. A tool
result as a whole (outer fields such as `isError` included) must not hold
the whole key in any of its forms; the tool list, audit records, stderr
lines and construction errors must not hold a piece of 6 characters of the
key (or of one of its encoded forms). Pieces are looked for only there,
never in what goes back to the caller (`SecretRedactor.forRecords`), and a
value derived from a secret and something public (base64 of `id:secret`,
say) is added with `addDerived`, so it is only ever matched whole. A result becomes a fixed
"withheld" error, an audit record or line becomes a fixed one, and a
construction error becomes the fixed refusal. Every error a gateway throws is a fresh error in final form: no `cause`, a `stack` of only `name: message` (no frames, paths or function names), and name, message and stack masked against the secret. The fallbacks are a small,
closed set (`src/fallbacks.ts`), and a key that shares a piece with any of
them, or with the tool list, is refused when the gateway is created.

**Key admission.** Every key is a secret the vendor issues. A gateway
accepts only printable ASCII (0x21-0x7E) of at least 16 characters, checked
before anything is built from the key. As a cheap first filter it also
refuses a key that shares a piece of 6 characters with a string literal in
`src/` (`src/fixed-corpus.generated.ts`, kept up to date by a test). The
refusal is a fixed text that never repeats the key. The standalone MCP server applies the same redaction to errors
and audit records on a best-effort basis; its successful results are passed
on as the API returned them.

## Security model

- **One identity per instance.** Every caller acts with the SuperOffice rights of the user whose token the instance holds.
- **Per-user authorization belongs in front of the server.** The server checks a single bearer token and does not know the end user. For multi-user use, run it behind an identity-aware gateway that decides which users may call which tools, holds the bearer token, and is the only network path to the server. Hosts can also embed the tools through the `./gateway` module export and pass the caller identity into the audit log.
- **Tool access is not data access.** A gateway controls who may call which tool; every permitted caller still sees everything the API key can see. To separate data, run several instances with different keys.
- **Writes are off by default.** Write tools are annotated as destructive so clients can ask for confirmation. Read-only tools get a client that refuses non-GET requests. When `SUPEROFFICE_AUDIT_LOG` is set, a write tool does not run unless its start record is written; without it there is no audit record.
- **No answers are kept.** What the API answers is passed on to the caller and never stored or cached, not even briefly in memory: every call asks the API again. Rate limits are handled by retrying within a budget, not by reusing an earlier answer. The conformance test (`test/conformance.test.ts`) flags a cache in `src/`.
- **Upstream content is untrusted input.** Data returned by the API may be written by anyone with access to it. Tool results label it as data; clients that combine this server with other tools should treat it accordingly.
- **The API key stays on the API origin.** Redirects are never followed, the base URL must use `https`, and error messages and audit records are redacted (by each instance, with that instance's key) and size-capped. See the threat model above for what is and is not guaranteed.
- **The HTTP transport fails closed.** It refuses to start on a non-loopback address or with any origin allowed unless a token is set, compares tokens in constant time, throttles failed authentication per client address, checks `Origin` and `Host` (DNS rebinding), and caps request bodies.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Development

```bash
npm run dev          # stdio transport
npm run dev:http     # HTTP transport on 127.0.0.1:3000
npm run typecheck
npm test
npm run build
```

`test/conformance.test.ts` checks the baseline shared by all servers built from this template: license, Node versions, strict type checking, CI steps and pinned actions, Dependabot, README sections, changelog, no answer cache, and a title, risk level and input schema for every tool in the catalog. It is the same file in every server; change it in the template, never in a server.

Project layout:

| Path | Contents |
|---|---|
| `src/tools/superoffice.ts` | Shared tool table (MCP and gateway), policy and audit wrapper. |
| `src/superoffice/` | Upstream client, API calls, policy, audit, tool annotations. |
| `src/transports/` | stdio and HTTP entry points; HTTP auth, origin and host checks. |
| `src/gateway.ts` | Embeddable entry point (`./gateway` export). |
| `src/config-env.ts` | Validated environment readers. |

## Releasing

1. Bump the version in `package.json`, `server.json` (`version`) and `src/version.ts`; tests and CI check that they agree. Update `CHANGELOG.md`. Merge.
2. Tag the merged commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`. Every version gets its tag, also one that is only used embedded, so each published or vendored package can be traced to its commit.
3. `release.yml` tests and packs the tarball and attaches it to a GitHub release for the tag; `publish.yml` pushes the `vX.Y.Z` image. Publishing to npm and the MCP Registry is off until the package has an npm account; the header of `.github/workflows/release.yml` says how to turn it on.

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them. See also [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
