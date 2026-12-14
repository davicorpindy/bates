import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BUREAUHAUS_CORE_VERSION, type Store } from '@bureauhaus/core';
import {
  registerBureauhausMcpAppResource,
  type BureauhausMcpAppOptions,
} from './mcp-app.js';
import { registerBureauhausResources } from './resources.js';
import { registerBureauhausTools, type BureauhausMcpOptions } from './tools.js';

export interface BureauhausMcpServerOptions extends BureauhausMcpOptions {
  mcpApp?: BureauhausMcpAppOptions | undefined;
}

/**
 * Creates and configures a Bureauhaus McpServer with all 12 tools, board/policy resources,
 * and the ui://bureauhaus/studio MCP App resource.
 */
export function createBureauhausMcpServer(
  store: Store,
  options?: BureauhausMcpServerOptions,
): McpServer {
  const server = new McpServer({
    name: 'bureauhaus',
    version: BUREAUHAUS_CORE_VERSION,
  });

  registerBureauhausTools(server, store, options);
  registerBureauhausResources(server, store);
  registerBureauhausMcpAppResource(server, options?.mcpApp);

  return server;
}
