#!/usr/bin/env node

import { installBatesSkill, runSkills } from './skills.js';
import {
  runAddGroup,
  runAsk,
  runAttach,
  runBatch,
  runClose,
  runDepend,
  runEdit,
  runFinish,
  runNote,
  runPause,
  runPropose,
  runStart,
  runWithdraw,
} from './agent-verbs.js';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  BATES_CORE_VERSION,
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  computeDepartmentCapacities,
  inferProjectName,
  isBatesError,
  loadPathMappingsFromEnv,
  loadProjectsRegistry,
  readBatesEnv,
  registerProject,
  renderQrTerminalText,
  resolveDefaultBatesStateDir,
  resolveProjectLocalPaths,
  resolveProjectsRegistryPath,
  upsertDepartmentLimit,
  type ActorContext,
  type Decision,
  type GitReceiptVerifierOptions,
  type ProjectEntry,
  type RemoteGitConfig,
} from '@bates/core';
import {
  BATES_EXPORT_VERSION,
  exportBoard,
  exportBoardJsonFile,
  exportHtmlSnapshotFile,
  importBoard,
  importBoardJsonFile,
  migrateProjectKanban,
} from '@bates/export';
import {
  BATES_MCP_VERSION,
  createRegistryProjectRouter,
  createStatelessHttpMcpHandler,
  normalizeRemoteMcpUrl,
  startRemoteMcpStdioBridge,
  startStdioMcpServer,
  syncRemotePolicyToLocalRepo,
  type BatesMcpProjectRouter,
  type McpProjectIdentity,
} from '@bates/mcp';
import {
  BATES_POLICY_VERSION,
  DEFAULT_CODEX_BUDGET_BYTES,
  DefaultPolicyEvaluator,
  INSTRUCTION_COMPRESSION_STYLES,
  compileHarnessContractMarkdown,
  compilePolicyFiles,
  reconcilePolicyFiles,
  resolveInstructionCompressionStyle,
  type CompiledPolicyBundle,
  type InstructionCompressionStyle,
} from '@bates/policy';
import { BATES_RELEASE_VERSION } from '@bates/release';
import {
  BATES_SERVER_VERSION,
  createBatesServer,
  loadOrCreateAuthToken,
  resolveGlobalAuthTokenDir,
  rotateAuthToken,
  type BatesServer,
} from '@bates/server';
import {
  SUPPORTED_CLIENTS,
  SupportedClientSchema,
  generateClientMcpConfig,
} from './antigravity-config.js';
import { writeClientMcpConfig } from './config-writer.js';
import {
  ensureUiServerRunning,
  resolveWorkspaceDbPath,
} from './ensure-ui.js';
import { runProjectsCommand } from './projects-cli.js';
import {
  removeServerRuntimeIfOwned,
  writeServerRuntime,
} from './server-runtime.js';
import { runServiceCommand } from './service-cli.js';
import {
  discoverTailscaleStatus,
  resolveTailscaleServeNetworkOptions,
  type TailscaleStatusInfo,
  type TailscaleStatusProvider,
} from './tailscale.js';
import {
  checkForUpdates,
  formatUpdateNotice,
  resolveGlobalUpdateCachePath,
  resolveInstalledVersion,
  resolveUpdateCacheTtlMs,
  resolveUpdateRepoCwd,
  runSelfUpdate,
  shouldSkipBackgroundUpdateNotice,
  type UpdateCheckResult,
} from './update-checker.js';

export const BATES_CLI_VERSION = resolveInstalledVersion(BATES_CORE_VERSION);
export const BATES_PACKAGES = {
  core: BATES_CORE_VERSION,
  export: BATES_EXPORT_VERSION,
  policy: BATES_POLICY_VERSION,
  release: BATES_RELEASE_VERSION,
  mcp: BATES_MCP_VERSION,
  server: BATES_SERVER_VERSION,
} as const;

export interface CliIo {
  cwd?: string | undefined;
  stdout?: ((line: string) => void) | undefined;
  stderr?: ((line: string) => void) | undefined;
  stdin?: string | undefined;
  signal?: AbortSignal | undefined;
  tailscaleDiscover?: TailscaleStatusProvider | undefined;
}

const DEFAULT_DB_REL = path.join('.bates', 'bates.db');
const DEFAULT_ARTIFACTS_REL = path.join('.bates', 'artifacts');
const DEFAULT_SERVER_HOST = '127.0.0.1';
const DEFAULT_SERVER_PORT = 8767;

const LOCAL_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

const HELP_TEXT = [
  'Usage: bates (or b8s) <command> [options]',
  '',
  'Commands:',
  '  init      Initialize a local .bates board database',
  '  serve     Start the local HTTP/SSE + stateless Streamable HTTP MCP server',
  '  mcp       Start the MCP server over stdio (or --remote stdio bridge)',
  '  export    Deterministically export board state to disk (--out <dir>, --board [path], --kanvas [path], --html [path])',
  '  import    Import exported board files, bates-board.json/kanvas.json, or --from-project-kanban',
  '  policy    Check, write, or preview compiled AGENTS.md / CLAUDE.md / GEMINI.md policy files',
  '  status    Print terse board column counts and active leases',
  '  workers   list | set <department|all> <limit|unlimited>  Inspect or set department concurrency limits',
  '  config    Generate or write MCP client config (antigravity, claude, codex, gemini)',
  '  projects  Manage globally registered Bates projects',
  '  token     Print or rotate the local Bates bearer auth token',
  '  service   Manage the Bates OS background service (install, uninstall, restart, status)',
  '  skills    list | install [name] [--claude]  Local bates & pstack skills',
  '  update    Check for or install Bates CLI/UI updates',
  '  close     [boardSlugOrPath]  Unregister a board without deleting its DB',
  '',
  'Agent Board Verbs (all support --db, --as <name>, --json):',
  '  add-group <name> [--prefix XX]           Create a task group',
  '  propose   <title> [--group XX] [--deps]  Propose a task in backlog/proposed',
  '  batch     [--file path | --stdin]        Atomically propose groups & tasks from JSON',
  '  edit      <id> [--title] [--desc]        Edit a proposed task',
  '  withdraw  <id...>                        Withdraw proposed task(s)',
  '  depend    <id> <dep_id...>               Add dependency edge(s)',
  '  undepend  <id> <dep_id...>               Remove dependency edge(s)',
  '  start     <id> [--takeover] [-m plan]    Claim and start a ready task',
  '  pause     <id> [-m note]                 Release claim back to ready',
  '  finish    <id> -m <summary> [--commit]   Finish task to review or Verified YOLO done',
  '  ask       <id> <question>                Mark waiting_for_human until reply note',
  '  note      <id> <text> [--kind kind]      Append note (clears waiting_for_human)',
  '  attach    <id> <filePath> [-m note]      Attach validated image or file artifact',
  '',
  'Options:',
  '  -h, --help     Show help',
  '  -v, --version  Show version',
  '',
  'Serve Options (env fallbacks: BATES_*):',
  '  --host <host>            Bind host (default: 127.0.0.1, env: BATES_HOST)',
  '  --port <port>            Bind port (default: 8767)',
  '  --allow-non-loopback     Allow non-loopback bind host (env: BATES_ALLOW_NON_LOOPBACK)',
  '  --allow-host <csv>       Allowed Host patterns: host, *.domain, lan (env: BATES_ALLOWED_HOSTS)',
  '  --allow-origin <csv>     Allowed Origins: url, lan, same-host (env: BATES_ALLOWED_ORIGINS)',
  '  --trust-proxy            Trust X-Forwarded-* headers from proxy (env: BATES_TRUST_PROXY)',
  '  --require-auth-read      Require Bearer/cookie auth on /api/* reads (env: BATES_REQUIRE_AUTH_READ)',
  '  --tailscale              Auto-configure Tailscale bind, Host allowlist, read auth & mobile QR',
].join('\n');

