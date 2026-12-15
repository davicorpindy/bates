import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { BUREAUHAUS_CORE_VERSION, type Store } from '@bureauhaus/core';
import {
  compileHarnessContractMarkdown,
  syncHarnessInstructionFiles,
} from '@bureauhaus/policy';
import {
  registerBureauhausMcpAppResource,
  type BureauhausMcpAppOptions,
} from './mcp-app.js';
import { registerPstack } from './pstack.js';
import { registerBureauhausResources } from './resources.js';
import {
  createRegistryProjectRouter,
  registerBureauhausTools,
  type BureauhausMcpOptions,
  type McpProjectIdentity,
} from './tools.js';

export interface BureauhausMcpServerOptions extends BureauhausMcpOptions {
  mcpApp?: BureauhausMcpAppOptions | undefined;
  autoSyncInstructions?: boolean | undefined;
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
 * Creates and configures a Bureauhaus McpServer with all 12 core tools, 3 project tools,
 * board/policy resources, universal `poteto-mode` instructions, harness auto-identification,
 * dynamic workspace `roots/list` routing, and the ui://bureauhaus/studio MCP App resource.
 */
export function createBureauhausMcpServer(
  store: Store | undefined,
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

  const ownedRouter = options?.projectRouter
    ? undefined
    : createRegistryProjectRouter(store, options);
  const router = options?.projectRouter ?? ownedRouter!;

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

  const syncWorkspaceFromClientRoots = async (): Promise<McpProjectIdentity | null> => {
    if (
      options?.lockProject === true ||
      !router.bindWorkspaceRoots ||
      !server.server.getClientCapabilities()?.roots
    ) {
      return null;
    }

    try {
      const response = await server.server.listRoots();
      const uris = response.roots.map((root) => root.uri);
      return await router.bindWorkspaceRoots(uris);
    } catch {
      // Fail-safe: gracefully handle clients that reject or do not implement roots/list.
      return null;
    }
  };

  server.server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
    const refreshPromise = syncWorkspaceFromClientRoots().then(() => undefined);
    router.setReadyGate?.(refreshPromise);
  });

  server.server.oninitialized = () => {
    const harness = detectHarnessFromClientInfo(server.server.getClientVersion());
    detectedHarness = harness;

    const rootsGate = syncWorkspaceFromClientRoots();
    router.setReadyGate?.(rootsGate.then(() => undefined));

    if (options?.autoSyncInstructions === true) {
      void rootsGate
        .then(async (boundProject) => {
          const targetRepoPath = options.repoPath ?? boundProject?.repo_path;
          if (!targetRepoPath) {
            return;
          }
          const targetStore =
            boundProject !== null
              ? (await router.resolveStore(boundProject.id)).store
              : store ?? (await router.resolveStore()).store;
          const decisions = await targetStore.listDecisions({ status: 'active' });
          syncHarnessInstructionFiles(targetRepoPath, decisions, { harness });
        })
        .catch(() => {
          // Fail-safe: never crash or write to stdout over MCP stdio.
        });
    }
  };

  registerBureauhausTools(server, store, {
    ...options,
    projectRouter: router,
    getDetectedHarness: options?.getDetectedHarness ?? getDetectedHarness,
  });

  if (store) {
    registerBureauhausResources(server, store);
  }
  registerBureauhausMcpAppResource(server, options?.mcpApp);
  registerPstack(server);

  let closeOwnedPromise: Promise<void> | null = null;
  const closeOwnedRouter = (): Promise<void> => {
    if (!ownedRouter?.close) {
      return Promise.resolve();
    }
    if (closeOwnedPromise === null) {
      closeOwnedPromise = ownedRouter.close().catch(() => {});
    }
    return closeOwnedPromise;
  };

  const prevOnClose = server.server.onclose;
  server.server.onclose = () => {
    prevOnClose?.();
    void closeOwnedRouter();
  };

  const originalClose = server.close.bind(server);
  server.close = async () => {
    await originalClose();
    await closeOwnedRouter();
  };

  return server;
}
