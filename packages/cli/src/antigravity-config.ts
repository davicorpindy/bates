import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRemoteMcpUrl } from '@bureauhaus/mcp';
import { stringify as stringifyToml, type TomlTable } from 'smol-toml';
import { z } from 'zod';

export const SUPPORTED_CLIENTS = ['antigravity', 'claude', 'codex', 'gemini'] as const;

export type SupportedClient = (typeof SUPPORTED_CLIENTS)[number];

export const SupportedClientSchema = z.enum(SUPPORTED_CLIENTS);

export interface ClientMcpConfigOptions {
  serverUrl?: string | undefined;
  bearerToken?: string | undefined;
  dbPath?: string | undefined;
  repoPath?: string | undefined;
  project?: string | undefined;
  bridge?: boolean | undefined;
  syncPolicy?: boolean | undefined;
  attestationSecret?: string | undefined;
  command?: string | undefined;
  cliEntryPath?: string | undefined;
  serverName?: string | undefined;
  platform?: NodeJS.Platform | string | undefined;
  nodeExecPath?: string | undefined;
}

const DEFAULT_SERVER_NAME = 'bureauhaus';
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves the MCP server entry name, defaulting to `'bureauhaus'`.
 */
export function resolveServerName(serverName: string | undefined): string {
  const resolved = normalizeOptional(serverName) ?? DEFAULT_SERVER_NAME;
  if (UNSAFE_OBJECT_KEYS.has(resolved)) {
    throw new Error(`Invalid serverName "${resolved}"`);
  }
  return resolved;
}

interface StdioArgsOptions {
  cliEntryPath?: string | undefined;
  dbPath?: string | undefined;
  repoPath?: string | undefined;
  project?: string | undefined;
  remoteUrl?: string | undefined;
  bearerToken?: string | undefined;
  syncPolicy?: boolean | undefined;
  attestationSecret?: string | undefined;
}

function buildStdioArgs(options: StdioArgsOptions): string[] {
  const args: string[] = [];
  if (options.cliEntryPath !== undefined) {
    args.push(options.cliEntryPath);
  }
  args.push('mcp');
  if (options.remoteUrl !== undefined) {
    args.push('--remote', options.remoteUrl);
  } else if (options.dbPath !== undefined) {
    args.push('--db', options.dbPath);
  }
  if (options.repoPath !== undefined) {
    args.push('--repo', options.repoPath);
  }
  if (options.project !== undefined) {
    args.push('--project', options.project);
  }
  if (options.remoteUrl !== undefined) {
    if (options.bearerToken !== undefined) {
      args.push('--token', options.bearerToken);
    }
    if (options.syncPolicy === true) {
      args.push('--sync-policy');
    }
    if (options.attestationSecret !== undefined) {
      args.push('--attestation-secret', options.attestationSecret);
    }
  }
  return args;
}

function buildBearerHeaders(
  bearerToken: string | undefined,
): Record<string, string> | undefined {
  if (bearerToken === undefined) {
    return undefined;
  }
  return {
    Authorization: `Bearer ${bearerToken}`,
  };
}

function resolveDefaultCliEntryPath(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const sibling = path.join(selfDir, 'index.js');
  if (fsSync.existsSync(sibling)) {
    return sibling;
  }
  return path.resolve(selfDir, '..', 'dist', 'index.js');
}

function buildStdioEntry(
  explicitCommand: string | undefined,
  stdioOptions: StdioArgsOptions,
  platform: string,
  nodeExecPath: string,
): TomlTable {
  if (explicitCommand !== undefined) {
    return {
      command: explicitCommand,
      args: buildStdioArgs({ ...stdioOptions, cliEntryPath: undefined }),
    };
  }

  // Windows MCP clients fail to spawn bare `.cmd` shims without a shell, so
  // always invoke the Node binary directly with an explicit JS entrypoint.
  if (platform === 'win32') {
    const resolvedEntry = stdioOptions.cliEntryPath ?? resolveDefaultCliEntryPath();
    return {
      command: nodeExecPath,
      args: buildStdioArgs({ ...stdioOptions, cliEntryPath: resolvedEntry }),
    };
  }

  if (stdioOptions.cliEntryPath !== undefined) {
    return {
      command: 'node',
      args: buildStdioArgs(stdioOptions),
    };
  }

  return {
    command: 'bureauhaus',
    args: buildStdioArgs({ ...stdioOptions, cliEntryPath: undefined }),
  };
}

