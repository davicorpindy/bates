import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  BATES_CORE_VERSION,
  SqliteStore,
  type Decision,
  type Store,
} from '@bates/core';
import {
  compileHarnessContractMarkdown,
  resolveInstructionCompressionStyle,
  syncHarnessInstructionFiles,
  type InstructionCompressionStyle,
} from '@bates/policy';
import {
  registerBatesMcpAppResource,
  type BatesMcpAppOptions,
} from './mcp-app.js';
import { registerPstack } from './pstack.js';
import { registerBatesResources } from './resources.js';
import {
  createRegistryProjectRouter,
  registerBatesTools,
  type BatesMcpOptions,
  type McpProjectIdentity,
} from './tools.js';

export interface BatesMcpServerOptions extends BatesMcpOptions {
  mcpApp?: BatesMcpAppOptions | undefined;
  autoSyncInstructions?: boolean | undefined;
  decisions?: ReadonlyArray<Decision> | undefined;
}

function readInitialActiveDecisionsSync(
  store: Store | undefined,
  explicitDecisions?: ReadonlyArray<Decision>,
): ReadonlyArray<Decision> {
  if (explicitDecisions !== undefined) {
    return explicitDecisions;
  }
  if (store instanceof SqliteStore) {
    try {
      return store.db
        .prepare("SELECT * FROM decisions WHERE status = 'active'")
        .all() as unknown as Decision[];
    } catch {
      return [];
    }
  }
  return [];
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
 * Creates and configures a Bates McpServer with all 12 core tools, 3 project tools,
 * board/policy resources, universal `poteto-mode` instructions, harness auto-identification,
 * dynamic workspace `roots/list` routing, and the ui://bates/studio MCP App resource.
 */
export function createBatesMcpServer(
  store: Store | undefined,
  options?: BatesMcpServerOptions,
): McpServer {
  const initialDecisions = readInitialActiveDecisionsSync(store, options?.decisions);
  const compressionStyle: InstructionCompressionStyle =
    resolveInstructionCompressionStyle(initialDecisions, options?.compressionStyle);

  const server = new McpServer(
    {
      name: 'bates',
      version: BATES_CORE_VERSION,
    },
    {
      instructions: compileHarnessContractMarkdown(initialDecisions, {
        compressionStyle,
      }),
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
          const syncStyle = resolveInstructionCompressionStyle(
            decisions,
            options?.compressionStyle,
          );
          syncHarnessInstructionFiles(targetRepoPath, decisions, {
            harness,
            compressionStyle: syncStyle,
          });
        })
        .catch(() => {
          // Fail-safe: never crash or write to stdout over MCP stdio.
        });
    }
  };

  registerBatesTools(server, store, {
    ...options,
    compressionStyle,
    projectRouter: router,
    getDetectedHarness: options?.getDetectedHarness ?? getDetectedHarness,
  });

  if (store) {
    registerBatesResources(server, store);
  }
  registerBatesMcpAppResource(server, options?.mcpApp);
  registerPstack(server, compressionStyle);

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
