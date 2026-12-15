# Configuration

## Access token and tenant address

SuperOffice CRM Online uses OAuth 2.0 / OpenID Connect (authorization code flow) for an application registered at the [SuperOffice developer portal](https://docs.superoffice.com/en/developer-portal/). The server does not run the sign-in itself; it takes the result:

- `SUPEROFFICE_ACCESS_TOKEN`: the user's access token, sent as `Authorization: Bearer`. It lasts one hour. A host that embeds the server renews it with the refresh token and creates a new gateway with the new token; the standalone server must be restarted with a new token.
- `SUPEROFFICE_BASE_URL`: the tenant's web API address, as the `webapi_url` claim of the id token gives it, for example `https://online.superoffice.com/Cust12345/api` (`sod` for the development environment, `stage` for stage). It must be on one of the Online environments' web API hosts (`online`, `online2` ..., `app`; `sod`, `sod2` ..., `app-sod`; `stage`, `qaonline`, `app-stage`, all on `superoffice.com`) and end in `/{tenant}/api`.

The token is sent only to that address, and redirects are never followed.

Verified against the published REST and archive reference only; check in a development tenant before relying on it: the archive column names used by the list tools, the filter operators, and that the sale stage is the `Rating` list in the tenant.

## Environment variables

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `SUPEROFFICE_ACCESS_TOKEN` | – | **Required.** The user's OAuth access token. |
| `SUPEROFFICE_BASE_URL` | – | **Required.** The tenant's web API address (`webapi_url`). Must be `https` on `superoffice.com` (loopback `http` is allowed for local mocks in the standalone server; a gateway instance refuses loopback unless the host passes `allowLoopbackBaseUrl: true`). |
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

## Docker and HTTP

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
