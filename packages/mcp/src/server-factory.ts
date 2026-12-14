import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BUREAUHAUS_CORE_VERSION, type Store } from '@bureauhaus/core';
import { registerBureauhausResources } from './resources.js';
import { registerBureauhausTools, type BureauhausMcpOptions } from './tools.js';

/**
 * Creates and configures a Bureauhaus McpServer with all 12 tools and board/policy resources.
 */
export function createBureauhausMcpServer(
  store: Store,
  options?: BureauhausMcpOptions,
): McpServer {
  const server = new McpServer({
    name: 'bureauhaus',
    version: BUREAUHAUS_CORE_VERSION,
  });

  registerBureauhausTools(server, store, options);
  registerBureauhausResources(server, store);

  return server;
}
