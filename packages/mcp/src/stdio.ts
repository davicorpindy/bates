import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Store } from '@bates/core';
import {
  createBatesMcpServer,
  type BatesMcpServerOptions,
} from './server-factory.js';

export interface StdioMcpServerHandle {
  server: McpServer;
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

/**
 * Starts a Bates MCP server over stdin/stdout using StdioServerTransport.
 */
export async function startStdioMcpServer(
  store: Store | undefined,
  options?: BatesMcpServerOptions,
): Promise<StdioMcpServerHandle> {
  const server = createBatesMcpServer(store, options);
  const transport = new StdioServerTransport();
  let closed = false;

  await server.connect(transport);

  return {
    server,
    transport,
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      await Promise.allSettled([server.close(), transport.close()]);
    },
  };
}