/**
 * Builds the client-specific MCP server entry object for JSON or Codex TOML config.
 */
export function buildClientMcpServerEntry(
  client: SupportedClient,
  options: ClientMcpConfigOptions = {},
): TomlTable {
  const parsedClient = SupportedClientSchema.parse(client);
  const rawServerUrl = normalizeOptional(options.serverUrl);
  const serverUrl =
    rawServerUrl !== undefined ? normalizeRemoteMcpUrl(rawServerUrl) : undefined;
  const bearerToken = normalizeOptional(options.bearerToken);
  const explicitDbPath = normalizeOptional(options.dbPath);
  const repoPath = normalizeOptional(options.repoPath);
  const project = normalizeOptional(options.project);
  const bridge = options.bridge === true;
  const syncPolicy = options.syncPolicy === true;
  const attestationSecret = normalizeOptional(options.attestationSecret);
  const explicitCommand = normalizeOptional(options.command);
  const cliEntryPath = normalizeOptional(options.cliEntryPath);
  const platform = normalizeOptional(options.platform) ?? process.platform;
  const nodeExecPath = normalizeOptional(options.nodeExecPath) ?? process.execPath;
  const headers = buildBearerHeaders(bearerToken);

  if (bridge && serverUrl === undefined) {
    throw new Error('Option --bridge requires --server-url');
  }
  if (bridge && explicitDbPath !== undefined) {
    throw new Error('Cannot specify --db with --bridge');
  }

  if (serverUrl === undefined || bridge) {
    return buildStdioEntry(
      explicitCommand,
      {
        cliEntryPath,
        dbPath: explicitDbPath,
        repoPath,
        project,
        remoteUrl: bridge ? serverUrl : undefined,
        bearerToken,
        syncPolicy,
        attestationSecret,
      },
      platform,
      nodeExecPath,
    );
  }

  switch (parsedClient) {
    case 'antigravity':
      return {
        serverUrl,
        ...(headers !== undefined ? { headers } : {}),
      };

    case 'claude':
      return {
        type: 'http',
        url: serverUrl,
        ...(headers !== undefined ? { headers } : {}),
      };

    case 'gemini':
      return {
        httpUrl: serverUrl,
        ...(headers !== undefined ? { headers } : {}),
      };

    case 'codex':
      return {
        url: serverUrl,
        ...(bearerToken !== undefined
          ? { http_headers: { Authorization: `Bearer ${bearerToken}` } }
          : { bearer_token_env_var: 'BUREAUHAUS_TOKEN' }),
      };

    default: {
      const exhaustive: never = parsedClient;
      throw new Error(`Unsupported client: ${String(exhaustive)}`);
    }
  }
}

/**
 * Generates deterministic MCP client configuration (JSON or TOML) for
 * Antigravity, Claude Code, Codex, and Gemini CLI.
 */
export function generateClientMcpConfig(
  client: SupportedClient,
  options: ClientMcpConfigOptions = {},
): string {
  const parsedClient = SupportedClientSchema.parse(client);
  const serverName = resolveServerName(options.serverName);
  const entry = buildClientMcpServerEntry(parsedClient, options);

  if (parsedClient === 'codex') {
    const toml = stringifyToml({
      mcp_servers: {
        [serverName]: entry,
      },
    });
    return toml.endsWith('\n') ? toml : `${toml}\n`;
  }

  return `${JSON.stringify({ mcpServers: { [serverName]: entry } }, null, 2)}\n`;
}
