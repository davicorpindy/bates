import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { BUREAUHAUS_CORE_VERSION, type Store } from '@bureauhaus/core';
import {
  compileHarnessContractMarkdown,
  syncHarnessInstructionFiles,
} from '@bureauhaus/policy';
import {
  registerBureauhausMcpAppResource,
  type BureauhausMcpAppOptions,
} from './mcp-app.js';
import { registerBureauhausResources } from './resources.js';
import { registerBureauhausTools, type BureauhausMcpOptions } from './tools.js';

export interface BureauhausMcpServerOptions extends BureauhausMcpOptions {
  mcpApp?: BureauhausMcpAppOptions | undefined;
  autoSyncInstructions?: boolean | undefined;
  repoPath?: string | undefined;
}

const KNOWN_HARNESSES = [
  'antigravity',
  'claude',
  'codex',
  'gemini',
  'cursor',
] as const;

/**
 * Derive a normalized harness identifier from MCP Initialize `clientInfo`.
 */
export function detectHarnessFromClientInfo(
  clientInfo?: { name?: string | undefined; version?: string | undefined } | null,
): string {
  const rawName = clientInfo?.name?.trim().toLowerCase() ?? '';
  if (rawName.length === 0) {
    return 'unknown';
  }

  for (const known of KNOWN_HARNESSES) {
    if (rawName.includes(known)) {
      return known;
    }
  }

  const normalized = rawName.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : 'unknown';
}

/**
 * Creates and configures a Bureauhaus McpServer with all 12 tools, board/policy resources,
 * universal `poteto-mode` instructions, harness auto-identification, and the ui://bureauhaus/studio MCP App resource.
 */
export function createBureauhausMcpServer(
  store: Store,
  options?: BureauhausMcpServerOptions,
): McpServer {
  const server = new McpServer(
    {
      name: 'bureauhaus',
      version: BUREAUHAUS_CORE_VERSION,
    },
    {
      instructions: compileHarnessContractMarkdown(),
    },
  );

  let detectedHarness: string | undefined;
  const getDetectedHarness = (): string => {
    if (detectedHarness !== undefined && detectedHarness !== 'unknown') {
      return detectedHarness;
    }
    const clientHarness = detectHarnessFromClientInfo(server.server.getClientVersion());
    if (clientHarness !== 'unknown') {
      detectedHarness = clientHarness;
      return clientHarness;
    }
    return detectedHarness ?? 'unknown';
  };

  server.server.oninitialized = () => {
    const harness = detectHarnessFromClientInfo(server.server.getClientVersion());
    detectedHarness = harness;

    if (options?.autoSyncInstructions === true && options.repoPath) {
      const repoPath = options.repoPath;
      void store
        .listDecisions({ status: 'active' })
        .then((decisions) =>
          syncHarnessInstructionFiles(repoPath, decisions, { harness }),
        )
        .catch(() => {
          // Fail-safe: never crash or write to stdout over MCP stdio.
        });
    }
  };

  registerBureauhausTools(server, store, {
    ...options,
    getDetectedHarness: options?.getDetectedHarness ?? getDetectedHarness,
  });
  registerBureauhausResources(server, store);
  registerBureauhausMcpAppResource(server, options?.mcpApp);

  return server;
}
