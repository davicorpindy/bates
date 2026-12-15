import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function validateHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid serverUrl "${rawUrl}": expected a valid http(s) URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid serverUrl "${rawUrl}": protocol must be http: or https:`,
    );
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = trimmedPath === '' ? '/mcp' : trimmedPath;
  return parsed.toString();
}

function buildStdioArgs(
  cliEntryPath: string | undefined,
  dbPath: string | undefined,
  repoPath: string | undefined,
): string[] {
  const args: string[] = [];
  if (cliEntryPath !== undefined) {
    args.push(cliEntryPath);
  }
  args.push('mcp');
  if (dbPath !== undefined) {
    args.push('--db', dbPath);
  }
  if (repoPath !== undefined) {
    args.push('--repo', repoPath);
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
  cliEntryPath: string | undefined,
  dbPath: string | undefined,
  repoPath: string | undefined,
  platform: string,
  nodeExecPath: string,
): TomlTable {
  if (explicitCommand !== undefined) {
    return {
      command: explicitCommand,
      args: buildStdioArgs(undefined, dbPath, repoPath),
    };
  }

  // Windows MCP clients fail to spawn bare `.cmd` shims without a shell, so
  // always invoke the Node binary directly with an explicit JS entrypoint.
  if (platform === 'win32') {
    const resolvedEntry = cliEntryPath ?? resolveDefaultCliEntryPath();
    return {
      command: nodeExecPath,
      args: buildStdioArgs(resolvedEntry, dbPath, repoPath),
    };
  }

  if (cliEntryPath !== undefined) {
    return {
      command: 'node',
      args: buildStdioArgs(cliEntryPath, dbPath, repoPath),
    };
  }

  return {
    command: 'bureauhaus',
    args: buildStdioArgs(undefined, dbPath, repoPath),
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
    rawServerUrl !== undefined ? validateHttpUrl(rawServerUrl) : undefined;
  const bearerToken = normalizeOptional(options.bearerToken);
  const explicitDbPath = normalizeOptional(options.dbPath);
  const repoPath = normalizeOptional(options.repoPath);
  const explicitCommand = normalizeOptional(options.command);
  const cliEntryPath = normalizeOptional(options.cliEntryPath);
  const platform = normalizeOptional(options.platform) ?? process.platform;
  const nodeExecPath = normalizeOptional(options.nodeExecPath) ?? process.execPath;
  const headers = buildBearerHeaders(bearerToken);

  if (serverUrl === undefined) {
    return buildStdioEntry(
      explicitCommand,
      cliEntryPath,
      explicitDbPath,
      repoPath,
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
