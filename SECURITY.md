# Security Policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to <security@borgels.com>.

Do not include API keys, access tokens, personal data or other secrets in
public GitHub issues. Include a concise description, the affected version,
reproduction steps and the impact where possible.

## Supported versions

Security fixes are made on the `main` branch and in the latest published
release.

## Credential handling

The standalone MCP server reads upstream credentials only from the server
environment. An embedded gateway instance uses only the credentials its host
passes to `createSuperofficeGateway` and never reads them from the
environment. Neither accepts credentials as tool arguments. If you believe credentials
were exposed, rotate them with the upstream provider immediately.