function resolveVerifierOptionsFromEnv(): GitReceiptVerifierOptions | undefined {
  const pathMappings = loadPathMappingsFromEnv();
  const attestationSecret =
    readBatesEnv('BATES_ATTESTATION_SECRET', 'BUREAUHAUS_ATTESTATION_SECRET')?.trim() || undefined;
  const mirrorsDir =
    readBatesEnv('BATES_MIRRORS_DIR', 'BUREAUHAUS_MIRRORS_DIR')?.trim() || undefined;
  const githubToken =
    readBatesEnv('BATES_GITHUB_TOKEN', 'BUREAUHAUS_GITHUB_TOKEN')?.trim() ||
    process.env.GITHUB_TOKEN?.trim() ||
    undefined;

  const remoteGit: RemoteGitConfig | undefined =
    mirrorsDir !== undefined || githubToken !== undefined
      ? {
          ...(mirrorsDir !== undefined ? { mirrorsDir } : {}),
          ...(githubToken !== undefined ? { githubToken } : {}),
        }
      : undefined;

  if (
    pathMappings.length === 0 &&
    attestationSecret === undefined &&
    remoteGit === undefined
  ) {
    return undefined;
  }

  return {
    ...(pathMappings.length > 0 ? { pathMappings } : {}),
    ...(attestationSecret !== undefined ? { attestationSecret } : {}),
    ...(remoteGit !== undefined ? { remoteGit } : {}),
  };
}

function openStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(resolveVerifierOptionsFromEnv()),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

function parsePort(rawPort: string): number {
  if (!/^\d+$/.test(rawPort.trim())) {
    throw new Error(`Invalid port "${rawPort}": must be an integer between 0 and 65535`);
  }
  const port = Number(rawPort.trim());
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}": must be between 0 and 65535`);
  }
  return port;
}

function waitForShutdownSignal(
  externalSignal: AbortSignal | undefined,
  onExtraTrigger?: (trigger: () => void) => () => void,
): Promise<void> {
  if (externalSignal?.aborted) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    let cleanupExtra: (() => void) | undefined;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      externalSignal?.removeEventListener('abort', finish);
      cleanupExtra?.();
      resolve();
    };

    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
    externalSignal?.addEventListener('abort', finish, { once: true });
    if (onExtraTrigger) {
      cleanupExtra = onExtraTrigger(finish);
    }
  });
}

