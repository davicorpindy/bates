import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Store } from '@bureauhaus/core';
import { createBureauhausMcpServer } from './server-factory.js';
import type { BureauhausMcpOptions } from './tools.js';

export interface StdioMcpServerHandle {
  server: McpServer;
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

/**
 * Starts a Bureauhaus MCP server over stdin/stdout using StdioServerTransport.
 */
export async function startStdioMcpServer(
  store: Store,
  options?: BureauhausMcpOptions,
): Promise<StdioMcpServerHandle> {
  const server = createBureauhausMcpServer(store, options);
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
