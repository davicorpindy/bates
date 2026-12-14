import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parse as parseToml,
  stringify as stringifyToml,
  type TomlTable,
  type TomlValue,
} from 'smol-toml';
import {
  SupportedClientSchema,
  buildClientMcpServerEntry,
  resolveServerName,
  type ClientMcpConfigOptions,
  type SupportedClient,
} from './antigravity-config.js';

export interface WriteClientMcpConfigOptions extends ClientMcpConfigOptions {
  targetPath?: string | undefined;
  homeDir?: string | undefined;
  serverName?: string | undefined;
}

export interface WriteClientMcpConfigResult {
  path: string;
  serverName: string;
  merged: boolean;
  content: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

function isTomlTable(value: TomlValue): value is TomlTable {
  return isPlainObject(value);
}

function isEnoentError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function resolveHomeDir(homeDir: string | undefined): string {
  const trimmed = homeDir?.trim();
  const resolved = trimmed && trimmed.length > 0 ? trimmed : os.homedir();
  if (!resolved || resolved.trim().length === 0) {
    throw new Error('Unable to resolve home directory for client MCP config');
  }
  return path.resolve(resolved);
}

/**
 * Resolves the default client MCP config file path under `homeDir` (or `os.homedir()`).
 */
export function resolveClientConfigPath(
  client: SupportedClient,
  homeDir?: string,
): string {
  const parsedClient = SupportedClientSchema.parse(client);
  const home = resolveHomeDir(homeDir);

  switch (parsedClient) {
    case 'antigravity':
      return path.join(home, '.gemini', 'config', 'mcp_config.json');
    case 'claude':
      return path.join(home, '.claude.json');
    case 'codex':
      return path.join(home, '.codex', 'config.toml');
    case 'gemini':
      return path.join(home, '.gemini', 'settings.json');
    default: {
      const exhaustive: never = parsedClient;
      throw new Error(`Unsupported client: ${String(exhaustive)}`);
    }
  }
}

function stripUtf8Bom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

async function readExistingConfigText(targetPath: string): Promise<string | undefined> {
  try {
    return stripUtf8Bom(await fs.readFile(targetPath, 'utf8'));
  } catch (error) {
    if (isEnoentError(error)) {
      return undefined;
    }
    throw error;
  }
}

function mergeJsonConfig(
  existingRaw: string | undefined,
  targetPath: string,
  serverName: string,
  entry: TomlTable,
): { content: string; merged: boolean } {
  if (existingRaw === undefined || existingRaw.trim().length === 0) {
    return {
      content: `${JSON.stringify({ mcpServers: { [serverName]: entry } }, null, 2)}\n`,
      merged: false,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(existingRaw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${targetPath}: ${detail}`);
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid JSON root in ${targetPath}: expected a JSON object`);
  }

  const existingServersRaw = parsed.mcpServers;
  let nextServers: Record<string, unknown>;
  if (existingServersRaw === undefined) {
    nextServers = { [serverName]: entry };
  } else if (isPlainObject(existingServersRaw)) {
    nextServers = {
      ...existingServersRaw,
      [serverName]: entry,
    };
  } else {
    throw new Error(`Invalid "mcpServers" in ${targetPath}: expected an object`);
  }

  const nextDoc: Record<string, unknown> = {
    ...parsed,
    mcpServers: nextServers,
  };
  return {
    content: `${JSON.stringify(nextDoc, null, 2)}\n`,
    merged: true,
  };
}

function mergeCodexTomlConfig(
  existingRaw: string | undefined,
  targetPath: string,
  serverName: string,
  entry: TomlTable,
): { content: string; merged: boolean } {
  if (existingRaw === undefined || existingRaw.trim().length === 0) {
    const toml = stringifyToml({
      mcp_servers: {
        [serverName]: entry,
      },
    });
    return {
      content: toml.endsWith('\n') ? toml : `${toml}\n`,
      merged: false,
    };
  }

  let parsed: TomlTable;
  try {
    parsed = parseToml(existingRaw, { unsafeKeyBehaviour: 'throw' });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid TOML in ${targetPath}: ${detail}`);
  }

  const existingServersRaw = parsed.mcp_servers;
  let nextServers: TomlTable;
  if (existingServersRaw === undefined) {
    nextServers = { [serverName]: entry };
  } else if (isTomlTable(existingServersRaw)) {
    nextServers = {
      ...existingServersRaw,
      [serverName]: entry,
    };
  } else {
    throw new Error(`Invalid "mcp_servers" in ${targetPath}: expected a TOML table`);
  }

  const nextDoc: TomlTable = {
    ...parsed,
    mcp_servers: nextServers,
  };
  const toml = stringifyToml(nextDoc);
  return {
    content: toml.endsWith('\n') ? toml : `${toml}\n`,
    merged: true,
  };
}

async function writeAtomicFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${String(process.pid)}-${crypto.randomUUID()}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, content, 'utf8');
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Non-destructively merges and atomically writes the Bureauhaus MCP entry
 * into the target client's configuration file.
 */
export async function writeClientMcpConfig(
  client: SupportedClient,
  options: WriteClientMcpConfigOptions = {},
): Promise<WriteClientMcpConfigResult> {
  const parsedClient = SupportedClientSchema.parse(client);
  const serverName = resolveServerName(options.serverName);
  const entry = buildClientMcpServerEntry(parsedClient, options);

  const explicitTarget = options.targetPath?.trim();
  const targetPath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(explicitTarget)
      : resolveClientConfigPath(parsedClient, options.homeDir);

  const existingRaw = await readExistingConfigText(targetPath);
  const { content, merged } =
    parsedClient === 'codex'
      ? mergeCodexTomlConfig(existingRaw, targetPath, serverName, entry)
      : mergeJsonConfig(existingRaw, targetPath, serverName, entry);

  await writeAtomicFile(targetPath, content);
  return {
    path: targetPath,
    serverName,
    merged,
    content,
  };
}