async function runInit(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      dir: { type: 'string', default: '.' },
      name: { type: 'string' },
      db: { type: 'string' },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for init: ${positionals.join(' ')}`);
  }

  const baseDir = path.resolve(cwd, values.dir);
  const projectName = values.name?.trim() || inferProjectName(baseDir);
  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : path.resolve(baseDir, DEFAULT_DB_REL);
  const artifactsDir = path.resolve(baseDir, DEFAULT_ARTIFACTS_REL);

  await fs.mkdir(artifactsDir, { recursive: true });
  const store = openStore(dbPath);
  try {
    const meta = await store.upsertBoardMeta(
      {
        id: 'default',
        name: projectName,
      },
      LOCAL_OPERATOR_ACTOR,
    );
    if (readBatesEnv('BATES_NO_PROJECT_REGISTRY', 'BUREAUHAUS_NO_PROJECT_REGISTRY') !== '1') {
      await registerProject({
        repoPath: baseDir,
        name: meta.name,
        dbPath,
        artifactsDir,
        activate: true,
      });
    }
    const localToken = await loadOrCreateAuthToken(resolveGlobalAuthTokenDir());
    await installBatesSkill(baseDir, { skipIfModified: true });

    stdout(`Initialized Bates board "${meta.name}" (id: ${meta.id})`);
    stdout(`  db: ${dbPath}`);
    stdout(`  artifacts: ${artifactsDir}`);
    stdout(`  skill: ${path.join(baseDir, '.agents', 'skills', 'bates', 'SKILL.md')}`);
    stdout(`  token: ${localToken}`);
    stdout(`  serve: bates serve --db ${dbPath} --artifacts ${artifactsDir}`);
    stdout(`  mcp: bates mcp --db ${dbPath}`);
    return 0;
  } finally {
    await store.close();
  }
}

function resolveCliEntryPath(): string {
  const selfPath = fileURLToPath(import.meta.url);
  if (path.basename(selfPath) === 'index.js' && fsSync.existsSync(selfPath)) {
    return selfPath;
  }
  const selfDir = path.dirname(selfPath);
  const sibling = path.join(selfDir, 'index.js');
  if (fsSync.existsSync(sibling)) {
    return sibling;
  }
  return path.resolve(selfDir, '..', 'dist', 'index.js');
}

function resolveAutoStaticDir(cwd: string): string | undefined {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(selfDir, '..', '..', 'web', 'dist-web'),
    path.resolve(selfDir, '..', 'dist-web'),
    path.resolve(selfDir, 'dist-web'),
    path.resolve(cwd, 'packages', 'web', 'dist-web'),
    path.resolve(cwd, 'packages', 'cli', 'dist-web'),
  ];
  for (const candidate of candidates) {
    try {
      if (fsSync.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // Ignore missing auto-detect candidate
    }
  }
  return undefined;
}

function isTruthyEnv(value: string | undefined): boolean {
  const lower = value?.trim().toLowerCase();
  return lower === '1' || lower === 'true';
}

function parseCsvOption(value: string | undefined): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
}

async function runServe(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
  signal: AbortSignal | undefined,
  tailscaleDiscover?: TailscaleStatusProvider,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      port: { type: 'string', default: String(DEFAULT_SERVER_PORT) },
      host: { type: 'string' },
      'allow-non-loopback': { type: 'boolean' },
      'allow-host': { type: 'string' },
      'allow-origin': { type: 'string' },
      'trust-proxy': { type: 'boolean' },
      'require-auth-read': { type: 'boolean' },
      tailscale: { type: 'boolean' },
      db: { type: 'string' },
      artifacts: { type: 'string' },
      'static-dir': { type: 'string' },
      token: { type: 'string' },
      quiet: { type: 'boolean', short: 'q', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for serve: ${positionals.join(' ')}`);
  }

  const port = parsePort(values.port);
  const envHost = readBatesEnv('BATES_HOST', 'BUREAUHAUS_HOST')?.trim();
  const explicitAllowHost = parseCsvOption(
    values['allow-host'] ?? readBatesEnv('BATES_ALLOWED_HOSTS', 'BUREAUHAUS_ALLOWED_HOSTS'),
  );
  const tailscaleEnabled =
    values.tailscale ??
    isTruthyEnv(readBatesEnv('BATES_TAILSCALE', 'BUREAUHAUS_TAILSCALE'));
  const envRequireAuthReadRaw = readBatesEnv('BATES_REQUIRE_AUTH_READ', 'BUREAUHAUS_REQUIRE_AUTH_READ');
  const explicitRequireAuthRead =
    values['require-auth-read'] ??
    (envRequireAuthReadRaw !== undefined ? isTruthyEnv(envRequireAuthReadRaw) : undefined);

  let tailscaleInfo: TailscaleStatusInfo | undefined;
  let host = values.host?.trim() || envHost || DEFAULT_SERVER_HOST;
  let allowNonLoopback =
    values['allow-non-loopback'] ??
    isTruthyEnv(readBatesEnv('BATES_ALLOW_NON_LOOPBACK', 'BUREAUHAUS_ALLOW_NON_LOOPBACK'));
  let allowedHosts = explicitAllowHost;
  let requireAuthRead = explicitRequireAuthRead ?? false;
  let qrHost: string | undefined;

  if (tailscaleEnabled) {
    tailscaleInfo = await (tailscaleDiscover ?? discoverTailscaleStatus)();
    const tsOpts = resolveTailscaleServeNetworkOptions({
      explicitHost: values.host,
      envHost,
      explicitAllowHost,
      explicitRequireAuthRead,
      tailscale: tailscaleInfo,
    });
    host = tsOpts.host;
    allowNonLoopback = tsOpts.allowNonLoopback;
    allowedHosts = tsOpts.allowedHosts;
    requireAuthRead = tsOpts.requireAuthRead;
    qrHost = tsOpts.qrHost;
  }

  const allowedOrigins = parseCsvOption(
    values['allow-origin'] ?? readBatesEnv('BATES_ALLOWED_ORIGINS', 'BUREAUHAUS_ALLOWED_ORIGINS'),
  );
  const trustProxy =
    values['trust-proxy'] ?? isTruthyEnv(readBatesEnv('BATES_TRUST_PROXY', 'BUREAUHAUS_TRUST_PROXY'));
  const defaultLocal = resolveProjectLocalPaths(cwd);
  const dbPath = values.db ? path.resolve(cwd, values.db) : defaultLocal.dbPath;
  const artifactsDir = values.artifacts
    ? path.resolve(cwd, values.artifacts)
    : defaultLocal.artifactsDir;
  const staticDir = values['static-dir']
    ? path.resolve(cwd, values['static-dir'])
    : resolveAutoStaticDir(cwd);

  await fs.mkdir(artifactsDir, { recursive: true });
  const envToken = readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN')?.trim();
  const bearerToken =
    values.token !== undefined && values.token.length > 0
      ? values.token
      : envToken && envToken.length > 0
        ? envToken
        : await loadOrCreateAuthToken(resolveGlobalAuthTokenDir());
  const store = openStore(dbPath);

  const registryEnabled =
    readBatesEnv('BATES_NO_PROJECT_REGISTRY', 'BUREAUHAUS_NO_PROJECT_REGISTRY') !== '1';
  let registeredProject: ProjectEntry | undefined;
  if (registryEnabled) {
    const dbParent = path.dirname(dbPath);
    const dbParentName = path.basename(dbParent);
    const repoPath =
      dbParentName === '.bates' || dbParentName === '.bureauhaus'
        ? path.dirname(dbParent)
        : cwd;
    const boardMeta = await store.getBoardMeta();
    const registered = await registerProject({
      repoPath,
      name: boardMeta?.name,
      dbPath,
      artifactsDir,
      activate: undefined,
    });
    registeredProject = registered.project;
  }

  const installedVersion = resolveInstalledVersion(BATES_CORE_VERSION);
  const updateCachePath = resolveGlobalUpdateCachePath();
  let latestUpdateStatus: UpdateCheckResult | null = null;
  let updateCheckTimer: NodeJS.Timeout | null = null;

  let server: BatesServer | undefined;
  const runBackgroundUpdateCheck = (emitStdoutNotice: boolean): void => {
    void checkForUpdates({
      currentVersion: installedVersion,
      cachePath: updateCachePath,
    })
      .then((res) => {
        latestUpdateStatus = res;
        if (res.update_available) {
          server?.broadcastCustomEvent('update.available', res);
        }
        if (emitStdoutNotice && !values.quiet) {
          const notice = formatUpdateNotice(res);
          if (notice) {
            stdout(notice);
          }
        }
      })
      .catch(() => undefined);
  };

  const mcpHandler = registryEnabled
    ? undefined
    : createStatelessHttpMcpHandler(store, {
        onEvent: (event) => {
          server?.broadcastEvent(event);
        },
      });

  const shutdownController = new AbortController();
  const triggerShutdown = (): void => {
    shutdownController.abort();
  };
  const onExternalAbort = (): void => {
    triggerShutdown();
  };
  if (signal) {
    if (signal.aborted) {
      triggerShutdown();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const verifierEnvOptions = resolveVerifierOptionsFromEnv();
  server = createBatesServer({
    store,
    artifactsDir,
    host,
    port,
    allowNonLoopback,
    allowedHosts,
    allowedOrigins,
    trustProxy,
    requireAuthRead,
    bearerToken,
    version: installedVersion,
    getUpdateStatus: () => latestUpdateStatus,
    mcpHandler,
    mcpHandlerFactory: registryEnabled
      ? (projectStore, projectSseHub) =>
          createStatelessHttpMcpHandler(projectStore, {
            onEvent: (event) => {
              projectSseHub.broadcast(event);
            },
          })
      : undefined,
    staticDir,
    enableProjectRegistry: registryEnabled,
    defaultProjectId: registeredProject?.id,
    defaultProjectName: registeredProject?.name,
    defaultRepoPath: registeredProject?.repo_path,
    defaultDbPath: registeredProject?.db_path,
    pathMappings: verifierEnvOptions?.pathMappings,
    attestationSecret: verifierEnvOptions?.attestationSecret,
    remoteGit: verifierEnvOptions?.remoteGit,
    qrHost,
    onShutdown: triggerShutdown,
  });

  const hasExplicitRuntimeFile = Boolean(
    readBatesEnv('BATES_RUNTIME_FILE', 'BUREAUHAUS_RUNTIME_FILE')?.trim(),
  );
  const shouldTrackRuntime = process.env.VITEST !== 'true' || hasExplicitRuntimeFile;
  let runtimeWritten = false;

  try {
    const address = await server.start();
    const isWildcardBind = address.host === '0.0.0.0' || address.host === '::';
    const runtimeHost = isWildcardBind ? DEFAULT_SERVER_HOST : address.host;
    if (shouldTrackRuntime) {
      try {
        await writeServerRuntime({
          pid: process.pid,
          host: runtimeHost,
          port: address.port,
          db_path: dbPath,
          artifacts_dir: artifactsDir,
          ...(staticDir ? { static_dir: staticDir } : {}),
          cli_entry_path: resolveCliEntryPath(),
          version: installedVersion,
          ...(server.uiBuildId ? { ui_build_id: server.uiBuildId } : {}),
          started_at: new Date().toISOString(),
        });
        runtimeWritten = true;
      } catch {
        // Best-effort runtime tracking when filesystem is read-only
      }
    }
    if (!shouldSkipBackgroundUpdateNotice()) {
      runBackgroundUpdateCheck(true);
      updateCheckTimer = setInterval(() => {
        runBackgroundUpdateCheck(false);
      }, resolveUpdateCacheTtlMs());
      updateCheckTimer.unref();
    }
    if (!values.quiet) {
      stdout(`Bates server listening on ${address.url}`);
      if (isWildcardBind) {
        stdout(`  local: http://${DEFAULT_SERVER_HOST}:${String(address.port)}/`);
      }
      if (staticDir) {
        stdout(`  ui: ${address.url}/ (${staticDir})`);
      }
      stdout(`  mcp: ${address.url}/mcp`);
      stdout(`  events: ${address.url}/api/events`);
      stdout(`  token: ${server.getToken()}`);
      if (tailscaleInfo) {
        const handoff = server.mintQrHandoff({ host: tailscaleInfo.primaryHost });
        stdout(`  tailscale: http://${tailscaleInfo.primaryHost}:${String(address.port)}/`);
        stdout(`  tailscale_ipv4: ${tailscaleInfo.ipv4}`);
        stdout(`  allowed_hosts: ${tailscaleInfo.allowedHosts.join(',')}`);
        stdout(`  mobile_qr_url: ${handoff.url} (single-use, expires ${handoff.expires_at})`);
        stdout(renderQrTerminalText(handoff.url));
      }
    }

    await waitForShutdownSignal(shutdownController.signal);
    return 0;
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    if (updateCheckTimer !== null) {
      clearInterval(updateCheckTimer);
      updateCheckTimer = null;
    }
    await Promise.allSettled([server.stop(), store.close()]);
    if (runtimeWritten) {
      await removeServerRuntimeIfOwned(process.pid).catch(() => undefined);
    }
  }
}

/**
 * Resolves the database path for `bates mcp`, honoring an explicit `--db`,
 * otherwise walking upward from `--repo` (or `cwd`) and falling back to the
 * active registered project before defaulting to `.bates/bates.db`.
 */
export async function resolveMcpDbPath(
  cwd: string,
  explicitDb?: string,
  repoArg?: string,
): Promise<string> {
  if (explicitDb !== undefined) {
    if (explicitDb.trim().length === 0) {
      throw new Error('Option --db requires a non-empty path');
    }
    return path.resolve(cwd, explicitDb);
  }
  const searchBase = repoArg ? path.resolve(cwd, repoArg) : cwd;
  return resolveWorkspaceDbPath(searchBase);
}

async function runMcp(
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      db: { type: 'string' },
      repo: { type: 'string' },
      project: { type: 'string' },
      remote: { type: 'string' },
      token: { type: 'string' },
      'attestation-secret': { type: 'string' },
      'sync-policy': { type: 'boolean', default: false },
      'no-ui': { type: 'boolean', default: false },
      port: { type: 'string', default: String(DEFAULT_SERVER_PORT) },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for mcp: ${positionals.join(' ')}`);
  }

  const port = parsePort(values.port);
  const hasExplicitDb = args.some(
    (arg) => arg === '--db' || arg.startsWith('--db='),
  );
  const hasExplicitRepo = args.some(
    (arg) => arg === '--repo' || arg.startsWith('--repo='),
  );
  const hasExplicitProject = args.some(
    (arg) => arg === '--project' || arg.startsWith('--project='),
  );
  const hasExplicitRemote = args.some(
    (arg) => arg === '--remote' || arg.startsWith('--remote='),
  );
  const hasExplicitToken = args.some(
    (arg) => arg === '--token' || arg.startsWith('--token='),
  );
  const hasExplicitAttestationSecret = args.some(
    (arg) =>
      arg === '--attestation-secret' || arg.startsWith('--attestation-secret='),
  );

  if (hasExplicitDb && (!values.db || values.db.trim().length === 0)) {
    throw new Error('Option --db requires a non-empty path');
  }
  if (hasExplicitRepo && (!values.repo || values.repo.trim().length === 0)) {
    throw new Error('Option --repo requires a non-empty path');
  }
  if (hasExplicitProject && (!values.project || values.project.trim().length === 0)) {
    throw new Error('Option --project requires a non-empty project id');
  }
  if (hasExplicitRemote && (!values.remote || values.remote.trim().length === 0)) {
    throw new Error('Option --remote requires a non-empty http(s) URL');
  }
  if (hasExplicitToken && (!values.token || values.token.trim().length === 0)) {
    throw new Error('Option --token requires a non-empty bearer token');
  }
  if (
    hasExplicitAttestationSecret &&
    (!values['attestation-secret'] || values['attestation-secret'].trim().length === 0)
  ) {
    throw new Error('Option --attestation-secret requires a non-empty secret');
  }
  if (hasExplicitDb && hasExplicitRemote) {
    throw new Error('Cannot specify both --db and --remote');
  }
  if (!hasExplicitRemote && (values['sync-policy'] || hasExplicitAttestationSecret || hasExplicitToken)) {
    throw new Error('Options --token, --attestation-secret, and --sync-policy require --remote');
  }
  if (hasExplicitDb && hasExplicitProject) {
    throw new Error('Cannot specify both --db and --project');
  }

  if (hasExplicitRemote) {
    const remoteUrl = normalizeRemoteMcpUrl(values.remote!);
    const repoPath = values.repo ? path.resolve(cwd, values.repo) : undefined;
    const project = values.project?.trim() || undefined;
    const token =
      values.token?.trim() ||
      readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN')?.trim() ||
      undefined;
    const attestationSecret =
      values['attestation-secret']?.trim() ||
      readBatesEnv('BATES_ATTESTATION_SECRET', 'BUREAUHAUS_ATTESTATION_SECRET')?.trim() ||
      undefined;

    if (values['sync-policy']) {
      await syncRemotePolicyToLocalRepo({
        remoteUrl,
        repoPath: repoPath ?? cwd,
        token,
        project,
      });
    }

    const bridgeHandle = await startRemoteMcpStdioBridge({
      remoteUrl,
      token,
      repoPath,
      project,
      attestationSecret,
    });

    try {
      await waitForShutdownSignal(signal, (trigger) => {
        const prevOnClose = bridgeHandle.transport.onclose;
        bridgeHandle.transport.onclose = () => {
          prevOnClose?.();
          trigger();
        };
        return () => {
          if (prevOnClose) {
            bridgeHandle.transport.onclose = prevOnClose;
          } else {
            delete bridgeHandle.transport.onclose;
          }
        };
      });
      return 0;
    } finally {
      await bridgeHandle.close();
    }
  }

  const registryEnabled =
    readBatesEnv('BATES_NO_PROJECT_REGISTRY', 'BUREAUHAUS_NO_PROJECT_REGISTRY') !== '1';
  if (!registryEnabled && hasExplicitProject) {
    throw new Error('Option --project requires project registry to be enabled');
  }

  const autoSyncInstructions =
    process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test';

  let store: SqliteStore | undefined;
  let projectRouter: BatesMcpProjectRouter | undefined;
  let handle: Awaited<ReturnType<typeof startStdioMcpServer>>;

  if (hasExplicitDb || !registryEnabled) {
    const explicitDb = hasExplicitDb ? values.db : undefined;
    const dbPath = await resolveMcpDbPath(cwd, explicitDb, values.repo);
    const dbParent = path.dirname(dbPath);
    const dbParentName = path.basename(dbParent);
    const repoPath = values.repo
      ? path.resolve(cwd, values.repo)
      : dbParentName === '.bates' || dbParentName === '.bureauhaus'
        ? path.dirname(dbParent)
        : cwd;

    if (!values['no-ui']) {
      void ensureUiServerRunning({
        dbPath,
        port,
        staticDir: resolveAutoStaticDir(cwd),
        stateDir: resolveDefaultBatesStateDir(),
      });
    }

    const projectsRegistryPath = registryEnabled
      ? resolveProjectsRegistryPath()
      : undefined;
    let defaultProject: McpProjectIdentity | undefined;
    if (projectsRegistryPath !== undefined) {
      try {
        const registry = await loadProjectsRegistry(projectsRegistryPath);
        const matched = registry.projects.find(
          (entry) => path.resolve(entry.db_path) === dbPath,
        );
        if (matched) {
          defaultProject = {
            id: matched.id,
            name: matched.name,
            repo_path: matched.repo_path,
            db_path: matched.db_path,
          };
        }
      } catch {
        // Ignore unreadable registry when --db is explicitly specified
      }
    }

    store = openStore(dbPath);
    handle = await startStdioMcpServer(store, {
      repoPath,
      lockProject: true,
      defaultProject,
      projectsRegistryPath,
      workspaceRouting: false,
      autoSyncInstructions,
    });
  } else {
    const projectsRegistryPath = resolveProjectsRegistryPath();
    const registry = await loadProjectsRegistry(projectsRegistryPath);
    const explicitRepoPath = values.repo ? path.resolve(cwd, values.repo) : undefined;
    let defaultProject: McpProjectIdentity | undefined;
    let lockProject = false;
    let uiDbPath: string | undefined;

    if (hasExplicitProject) {
      const requestedId = values.project!.trim();
      const matched = registry.projects.find((entry) => entry.id === requestedId);
      if (!matched) {
        const available = registry.projects.map((entry) => entry.id).join(', ');
        throw new Error(
          registry.projects.length > 0
            ? `Project "${requestedId}" is not registered (available: ${available})`
            : `Project "${requestedId}" is not registered (no projects registered)`,
        );
      }
      defaultProject = {
        id: matched.id,
        name: matched.name,
        repo_path: matched.repo_path,
        db_path: matched.db_path,
      };
      lockProject = true;
      uiDbPath = matched.db_path;
    }

    projectRouter = createRegistryProjectRouter(undefined, {
      projectsRegistryPath,
      workspaceRouting: true,
      lockProject,
      defaultProject,
      repoPath: explicitRepoPath ?? defaultProject?.repo_path,
    });

    if (!hasExplicitProject && explicitRepoPath !== undefined) {
      const bound = await projectRouter.bindWorkspaceRoots?.([explicitRepoPath]);
      if (bound) {
        uiDbPath = bound.db_path;
      }
    } else if (!hasExplicitProject && registry.active_project_id !== null) {
      uiDbPath = registry.projects.find(
        (entry) => entry.id === registry.active_project_id,
      )?.db_path;
    }

    if (!values['no-ui']) {
      void ensureUiServerRunning({
        dbPath: uiDbPath,
        port,
        staticDir: resolveAutoStaticDir(cwd),
        stateDir: resolveDefaultBatesStateDir(),
      });
    }

    handle = await startStdioMcpServer(undefined, {
      projectRouter,
      projectsRegistryPath,
      workspaceRouting: true,
      lockProject: lockProject || explicitRepoPath !== undefined,
      defaultProject,
      repoPath: explicitRepoPath ?? defaultProject?.repo_path,
      autoSyncInstructions,
    });
  }

  try {
    await waitForShutdownSignal(signal, (trigger) => {
      const prevOnClose = handle.transport.onclose;
      handle.transport.onclose = () => {
        prevOnClose?.();
        trigger();
      };
      return () => {
        if (prevOnClose) {
          handle.transport.onclose = prevOnClose;
        } else {
          delete handle.transport.onclose;
        }
      };
    });
    return 0;
  } finally {
    await Promise.allSettled([
      handle.close(),
      projectRouter?.close?.() ?? Promise.resolve(),
      store?.close() ?? Promise.resolve(),
    ]);
  }
}

async function runExport(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      out: { type: 'string' },
      db: { type: 'string' },
      board: { type: 'boolean', default: false },
      kanvas: { type: 'boolean', default: false },
      html: { type: 'boolean', default: false },
      'artifacts-dir': { type: 'string' },
      artifacts: { type: 'string' },
      title: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : resolveProjectLocalPaths(cwd).dbPath;

  if (values.html && (values.board || values.kanvas)) {
    throw new Error('Cannot combine --html with --board or --kanvas');
  }

  if (values.html) {
    if (positionals.length > 1) {
      throw new Error(`Unexpected positional arguments for export: ${positionals.join(' ')}`);
    }
    if (values.out !== undefined && values.out.trim().length === 0) {
      throw new Error('Option --out requires a non-empty path');
    }
    if (values.out !== undefined && positionals.length > 0) {
      throw new Error('Specify either --out <path> or positional <path>, not both');
    }
    if (values['artifacts-dir'] !== undefined && values['artifacts-dir'].trim().length === 0) {
      throw new Error('Option --artifacts-dir requires a non-empty path');
    }
    if (values.artifacts !== undefined && values.artifacts.trim().length === 0) {
      throw new Error('Option --artifacts requires a non-empty path');
    }
    if (values.title !== undefined && values.title.trim().length === 0) {
      throw new Error('Option --title requires a non-empty title');
    }

    const rawArtifactsDir = values['artifacts-dir'] ?? values.artifacts;
    const artifactsDir = rawArtifactsDir
      ? path.resolve(cwd, rawArtifactsDir)
      : path.join(path.dirname(dbPath), 'artifacts');
    const outputPath = path.resolve(cwd, positionals[0] ?? values.out ?? 'bates-snapshot.html');
    const store = openStore(dbPath);
    try {
      const result = await exportHtmlSnapshotFile(store, outputPath, {
        artifactsDir,
        ...(values.title !== undefined ? { title: values.title.trim() } : {}),
      });
      if (values.json) {
        stdout(JSON.stringify(result, null, 2));
      } else {
        stdout(
          `Exported HTML snapshot (${String(result.task_count)} tasks, ${String(result.group_count)} groups, ${String(result.embedded_image_count)} images) to ${result.file_path}`,
        );
      }
      return 0;
    } finally {
      await store.close();
    }
  }

  if (values.board || values.kanvas) {
    if (positionals.length > 1) {
      throw new Error(`Unexpected positional arguments for export: ${positionals.join(' ')}`);
    }
    if (values.out !== undefined && values.out.trim().length === 0) {
      throw new Error('Option --out requires a non-empty path');
    }
    if (values.out !== undefined && positionals.length > 0) {
      throw new Error('Specify either --out <path> or positional <path>, not both');
    }

    const format = values.kanvas ? 'kanvas' : 'bates';
    const defaultName = format === 'kanvas' ? 'kanvas.json' : 'bates-board.json';
    const outputPath = path.resolve(cwd, positionals[0] ?? values.out ?? defaultName);
    const store = openStore(dbPath);
    try {
      const result = await exportBoardJsonFile(store, outputPath, { format });
      stdout(
        `Exported ${String(result.task_count)} tasks (${String(result.group_count)} groups) to ${result.file_path}`,
      );
      return 0;
    } finally {
      await store.close();
    }
  }

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for export: ${positionals.join(' ')}`);
  }
  if (!values.out || values.out.trim().length === 0) {
    throw new Error('Missing required option: --out <dir>');
  }

  const outDir = path.resolve(cwd, values.out);
  const store = openStore(dbPath);

  try {
    const result = await exportBoard(store, outDir);
    stdout(`Exported ${String(result.files_written.length)} files to ${result.output_dir}`);
    return 0;
  } finally {
    await store.close();
  }
}

