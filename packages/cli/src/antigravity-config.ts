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
}

const DEFAULT_SERVER_URL = 'http://127.0.0.1:8767/mcp';
const DEFAULT_DB_PATH = '.bureauhaus/bureauhaus.db';

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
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

function buildStdioArgs(dbPath: string, repoPath: string | undefined): string[] {
  const args = ['mcp', '--db', dbPath];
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

function buildStdioJsonEntry(
  dbPath: string,
  repoPath: string | undefined,
): Record<string, unknown> {
  return {
    command: 'bureauhaus',
    args: buildStdioArgs(dbPath, repoPath),
  };
}

function formatJsonConfig(entry: Record<string, unknown>): string {
  return `${JSON.stringify({ mcpServers: { bureauhaus: entry } }, null, 2)}\n`;
}

function buildCodexToml(
  serverUrl: string | undefined,
  bearerToken: string | undefined,
  dbPath: string,
  repoPath: string | undefined,
): string {
  const entry: TomlTable =
    serverUrl !== undefined
      ? {
          url: serverUrl,
          ...(bearerToken !== undefined
            ? { http_headers: { Authorization: `Bearer ${bearerToken}` } }
            : { bearer_token_env_var: 'BUREAUHAUS_TOKEN' }),
        }
      : {
          command: 'bureauhaus',
          args: buildStdioArgs(dbPath, repoPath),
        };

  const toml = stringifyToml({
    mcp_servers: {
      bureauhaus: entry,
    },
  });
  return toml.endsWith('\n') ? toml : `${toml}\n`;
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
  const rawServerUrl = normalizeOptional(options.serverUrl);
  const serverUrl =
    rawServerUrl !== undefined ? validateHttpUrl(rawServerUrl) : undefined;
  const bearerToken = normalizeOptional(options.bearerToken);
  const explicitDbPath = normalizeOptional(options.dbPath);
  const repoPath = normalizeOptional(options.repoPath);
  const dbPath = explicitDbPath ?? DEFAULT_DB_PATH;
  const headers = buildBearerHeaders(bearerToken);

  switch (parsedClient) {
    case 'antigravity': {
      if (
        serverUrl !== undefined ||
        (explicitDbPath === undefined && repoPath === undefined)
      ) {
        return formatJsonConfig({
          serverUrl: serverUrl ?? DEFAULT_SERVER_URL,
          ...(headers !== undefined ? { headers } : {}),
        });
      }
      return formatJsonConfig(buildStdioJsonEntry(dbPath, repoPath));
    }

    case 'claude': {
      if (serverUrl !== undefined) {
        return formatJsonConfig({
          type: 'http',
          url: serverUrl,
          ...(headers !== undefined ? { headers } : {}),
        });
      }
      return formatJsonConfig(buildStdioJsonEntry(dbPath, repoPath));
    }

    case 'gemini': {
      if (serverUrl !== undefined) {
        return formatJsonConfig({
          httpUrl: serverUrl,
          ...(headers !== undefined ? { headers } : {}),
        });
      }
      return formatJsonConfig(buildStdioJsonEntry(dbPath, repoPath));
    }

    case 'codex': {
      return buildCodexToml(serverUrl, bearerToken, dbPath, repoPath);
    }

    default: {
      const exhaustive: never = parsedClient;
      throw new Error(`Unsupported client: ${String(exhaustive)}`);
    }
  }
}
