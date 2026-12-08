import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SuperofficeClient, type SuperofficeClientOptions } from './superoffice/client.js';
import { registerTools } from './tools/superoffice.js';
import { PACKAGE_VERSION } from './version.js';

export interface CreateServerOptions {
  client?: SuperofficeClient;
  clientOptions?: SuperofficeClientOptions;
}

let defaultClient: SuperofficeClient | undefined;

/**
 * Process-wide client built from the environment. Sharing it means the
 * outbound concurrency limit applies across all sessions, also when a server
 * instance is created per HTTP request.
 */
export function getDefaultClient(): SuperofficeClient {
  defaultClient ??= new SuperofficeClient();
  return defaultClient;
}

export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: 'superoffice',
    version: PACKAGE_VERSION,
  });

  const client =
    options.client ?? (options.clientOptions ? new SuperofficeClient(options.clientOptions) : getDefaultClient());
  registerTools(server, client);

  return server;
}
