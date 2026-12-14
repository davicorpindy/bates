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
  return rawUrl;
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

function buildStdioEntry(
  explicitCommand: string | undefined,
  cliEntryPath: string | undefined,
  dbPath: string | undefined,
  repoPath: string | undefined,
): TomlTable {
  const useCliEntry = explicitCommand === undefined && cliEntryPath !== undefined;
  const command = useCliEntry ? 'node' : (explicitCommand ?? 'bureauhaus');
  return {
    command,
    args: buildStdioArgs(useCliEntry ? cliEntryPath : undefined, dbPath, repoPath),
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
  const headers = buildBearerHeaders(bearerToken);

  if (serverUrl === undefined) {
    return buildStdioEntry(explicitCommand, cliEntryPath, explicitDbPath, repoPath);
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