async function runImport(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      'from-project-kanban': { type: 'string' },
      board: { type: 'boolean', default: false },
      kanvas: { type: 'boolean', default: false },
      db: { type: 'string' },
    },
  });

  const projectKanbanPath = values['from-project-kanban'];
  if (projectKanbanPath && (values.board || values.kanvas)) {
    throw new Error('Cannot combine --from-project-kanban with --board or --kanvas');
  }
  if (projectKanbanPath && positionals.length > 0) {
    throw new Error('Specify either <dir> or --from-project-kanban <board.json>, not both');
  }
  if (!projectKanbanPath && positionals.length !== 1) {
    throw new Error(
      'Usage: bates import <dir|board.json> [--board|--kanvas] | --from-project-kanban <board.json> [--db <path>]',
    );
  }

  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : resolveProjectLocalPaths(cwd).dbPath;
  const store = openStore(dbPath);

  try {
    let drifts: Array<{ rel_path: string; reason: string }>;
    const inputPath = positionals[0] ? path.resolve(cwd, positionals[0]) : undefined;
    const isBoardJson =
      !projectKanbanPath &&
      (values.board || values.kanvas || Boolean(inputPath?.toLowerCase().endsWith('.json')));

    if (isBoardJson && inputPath) {
      const result = await importBoardJsonFile(store, inputPath, LOCAL_OPERATOR_ACTOR);
      stdout(
        `Imported ${result.format} board JSON: ${String(result.imported_groups)} new/${String(result.updated_groups)} updated groups, ${String(result.imported_cards)} new/${String(result.updated_cards)} updated cards, ${String(result.imported_notes)} notes (${String(result.drifts.length)} drifts)`,
      );
      drifts = result.drifts;
    } else {
      const result = projectKanbanPath
        ? await migrateProjectKanban(
            store,
            path.resolve(cwd, projectKanbanPath),
            LOCAL_OPERATOR_ACTOR,
          )
        : await importBoard(store, inputPath!, LOCAL_OPERATOR_ACTOR);

      stdout(
        `Imported ${String(result.imported_cards)} cards, ${String(result.imported_decisions)} decisions, ${String(result.imported_releases)} releases, ${String(result.imported_departments)} departments (${String(result.drifts.length)} drifts)`,
      );
      drifts = result.drifts;
    }

    for (const drift of drifts) {
      stdout(`  drift: ${drift.rel_path} (${drift.reason})`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

function compilePolicyPreviewSafe(
  activeDecisions: ReadonlyArray<Decision>,
  boardName: string | undefined,
  style: InstructionCompressionStyle,
): { compiled: CompiledPolicyBundle; overBudget: boolean } {
  try {
    const compiled = compilePolicyFiles(activeDecisions, {
      boardName,
      compressionStyle: style,
    });
    return {
      compiled,
      overBudget: compiled.bytesUsed > compiled.budgetBytes,
    };
  } catch (error) {
    if (isBatesError(error) && error.code === 'POLICY_DENIED') {
      const compiled = compilePolicyFiles(activeDecisions, {
        boardName,
        compressionStyle: style,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      return {
        compiled: {
          ...compiled,
          budgetBytes: DEFAULT_CODEX_BUDGET_BYTES,
        },
        overBudget: compiled.bytesUsed > DEFAULT_CODEX_BUDGET_BYTES,
      };
    }
    throw error;
  }
}

async function resolvePolicyPreviewDbPath(
  args: string[],
  cwd: string,
  explicitDb: string | undefined,
  explicitProject: string | undefined,
  repoArg: string,
): Promise<string> {
  const hasExplicitDb = args.some((arg) => arg === '--db' || arg.startsWith('--db='));
  const hasExplicitProject = args.some(
    (arg) => arg === '--project' || arg.startsWith('--project='),
  );

  if (hasExplicitDb && (!explicitDb || explicitDb.trim().length === 0)) {
    throw new Error('Option --db requires a non-empty path');
  }
  if (hasExplicitProject && (!explicitProject || explicitProject.trim().length === 0)) {
    throw new Error('Option --project requires a non-empty project id');
  }
  if (hasExplicitDb && hasExplicitProject) {
    throw new Error('Cannot specify both --db and --project');
  }

  if (hasExplicitProject) {
    const registry = await loadProjectsRegistry(resolveProjectsRegistryPath());
    const requestedId = explicitProject!.trim();
    const matched = registry.projects.find((entry) => entry.id === requestedId);
    if (!matched) {
      const available = registry.projects.map((entry) => entry.id).join(', ');
      throw new Error(
        registry.projects.length > 0
          ? `Project "${requestedId}" is not registered (available: ${available})`
          : `Project "${requestedId}" is not registered (no projects registered)`,
      );
    }
    return matched.db_path;
  }

  if (hasExplicitDb) {
    return path.resolve(cwd, explicitDb!);
  }

  return resolveWorkspaceDbPath(path.resolve(cwd, repoArg));
}

async function runPolicyPreview(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      style: { type: 'string' },
      db: { type: 'string' },
      project: { type: 'string' },
      repo: { type: 'string', default: '.' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for policy preview: ${positionals.join(' ')}`,
    );
  }

  let explicitStyle: InstructionCompressionStyle | undefined;
  if (values.style !== undefined) {
    const normalized = values.style.trim().toLowerCase();
    if (!(INSTRUCTION_COMPRESSION_STYLES as readonly string[]).includes(normalized)) {
      throw new Error(
        `Invalid compression style "${values.style}". Expected one of: ${INSTRUCTION_COMPRESSION_STYLES.join(', ')}`,
      );
    }
    explicitStyle = normalized as InstructionCompressionStyle;
  }

  const dbPath = await resolvePolicyPreviewDbPath(
    args,
    cwd,
    values.db,
    values.project,
    values.repo,
  );
  const store = openStore(dbPath);

  try {
    const [meta, activeDecisions] = await Promise.all([
      store.getBoardMeta(),
      store.listDecisions({ status: 'active' }),
    ]);

    const activeStyle = resolveInstructionCompressionStyle(activeDecisions);
    const selectedStyle = explicitStyle ?? activeStyle;
    const { compiled, overBudget } = compilePolicyPreviewSafe(
      activeDecisions,
      meta?.name,
      selectedStyle,
    );
    const agentsMetrics = compiled.compression.byFile['AGENTS.md'];
    const agentsMd = compiled.files['AGENTS.md'];
    const harnessContractMd = compileHarnessContractMarkdown(activeDecisions, {
      compressionStyle: selectedStyle,
    });

    const comparisons = INSTRUCTION_COMPRESSION_STYLES.map((styleOption) => {
      const entry = compilePolicyPreviewSafe(activeDecisions, meta?.name, styleOption);
      const entryMetrics = entry.compiled.compression.byFile['AGENTS.md'];
      return {
        style: styleOption,
        raw_bytes: entryMetrics.rawBytes,
        compressed_bytes: entryMetrics.compressedBytes,
        saved_bytes: entryMetrics.savedBytes,
        estimated_raw_tokens: entryMetrics.estimatedRawTokens,
        estimated_compressed_tokens: entryMetrics.estimatedCompressedTokens,
        saved_tokens: entryMetrics.savedTokens,
        savings_percent: entryMetrics.savingsPercent,
        bytes_used: entry.compiled.bytesUsed,
        budget_bytes: entry.compiled.budgetBytes,
        over_budget: entry.overBudget,
      };
    });

    if (values.json) {
      stdout(
        JSON.stringify(
          {
            style: selectedStyle,
            active_style: activeStyle,
            raw_bytes: agentsMetrics.rawBytes,
            compressed_bytes: agentsMetrics.compressedBytes,
            saved_bytes: agentsMetrics.savedBytes,
            estimated_raw_tokens: agentsMetrics.estimatedRawTokens,
            estimated_compressed_tokens: agentsMetrics.estimatedCompressedTokens,
            saved_tokens: agentsMetrics.savedTokens,
            savings_percent: agentsMetrics.savingsPercent,
            bytes_used: compiled.bytesUsed,
            budget_bytes: compiled.budgetBytes,
            over_budget: overBudget,
            decision_count: activeDecisions.length,
            agents_md: agentsMd,
            harness_contract_md: harnessContractMd,
            comparisons,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    stdout(`Policy preview (style: ${selectedStyle}, active: ${activeStyle})`);
    stdout(`raw_bytes: ${String(agentsMetrics.rawBytes)}`);
    stdout(`compressed_bytes: ${String(agentsMetrics.compressedBytes)}`);
    stdout(`saved_bytes: ${String(agentsMetrics.savedBytes)}`);
    stdout(`estimated_raw_tokens: ${String(agentsMetrics.estimatedRawTokens)}`);
    stdout(
      `estimated_compressed_tokens: ${String(agentsMetrics.estimatedCompressedTokens)}`,
    );
    stdout(`saved_tokens: ${String(agentsMetrics.savedTokens)}`);
    stdout(`savings_percent: ${String(agentsMetrics.savingsPercent)}%`);
    stdout(
      `Codex budget: ${String(compiled.bytesUsed)} / ${String(compiled.budgetBytes)} bytes${overBudget ? ' (OVER BUDGET)' : ''}`,
    );
    stdout(
      `Harness contract: ${String(Buffer.byteLength(harnessContractMd, 'utf8'))} bytes`,
    );
    stdout('');
    stdout('--- AGENTS.md ---');
    stdout(agentsMd.trimEnd());
    return 0;
  } finally {
    await store.close();
  }
}

async function runPolicy(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
  stderr: (line: string) => void,
): Promise<number> {
  const [subcommand, ...rest] = args;
  if (subcommand === 'preview') {
    return runPolicyPreview(rest, cwd, stdout);
  }
  if (subcommand !== 'check' && subcommand !== 'write') {
    throw new Error(
      'Usage: bates policy <check|write|preview> [--repo <dir>] [--db <path>] [--project <id>] [--style <off|caveman|ponytail|both>] [--json]',
    );
  }

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: true,
    options: {
      repo: { type: 'string', default: '.' },
      db: { type: 'string' },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for policy ${subcommand}: ${positionals.join(' ')}`,
    );
  }

  const repoDir = path.resolve(cwd, values.repo);
  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : resolveProjectLocalPaths(repoDir).dbPath;
  const store = openStore(dbPath);

  try {
    const result = await reconcilePolicyFiles(store, repoDir, LOCAL_OPERATOR_ACTOR, {
      mode: subcommand,
    });

    if (result.clean) {
      if (subcommand === 'check') {
        stdout(
          `Policy check passed (${String(result.bytesUsed)}/${String(result.budgetBytes)} bytes)`,
        );
      } else {
        stdout(
          `Reconciled policy files (${String(result.writtenFiles.length)} written, ${String(result.bytesUsed)}/${String(result.budgetBytes)} bytes)`,
        );
        for (const file of result.writtenFiles) {
          stdout(`  wrote: ${file}`);
        }
      }
      return 0;
    }

    stderr(
      `Policy ${subcommand} failed with ${String(result.drifts.length)} drift(s) (${String(result.bytesUsed)}/${String(result.budgetBytes)} bytes)`,
    );
    for (const drift of result.drifts) {
      const decisionSuffix = drift.decisionId ? ` (decision: ${drift.decisionId})` : '';
      stderr(`  drift: ${drift.relPath} [${drift.reason}]${decisionSuffix}`);
    }
    return 1;
  } finally {
    await store.close();
  }
}

async function runStatus(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      db: { type: 'string' },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for status: ${positionals.join(' ')}`);
  }

  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : resolveProjectLocalPaths(cwd).dbPath;
  const store = openStore(dbPath);

  try {
    const [meta, snapshot, activeLeases] = await Promise.all([
      store.getBoardMeta(),
      store.getBoardSnapshot({ include_done: true }),
      store.listLeases({ status: 'active' }),
    ]);

    const c = snapshot.counts;
    stdout(
      `Board: ${meta?.name ?? 'Bates'} (seq: ${String(snapshot.latest_event_seq)}, ready: ${String(snapshot.ready_count)})`,
    );
    stdout(
      `Columns: backlog=${String(c.backlog)} ready=${String(c.ready)} in_progress=${String(c.in_progress)} review=${String(c.review)} blocked=${String(c.blocked)} done=${String(c.done)} archived=${String(c.archived)}`,
    );
    stdout(`Active leases: ${String(activeLeases.length)}`);
    for (const lease of activeLeases) {
      stdout(
        `  - ${lease.card_id} -> ${lease.agent_id} (token=${String(lease.lease_token)}, expires=${lease.lease_expires_at})`,
      );
    }
    if (!shouldSkipBackgroundUpdateNotice()) {
      const updateCachePath = resolveGlobalUpdateCachePath();
      const updateResult = await checkForUpdates({
        currentVersion: resolveInstalledVersion(BATES_CORE_VERSION),
        cachePath: updateCachePath,
        timeoutMs: 1_500,
      }).catch(() => null);
      const notice = updateResult ? formatUpdateNotice(updateResult) : null;
      if (notice) {
        stdout(notice);
      }
    }
    return 0;
  } finally {
    await store.close();
  }
}

async function runConfig(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      'server-url': { type: 'string' },
      token: { type: 'string' },
      db: { type: 'string' },
      repo: { type: 'string' },
      project: { type: 'string' },
      bridge: { type: 'boolean', default: false },
      'sync-policy': { type: 'boolean', default: false },
      'attestation-secret': { type: 'string' },
      write: { type: 'boolean', default: false },
      out: { type: 'string' },
      name: { type: 'string' },
      'use-node': { type: 'boolean', default: false },
      'cli-entry': { type: 'string' },
    },
  });

  if (positionals.length !== 1) {
    throw new Error(
      `Usage: bates config <${SUPPORTED_CLIENTS.join('|')}> [--write] [--out <path>] [--name <server>] [--use-node] [--cli-entry <path>] [--server-url <url>] [--bridge] [--project <id>] [--sync-policy] [--attestation-secret <secret>] [--token <token>] [--db <path>] [--repo <dir>]`,
    );
  }

  const parsedClient = SupportedClientSchema.safeParse(positionals[0]);
  if (!parsedClient.success) {
    throw new Error(
      `Unsupported client "${positionals[0] ?? ''}": expected one of ${SUPPORTED_CLIENTS.join(', ')}`,
    );
  }

  if (values.out !== undefined && !values.write) {
    throw new Error('Option --out requires --write');
  }
  if (values.out !== undefined && values.out.trim().length === 0) {
    throw new Error('Option --out requires a non-empty path');
  }
  if (values['cli-entry'] !== undefined && values['cli-entry'].trim().length === 0) {
    throw new Error('Option --cli-entry requires a non-empty path');
  }
  if (values.bridge && (!values['server-url'] || values['server-url'].trim().length === 0)) {
    throw new Error('Option --bridge requires --server-url');
  }
  if (values.bridge && values.db !== undefined) {
    throw new Error('Cannot specify both --db and --bridge');
  }
  if ((values['sync-policy'] || values['attestation-secret'] !== undefined) && !values.bridge) {
    throw new Error('Options --sync-policy and --attestation-secret require --bridge');
  }

  const cliEntryPath =
    values['cli-entry'] !== undefined
      ? path.resolve(cwd, values['cli-entry'].trim())
      : values['use-node']
        ? resolveCliEntryPath()
        : undefined;

  if (values.write) {
    const result = await writeClientMcpConfig(parsedClient.data, {
      serverUrl: values['server-url'],
      bearerToken: values.token,
      dbPath: values.db,
      repoPath: values.repo,
      project: values.project,
      bridge: values.bridge,
      syncPolicy: values['sync-policy'],
      attestationSecret: values['attestation-secret'],
      cliEntryPath,
      serverName: values.name,
      targetPath:
        values.out !== undefined ? path.resolve(cwd, values.out.trim()) : undefined,
    });
    stdout(
      `${result.merged ? 'Updated' : 'Created'} ${parsedClient.data} MCP config at ${result.path} (server: ${result.serverName})`,
    );
    return 0;
  }

  const output = generateClientMcpConfig(parsedClient.data, {
    serverUrl: values['server-url'],
    bearerToken: values.token,
    dbPath: values.db,
    repoPath: values.repo,
    project: values.project,
    bridge: values.bridge,
    syncPolicy: values['sync-policy'],
    attestationSecret: values['attestation-secret'],
    cliEntryPath,
    serverName: values.name,
  });
  stdout(output.trimEnd());
  return 0;
}

async function runUpdateCommand(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
  stderr: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      check: { type: 'boolean', default: false },
      'no-link': { type: 'boolean', default: false },
      'no-restart': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for update: ${positionals.join(' ')}`);
  }

  const result = await runSelfUpdate({
    checkOnly: values.check,
    noLink: values['no-link'],
    noRestart: values['no-restart'],
    cwd: resolveUpdateRepoCwd(cwd),
    currentVersion: resolveInstalledVersion(BATES_CORE_VERSION),
    cachePath: resolveGlobalUpdateCachePath(),
    stdout: values.json ? () => undefined : stdout,
    stderr: values.json ? () => undefined : stderr,
  });
  if (values.json) {
    stdout(JSON.stringify(result, null, 2));
  }
  return result.exitCode;
}

async function runWorkers(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const [subcommand, ...rest] = args;
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    stdout(
      [
        'Usage:',
        '  b8s workers list [--db <path>] [--project <id>] [--json]',
        '  b8s workers set <department|all> <limit|unlimited> [--db <path>] [--project <id>] [--json]',
      ].join('\n'),
    );
    return 0;
  }

  if (subcommand !== 'list' && subcommand !== 'set') {
    throw new Error(
      `Unknown workers subcommand "${subcommand}". Expected "list" or "set".`,
    );
  }

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: true,
    options: {
      db: { type: 'string' },
      project: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  const dbPath = await resolvePolicyPreviewDbPath(
    rest,
    cwd,
    values.db,
    values.project,
    '.',
  );

  const formatLimit = (limit: number): string =>
    limit === 0 ? 'unlimited' : String(limit);

  if (subcommand === 'list') {
    if (positionals.length > 0) {
      throw new Error(
        `Unexpected positional arguments for workers list: ${positionals.join(' ')}`,
      );
    }
    const store = openStore(dbPath);
    try {
      const departments = await computeDepartmentCapacities(store);
      if (values.json) {
        stdout(JSON.stringify({ departments }, null, 2));
      } else if (departments.length === 0) {
        stdout('No departments configured.');
      } else {
        for (const dept of departments) {
          stdout(
            `${dept.id} (${dept.name}): active=${String(dept.active_count)} limit=${formatLimit(dept.wip_limit)} at_capacity=${dept.at_capacity ? 'yes' : 'no'}`,
          );
        }
      }
      return 0;
    } finally {
      await store.close();
    }
  }

  if (positionals.length !== 2) {
    throw new Error(
      'Usage: b8s workers set <department|all> <limit|unlimited> [--db <path>] [--project <id>] [--json]',
    );
  }
  const target = positionals[0]!.trim();
  const rawLimit = positionals[1]!.trim();
  if (target.length === 0) {
    throw new Error('Department target must be a non-empty string or "all"');
  }
  const normalizedLimit = rawLimit.toLowerCase();
  let limit: number;
  if (normalizedLimit === 'unlimited') {
    limit = 0;
  } else if (/^\d+$/.test(normalizedLimit)) {
    const parsed = Number(normalizedLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`Invalid worker limit "${rawLimit}"`);
    }
    limit = parsed;
  } else {
    throw new Error(
      `Invalid worker limit "${rawLimit}": expected a non-negative integer (0 = unlimited) or "unlimited"`,
    );
  }

  const store = openStore(dbPath);
  try {
    if (target.toLowerCase() === 'all') {
      const existing = await store.listDepartments();
      for (const dept of existing) {
        await upsertDepartmentLimit(store, dept.id, limit, LOCAL_OPERATOR_ACTOR);
      }
      const departments = await computeDepartmentCapacities(store);
      if (values.json) {
        stdout(
          JSON.stringify(
            {
              updated_count: existing.length,
              wip_limit: limit,
              departments,
            },
            null,
            2,
          ),
        );
      } else if (existing.length === 0) {
        stdout('No departments configured.');
      } else {
        stdout(
          `Updated ${String(existing.length)} department(s) to limit=${formatLimit(limit)}.`,
        );
        for (const dept of departments) {
          stdout(
            `  ${dept.id} (${dept.name}): active=${String(dept.active_count)} limit=${formatLimit(dept.wip_limit)} at_capacity=${dept.at_capacity ? 'yes' : 'no'}`,
          );
        }
      }
      return 0;
    }

    await upsertDepartmentLimit(store, target, limit, LOCAL_OPERATOR_ACTOR);
    const departments = await computeDepartmentCapacities(store);
    const department = departments.find((d) => d.id === target);
    if (values.json) {
      stdout(JSON.stringify({ department, departments }, null, 2));
    } else if (department) {
      stdout(
        `Updated ${department.id} (${department.name}): active=${String(department.active_count)} limit=${formatLimit(department.wip_limit)} at_capacity=${department.at_capacity ? 'yes' : 'no'}`,
      );
    }
    return 0;
  } finally {
    await store.close();
  }
}

async function runToken(
  args: string[],
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      rotate: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for token: ${positionals.join(' ')}`);
  }

  const tokenDir = resolveGlobalAuthTokenDir();
  const tokenPath = path.join(tokenDir, 'auth-token');
  const envToken = readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN')?.trim();

  let token: string;
  let source: 'env' | 'file';
  if (values.rotate) {
    token = await rotateAuthToken(tokenDir);
    source = 'file';
  } else if (envToken && envToken.length > 0) {
    token = envToken;
    source = 'env';
  } else {
    token = await loadOrCreateAuthToken(tokenDir);
    source = 'file';
  }

  if (values.json) {
    stdout(
      JSON.stringify(
        {
          token,
          source,
          rotated: values.rotate,
          token_path: tokenPath,
        },
        null,
        2,
      ),
    );
  } else {
    stdout(token);
  }
  return 0;
}

/**
 * Executes the Bates CLI without touching process-global exit hooks.
 */
export async function runCli(argv: string[], io: CliIo = {}): Promise<number> {
  const cwd = io.cwd ?? process.cwd();
  const stdout = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));

  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    stdout(HELP_TEXT);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    stdout(BATES_CLI_VERSION);
    return 0;
  }

  try {
    switch (command) {
      case 'init':
        return await runInit(rest, cwd, stdout);
      case 'serve':
        return await runServe(rest, cwd, stdout, io.signal, io.tailscaleDiscover);
      case 'mcp':
        return await runMcp(rest, cwd, io.signal);
      case 'export':
        return await runExport(rest, cwd, stdout);
      case 'import':
        return await runImport(rest, cwd, stdout);
      case 'policy':
        return await runPolicy(rest, cwd, stdout, stderr);
      case 'status':
        return await runStatus(rest, cwd, stdout);
      case 'workers':
      case 'dept':
        return await runWorkers(rest, cwd, stdout);
      case 'config':
        return await runConfig(rest, cwd, stdout);
      case 'projects':
        return await runProjectsCommand(rest, cwd, stdout);
      case 'token':
        return await runToken(rest, stdout);
      case 'service':
        return await runServiceCommand(rest, {
          cwd,
          stdout,
          stderr,
          cliEntryPath: resolveCliEntryPath(),
          staticDir: resolveAutoStaticDir(cwd),
          tailscaleDiscover: io.tailscaleDiscover,
        });
      case 'skills':
        return await runSkills(rest, cwd, stdout);
      case 'update':
        return await runUpdateCommand(rest, cwd, stdout, stderr);
      case 'add-group':
        return await runAddGroup(rest, { cwd, stdout, stdin: io.stdin });
      case 'propose':
        return await runPropose(rest, { cwd, stdout, stdin: io.stdin });
      case 'batch':
        return await runBatch(rest, { cwd, stdout, stdin: io.stdin });
      case 'edit':
        return await runEdit(rest, { cwd, stdout, stdin: io.stdin });
      case 'withdraw':
        return await runWithdraw(rest, { cwd, stdout, stdin: io.stdin });
      case 'depend':
        return await runDepend('depend', rest, { cwd, stdout, stdin: io.stdin });
      case 'undepend':
        return await runDepend('undepend', rest, { cwd, stdout, stdin: io.stdin });
      case 'start':
        return await runStart(rest, { cwd, stdout, stdin: io.stdin });
      case 'pause':
        return await runPause(rest, { cwd, stdout, stdin: io.stdin });
      case 'finish':
        return await runFinish(rest, { cwd, stdout, stdin: io.stdin });
      case 'ask':
        return await runAsk(rest, { cwd, stdout, stdin: io.stdin });
      case 'note':
        return await runNote(rest, { cwd, stdout, stdin: io.stdin });
      case 'attach':
        return await runAttach(rest, { cwd, stdout, stdin: io.stdin });
      case 'close':
        return await runClose(rest, { cwd, stdout, stdin: io.stdin });
      default:
        stderr(`Unknown command: ${command}`);
        stderr(HELP_TEXT);
        return 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`Error: ${message}`);
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const entryReal = fsSync.realpathSync(entry);
    const selfReal = fsSync.realpathSync(fileURLToPath(import.meta.url));
    return entryReal === selfReal;
  } catch {
    return pathToFileURL(path.resolve(entry)).href === import.meta.url;
  }
}

if (isMainModule()) {
  void runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Error: ${message}\n`);
      process.exitCode = 1;
    },
  );
}
