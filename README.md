# mcp-server-superoffice

A [Model Context Protocol](https://modelcontextprotocol.io) server for [SuperOffice CRM Online](https://www.superoffice.com). It lets Claude, or any other MCP-capable assistant, help salespeople and customer service with their day in SuperOffice: what is due today, the pipeline and forecast, a customer's history, the request queue, and, when changes are turned on, creating and updating companies, persons, sales, follow-ups, projects and requests.

> This is an independent, unofficial project. It is not developed, endorsed or supported by SuperOffice.

- **Read-only by default.** Changes are opt-in per instance.
- **SuperOffice's own rights apply.** Calls go as the signed-in user whose access token the server holds.
- **Never the risky parts.** Nothing reaches users, roles, lists, field layouts or settings, and no company, person, sale, project or request is deleted.
- **Built to be run for others.** The `./gateway` export gives a host the same tools, validation, policy and audit.

## What you can ask

The answers below are shortened. The companies, people and numbers are made up.

**"What's on my plate today?"**
> 4 follow-ups today (first: call with Harbour Foods at 10.00), 2 overdue tasks, 3 open sales past their closing date and 5 active requests.

Uses `superoffice_my_day`.

**"Which open sales have nothing planned next?"**
> 6 sales, largest first: Northwind Retail renewal (240,000), Fjord Packaging pilot (85,000) ...

Uses `superoffice_stale_sales`.

**"How does the forecast look for the next three months, per salesperson?"**
> 1.9 million open, 1.1 million weighted. Sara Lund has the most (720,000 weighted), mostly in February.

Uses `superoffice_sales_forecast`.

**"What has happened with Bluebell Cafés lately?"**
> A meeting on 2 December about the new menu boards, a sale of 48,000 won in November, and one open request about a late delivery.

Uses `superoffice_customer_history`.

**"Book a follow-up call with Jonas Berg at Harbour Foods next Tuesday at 14.00 about the quote."** *(writes on)*
> Created a task for Tuesday at 14.00, linked to Jonas Berg and Harbour Foods.

Uses `superoffice_find_persons` and `superoffice_create_followup`.

## Tools

| Area | What the assistant can do |
|---|---|
| The working day | My day, forecast, stale sales, customer history, request queue |
| Companies and persons | Find, read, overview; create, update, move a person, also many at once |
| Sales | Find, read with history, pipeline; create, update, set status, also many at once |
| Follow-ups | Find, read; create, update, add participants or send invitations, delete a planned one |
| Projects, documents, selections | Find and read; create and update projects and members; add to a selection |
| Requests | Find, read, queue; create, update, internal notes, reply to the customer by e-mail |
| The tenant's own fields and tables | Describe and read; set own fields on create and change |

Every tool, with what it refuses, is in [docs/tools.md](docs/tools.md).

## Quick start

Requires Node.js 22 or later, a SuperOffice access token and the tenant's web API address ([docs/configuration.md](docs/configuration.md#access-token-and-tenant-address)). The package is not on npm; install it from the tarball attached to a [GitHub release](https://github.com/borgels/mcp-server-superoffice/releases) (replace `0.2.0` with the version you want):

```bash
npm install -g https://github.com/borgels/mcp-server-superoffice/releases/download/v0.2.0/mcp-server-superoffice-0.2.0.tgz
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

## Configuration

Two settings are required: `SUPEROFFICE_ACCESS_TOKEN`, the signed-in user's access token, and `SUPEROFFICE_BASE_URL`, the tenant's web API address. Add `SUPEROFFICE_ENABLE_WRITES=true` to allow changes. The access token, every setting, Docker and the HTTP transport are in [docs/configuration.md](docs/configuration.md).

## Embedding (`./gateway`)

A host application can run the tools in-process instead of over MCP, one instance per tenant, with its own policy and audit sink. See [docs/embedding.md](docs/embedding.md).

## Security model

- Every caller acts with the SuperOffice rights of the user whose token the instance holds. Put per-user access control in a gateway in front of the server.
- The token is sent only to the tenant's web API address, redirects are never followed, and errors and audit records are redacted.
- Nothing SuperOffice answers is kept; every call asks again.
- Text from SuperOffice can be written by anyone with access to it, so treat it as untrusted input. Companies, persons and requests contain personal data, which reaches the language model your client uses.

The full security model is in [docs/security.md](docs/security.md#security-model). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Threat model

What the server guarantees about the token, and what it does not, is in [docs/security.md](docs/security.md#threat-model).

## Development

```bash
npm run dev          # stdio transport
npm test
```

All commands, the conformance test and the project layout are in [docs/development.md](docs/development.md). See also [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Releasing

How a version is tagged and released is in [docs/development.md](docs/development.md#releasing).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them. See also [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
