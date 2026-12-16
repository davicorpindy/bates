import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  GroupPrefixSchema,
  PrioritySchema,
  SqliteStore,
  TaskNoteKindSchema,
  loadProjectsRegistry,
  readBatesEnv,
  unregisterProject,
  type ActorContext,
  type Card,
  type Group,
  type Priority,
  type ReceiptSubmission,
  type TaskNoteKind,
} from '@bates/core';
import { DefaultPolicyEvaluator } from '@bates/policy';
import { ArtifactStorage, DEFAULT_MAX_ARTIFACT_BYTES } from '@bates/server';
import { resolveWorkspaceDbPath } from './ensure-ui.js';

const execFileAsync = promisify(execFile);

export interface AgentVerbIo {
  cwd: string;
  stdout: (line: string) => void;
  stdin?: string | undefined;
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const TEXT_FILE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
};

function createPrefixedId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function normalizeUtf8Text(raw: string): string {
  const withoutBom = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

async function readProcessStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return '';
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readStdinText(io: AgentVerbIo): Promise<string> {
  if (io.stdin !== undefined) {
    return io.stdin;
  }
  return readProcessStdin();
}

async function resolveOptionalText(
  inlineText: string | undefined,
  stdinFlag: boolean | undefined,
  filePath: string | undefined,
  io: AgentVerbIo,
): Promise<string | undefined> {
  const sourceCount =
    (inlineText !== undefined ? 1 : 0) +
    (stdinFlag ? 1 : 0) +
    (filePath !== undefined ? 1 : 0);

  if (sourceCount > 1) {
    throw new Error('Specify only one text source among inline text, --stdin, and --file');
  }

  if (inlineText !== undefined) {
    return normalizeUtf8Text(inlineText);
  }
  if (stdinFlag) {
    return normalizeUtf8Text(await readStdinText(io));
  }
  if (filePath !== undefined) {
    const resolved = path.resolve(io.cwd, filePath);
    const raw = await fs.readFile(resolved, 'utf8');
    return normalizeUtf8Text(raw);
  }
  return undefined;
}

async function resolveDbPathForVerb(cwd: string, explicitDb?: string): Promise<string> {
  const envDb = readBatesEnv('BATES_DB', 'BUREAUHAUS_DB')?.trim();
  const candidate = explicitDb !== undefined ? explicitDb : envDb && envDb.length > 0 ? envDb : undefined;
  return resolveWorkspaceDbPath(cwd, candidate);
}

function openVerbStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

function resolveAgentActor(asFlag?: string): ActorContext {
  const actorId =
    asFlag?.trim() ||
    readBatesEnv('BATES_AGENT', 'KANVAS_AGENT')?.trim() ||
    'agent';
  if (actorId.length === 0) {
    throw new Error('Agent name (--as) must be non-empty');
  }
  return {
    actor_type: 'agent',
    actor_id: actorId,
    role: 'subagent',
    harness: 'cli',
  };
}

async function resolveCardRef(store: SqliteStore, ref: string): Promise<Card> {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    throw new Error('Card ID must be non-empty');
  }
  const direct = await store.getCard(trimmed);
  if (direct) {
    return direct;
  }
  const upper = trimmed.toUpperCase();
  const cards = await store.listCards();
  const byDisplayId = cards.find(
    (card) => card.display_id !== null && card.display_id !== undefined && card.display_id.toUpperCase() === upper,
  );
  if (!byDisplayId) {
    throw new Error(`Card not found: ${ref}`);
  }
  return byDisplayId;
}

async function resolveGroupRef(store: SqliteStore, ref: string): Promise<Group | null> {
  const trimmed = ref.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const direct = await store.getGroup(trimmed);
  if (direct) {
    return direct;
  }
  const lower = trimmed.toLowerCase();
  const groups = await store.listGroups();
  return groups.find((group) => group.name.toLowerCase() === lower) ?? null;
}

function suggestGroupPrefix(name: string, usedUpperPrefixes: ReadonlySet<string>): string {
  const tokens = name.match(/[A-Za-z0-9]+/g) ?? [];
  let base = '';
  if (tokens.length >= 2) {
    base = tokens
      .slice(0, 4)
      .map((token) => token[0] ?? '')
      .join('')
      .toUpperCase();
  } else if (tokens.length === 1) {
    base = tokens[0]!.slice(0, 2).toUpperCase();
  }
  if (!/^[A-Z]/.test(base)) {
    base = `G${base}`;
  }
  base = base.replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'GRP';

  if (!usedUpperPrefixes.has(base)) {
    return base;
  }
  if (tokens.length === 1 && tokens[0]!.length >= 3) {
    const threeChar = tokens[0]!.slice(0, 3).toUpperCase();
    if (/^[A-Z][A-Z0-9]{0,5}$/.test(threeChar) && !usedUpperPrefixes.has(threeChar)) {
      return threeChar;
    }
  }
  for (let n = 2; n <= 99; n += 1) {
    const suffix = String(n);
    const candidate = `${base.slice(0, 6 - suffix.length)}${suffix}`;
    if (/^[A-Z][A-Z0-9]{0,5}$/.test(candidate) && !usedUpperPrefixes.has(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Unable to derive unique group prefix for "${name}"`);
}

function parseDepsArgs(rawValues: ReadonlyArray<string> | undefined): string[] {
  if (!rawValues || rawValues.length === 0) {
    return [];
  }
  const result: string[] = [];
  for (const item of rawValues) {
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        result.push(trimmed);
      }
    }
  }
  return Array.from(new Set(result));
}

function formatCardLabel(card: Pick<Card, 'id' | 'display_id'>): string {
  return card.display_id ? `${card.display_id} (${card.id})` : card.id;
}

function parseIntegerArg(raw: string, flagName: string, minValue: number): number {
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Option ${flagName} must be an integer (received "${raw}")`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < minValue) {
    throw new Error(`Option ${flagName} must be an integer >= ${String(minValue)}`);
  }
  return value;
}

function detectRasterImageMime(bytes: Buffer): { ext: string; mime: string } | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (bytes.length >= 6) {
    const header6 = bytes.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { ext: 'gif', mime: 'image/gif' };
    }
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

function looksLikeSvgContent(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<svg')) {
    return true;
  }
  if (head.startsWith('<?xml') && head.includes('<svg')) {
    return true;
  }
  return false;
}

async function isDirectoryOnDisk(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function runGitCommand(cwd: string, args: ReadonlyArray<string>): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024,
    });
    const trimmed = stdout.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export async function runAddGroup(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      prefix: { type: 'string' },
      color: { type: 'string' },
      position: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s add-group <name> [--prefix <PREFIX>] [--color <color>] [--position <n>] [--as <name>] [--db <path>] [--json]',
    );
  }

  const name = positionals[0].trim();
  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const existingGroups = await store.listGroups();
    const existingByName = existingGroups.find(
      (group) => group.name.toLowerCase() === name.toLowerCase(),
    );
    if (existingByName) {
      if (
        values.prefix !== undefined &&
        values.prefix.trim().toUpperCase() !== existingByName.prefix.toUpperCase()
      ) {
        throw new Error(
          `Group "${existingByName.name}" already exists with prefix ${existingByName.prefix}`,
        );
      }
      if (values.json) {
        io.stdout(JSON.stringify({ group: existingByName, created: false }, null, 2));
      } else {
        io.stdout(`${existingByName.prefix} (${existingByName.id}): ${existingByName.name}`);
      }
      return 0;
    }

    const usedPrefixes = new Set(existingGroups.map((group) => group.prefix.toUpperCase()));
    const rawPrefix = values.prefix?.trim().toUpperCase();
    const prefix = rawPrefix
      ? GroupPrefixSchema.parse(rawPrefix)
      : suggestGroupPrefix(name, usedPrefixes);
    const position =
      values.position !== undefined
        ? parseIntegerArg(values.position, '--position', 0)
        : undefined;

    const { group } = await store.createGroup(
      {
        name,
        prefix,
        ...(values.color !== undefined ? { color: values.color.trim() || null } : {}),
        ...(position !== undefined ? { position } : {}),
      },
      actor,
    );

    if (values.json) {
      io.stdout(JSON.stringify({ group, created: true }, null, 2));
    } else {
      io.stdout(`${group.prefix} (${group.id}): ${group.name}`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runPropose(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      group: { type: 'string' },
      desc: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      depends: { type: 'string', multiple: true },
      deps: { type: 'string', multiple: true },
      priority: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s propose <title> [--group <PREFIX>] [--desc <text> | --stdin | --file <path>] [--deps <id...>] [--priority P0|P1|P2] [--as <name>] [--db <path>] [--json]',
    );
  }

  const title = positionals[0].trim();
  const description = await resolveOptionalText(values.desc, values.stdin, values.file, io);
  const priority: Priority | undefined =
    values.priority !== undefined ? PrioritySchema.parse(values.priority.trim().toUpperCase()) : undefined;
  const depRefs = parseDepsArgs([...(values.depends ?? []), ...(values.deps ?? [])]);

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    let groupId: string | undefined;
    if (values.group !== undefined) {
      const trimmedGroup = values.group.trim();
      if (trimmedGroup.length > 0 && trimmedGroup !== '-') {
        const group = await resolveGroupRef(store, trimmedGroup);
        if (!group) {
          throw new Error(`Group not found: ${trimmedGroup}`);
        }
        groupId = group.id;
      }
    }

    const dependsOn: string[] = [];
    for (const depRef of depRefs) {
      const depCard = await resolveCardRef(store, depRef);
      dependsOn.push(depCard.id);
    }

    const result = await store.proposeTask(
      {
        title,
        description: description ?? '',
        ...(groupId !== undefined ? { group_id: groupId } : {}),
        ...(dependsOn.length > 0 ? { depends_on: dependsOn } : {}),
        ...(priority !== undefined ? { priority } : {}),
      },
      actor,
    );

    if (values.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(`${formatCardLabel(result.card)} proposed: ${result.card.title}`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

interface RawBatchGroupInput {
  name: string;
  prefix?: string | undefined;
  color?: string | null | undefined;
  position?: number | undefined;
}

interface RawBatchTaskInput {
  title: string;
  description?: string | undefined;
  desc?: string | undefined;
  group?: string | undefined;
  group_id?: string | undefined;
  deps?: string[] | undefined;
  depends_on?: string[] | undefined;
  priority?: string | undefined;
  department?: string | undefined;
  repo?: string | undefined;
  tags?: string[] | undefined;
}

function normalizeBatchPayload(parsed: unknown): {
  groups: RawBatchGroupInput[];
  tasks: RawBatchTaskInput[];
} {
  let rawGroups: unknown[] = [];
  let rawTasks: unknown[];

  if (Array.isArray(parsed)) {
    rawTasks = parsed;
  } else if (typeof parsed === 'object' && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    if (obj.groups !== undefined) {
      if (!Array.isArray(obj.groups)) {
        throw new Error('Batch JSON "groups" field must be an array');
      }
      rawGroups = obj.groups;
    }
    if (!Array.isArray(obj.tasks)) {
      throw new Error('Batch JSON must include a "tasks" array (or be a bare task array)');
    }
    rawTasks = obj.tasks;
  } else {
    throw new Error('Batch payload must be a JSON object { groups?, tasks } or task array');
  }

  const groups: RawBatchGroupInput[] = rawGroups.map((entry, index) => {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) {
        throw new Error(`Batch group at index ${String(index)} must be non-empty`);
      }
      return { name: trimmed };
    }
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      const g = entry as Record<string, unknown>;
      if (typeof g.name !== 'string' || g.name.trim().length === 0) {
        throw new Error(`Batch group at index ${String(index)} requires a non-empty "name"`);
      }
      if (g.prefix !== undefined && typeof g.prefix !== 'string') {
        throw new Error(`Batch group "${g.name}" prefix must be a string`);
      }
      if (g.color !== undefined && g.color !== null && typeof g.color !== 'string') {
        throw new Error(`Batch group "${g.name}" color must be a string or null`);
      }
      if (g.position !== undefined && (typeof g.position !== 'number' || !Number.isInteger(g.position))) {
        throw new Error(`Batch group "${g.name}" position must be an integer`);
      }
      return {
        name: g.name.trim(),
        prefix: typeof g.prefix === 'string' ? g.prefix.trim().toUpperCase() : undefined,
        color: g.color === undefined ? undefined : (g.color as string | null),
        position: typeof g.position === 'number' ? g.position : undefined,
      };
    }
    throw new Error(`Invalid batch group entry at index ${String(index)}`);
  });

  const tasks: RawBatchTaskInput[] = rawTasks.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`Batch task at index ${String(index)} must be an object`);
    }
    const t = entry as Record<string, unknown>;
    if (typeof t.title !== 'string' || t.title.trim().length === 0) {
      throw new Error(`Batch task at index ${String(index)} requires a non-empty "title"`);
    }
    const readOptString = (field: string): string | undefined => {
      const val = t[field];
      if (val === undefined) return undefined;
      if (typeof val !== 'string') {
        throw new Error(`Batch task "${String(t.title)}" field "${field}" must be a string`);
      }
      return val;
    };
    const readOptStringArray = (field: string): string[] | undefined => {
      const val = t[field];
      if (val === undefined) return undefined;
      if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
        throw new Error(`Batch task "${String(t.title)}" field "${field}" must be a string array`);
      }
      return val;
    };

    return {
      title: t.title.trim(),
      description: readOptString('description'),
      desc: readOptString('desc'),
      group: readOptString('group'),
      group_id: readOptString('group_id'),
      deps: readOptStringArray('deps'),
      depends_on: readOptStringArray('depends_on'),
      priority: readOptString('priority'),
      department: readOptString('department'),
      repo: readOptString('repo'),
      tags: readOptStringArray('tags'),
    };
  });

  return { groups, tasks };
}

export async function runBatch(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      file: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(`Unexpected positional arguments for batch: ${positionals.join(' ')}`);
  }
  if (values.file !== undefined && values.stdin) {
    throw new Error('Specify either --file or --stdin for batch, not both');
  }

  const rawPayload =
    values.file !== undefined
      ? await fs.readFile(path.resolve(io.cwd, values.file), 'utf8')
      : await readStdinText(io);
  const trimmedPayload = normalizeUtf8Text(rawPayload);
  if (trimmedPayload.length === 0) {
    throw new Error('Batch JSON input is empty; pass --file <path> or pipe JSON via --stdin');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmedPayload);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid batch JSON: ${detail}`);
  }

  const normalized = normalizeBatchPayload(parsedJson);
  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const existingGroups = await store.listGroups();
    const existingCards = await store.listCards();

    const usedPrefixes = new Set<string>(existingGroups.map((g) => g.prefix.toUpperCase()));
    const groupIdByKey = new Map<string, string>();
    const registerGroupKey = (group: Pick<Group, 'id' | 'name' | 'prefix'>): void => {
      groupIdByKey.set(group.id, group.id);
      groupIdByKey.set(`name:${group.name.toLowerCase()}`, group.id);
      groupIdByKey.set(`prefix:${group.prefix.toUpperCase()}`, group.id);
    };
    for (const g of existingGroups) {
      registerGroupKey(g);
    }

    const groupsToCreate: Array<{
      id: string;
      name: string;
      prefix: string;
      color?: string | null | undefined;
      position?: number | undefined;
    }> = [];

    for (const g of normalized.groups) {
      const existingByName = groupIdByKey.get(`name:${g.name.toLowerCase()}`);
      const existingByPrefix = g.prefix ? groupIdByKey.get(`prefix:${g.prefix.toUpperCase()}`) : undefined;
      if (existingByName || existingByPrefix) {
        continue;
      }
      const prefix = g.prefix
        ? GroupPrefixSchema.parse(g.prefix.toUpperCase())
        : suggestGroupPrefix(g.name, usedPrefixes);
      if (usedPrefixes.has(prefix.toUpperCase())) {
        throw new Error(`Group prefix "${prefix}" already exists`);
      }
      usedPrefixes.add(prefix.toUpperCase());
      const id = createPrefixedId('grp');
      registerGroupKey({ id, name: g.name, prefix });
      groupsToCreate.push({
        id,
        name: g.name,
        prefix,
        ...(g.color !== undefined ? { color: g.color } : {}),
        ...(g.position !== undefined ? { position: g.position } : {}),
      });
    }

    const existingCardIdByRef = new Map<string, string>();
    for (const card of existingCards) {
      existingCardIdByRef.set(card.id, card.id);
      if (card.display_id) {
        existingCardIdByRef.set(card.display_id.toUpperCase(), card.id);
      }
    }

    const batchTitleToId = new Map<string, string>();
    const tasksToPropose = normalized.tasks.map((task) => {
      const cardId = createPrefixedId('card');
      const rawGroup = task.group_id ?? task.group;
      let resolvedGroupId: string | undefined;
      if (rawGroup !== undefined && rawGroup.trim().length > 0 && rawGroup.trim() !== '-') {
        const trimmed = rawGroup.trim();
        resolvedGroupId =
          groupIdByKey.get(trimmed) ??
          groupIdByKey.get(`prefix:${trimmed.toUpperCase()}`) ??
          groupIdByKey.get(`name:${trimmed.toLowerCase()}`);
        if (!resolvedGroupId) {
          throw new Error(`Unknown group "${trimmed}" on batch task "${task.title}"`);
        }
      }

      const rawDeps = task.depends_on ?? task.deps ?? [];
      const dependsOn: string[] = [];
      for (const depRef of rawDeps) {
        const trimmedDep = depRef.trim();
        if (!trimmedDep) {
          continue;
        }
        const resolvedDep =
          batchTitleToId.get(trimmedDep) ??
          existingCardIdByRef.get(trimmedDep) ??
          existingCardIdByRef.get(trimmedDep.toUpperCase());
        if (!resolvedDep) {
          throw new Error(
            `Unknown dependency "${trimmedDep}" on batch task "${task.title}"`,
          );
        }
        dependsOn.push(resolvedDep);
      }

      batchTitleToId.set(task.title, cardId);
      const description = task.description ?? task.desc ?? '';
      const priority =
        task.priority !== undefined
          ? PrioritySchema.parse(task.priority.trim().toUpperCase())
          : undefined;

      return {
        id: cardId,
        title: task.title,
        description,
        ...(resolvedGroupId !== undefined ? { group_id: resolvedGroupId } : {}),
        ...(dependsOn.length > 0 ? { depends_on: Array.from(new Set(dependsOn)) } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(task.department !== undefined ? { department: task.department } : {}),
        ...(task.repo !== undefined ? { repo: task.repo } : {}),
        ...(task.tags !== undefined ? { tags: task.tags } : {}),
      };
    });

    const result = await store.batchPropose(
      {
        ...(groupsToCreate.length > 0 ? { groups: groupsToCreate } : {}),
        tasks: tasksToPropose,
      },
      actor,
    );

    if (values.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(
        `Proposed ${String(result.cards.length)} task(s) in ${String(result.groups.length)} new group(s)`,
      );
      for (const card of result.cards) {
        io.stdout(`  ${formatCardLabel(card)}: ${card.title}`);
      }
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runEdit(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      title: { type: 'string' },
      desc: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      group: { type: 'string' },
      note: { type: 'string', short: 'm' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s edit <id> [--title <title>] [--desc <text> | --stdin | --file <path>] [--group <prefix>] [-m/--note <text>] [--as <name>] [--db <path>] [--json]',
    );
  }

  const description = await resolveOptionalText(values.desc, values.stdin, values.file, io);
  const hasFieldChange =
    values.title !== undefined ||
    description !== undefined ||
    values.group !== undefined;

  if (!hasFieldChange && values.note === undefined) {
    throw new Error('Nothing to edit; provide at least one of --title, --desc/--stdin/--file, --group, or -m');
  }

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, positionals[0]);

    let nextGroupId: string | null | undefined;
    if (values.group !== undefined) {
      const trimmedGroup = values.group.trim();
      if (trimmedGroup.length === 0 || trimmedGroup === '-') {
        nextGroupId = null;
      } else {
        const group = await resolveGroupRef(store, trimmedGroup);
        if (!group) {
          throw new Error(`Group not found: ${trimmedGroup}`);
        }
        nextGroupId = group.id;
      }
    }

    let updatedCard = card;
    if (hasFieldChange) {
      const updated = await store.updateCard(
        {
          id: card.id,
          expected_version: card.version,
          ...(values.title !== undefined ? { title: values.title.trim() } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(nextGroupId !== undefined ? { group_id: nextGroupId } : {}),
        },
        actor,
      );
      updatedCard = updated.card;
    } else if (card.column !== 'backlog') {
      throw new Error(
        `Proposal-only edit guard: card '${formatCardLabel(card)}' is in column '${card.column}'`,
      );
    }

    if (values.note !== undefined && values.note.trim().length > 0) {
      const noteResult = await store.createTaskNote(
        {
          card_id: updatedCard.id,
          kind: 'note',
          body: values.note.trim(),
        },
        actor,
      );
      updatedCard = noteResult.card;
    }

    if (values.json) {
      io.stdout(JSON.stringify({ card: updatedCard }, null, 2));
    } else {
      io.stdout(`Updated ${formatCardLabel(updatedCard)} (v${String(updatedCard.version)})`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runWithdraw(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length === 0) {
    throw new Error('Usage: b8s withdraw <id...> [--as <name>] [--db <path>] [--json]');
  }

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const cardsToWithdraw: Card[] = [];
    for (const ref of positionals) {
      cardsToWithdraw.push(await resolveCardRef(store, ref));
    }

    const allCards = await store.listCards();
    const cardsById = new Map(allCards.map((card) => [card.id, card]));
    const allDeps = await store.listDependencies();
    const withdrawingIds = new Set(cardsToWithdraw.map((card) => card.id));

    for (const card of cardsToWithdraw) {
      const blockingDependents = allDeps
        .filter((dep) => dep.depends_on_id === card.id && !withdrawingIds.has(dep.card_id))
        .map((dep) => cardsById.get(dep.card_id))
        .filter((depCard): depCard is Card => depCard !== undefined && depCard.column !== 'backlog');
      if (blockingDependents.length > 0) {
        const names = blockingDependents.map(formatCardLabel).join(', ');
        throw new Error(
          `Cannot withdraw proposal ${formatCardLabel(card)}: approved task(s) depend on it (${names})`,
        );
      }
    }

    const withdrawnResults: Array<{ card_id: string; display_id: string | null }> = [];
    for (const card of cardsToWithdraw) {
      await store.withdrawProposal(
        {
          card_id: card.id,
          expected_version: card.version,
        },
        actor,
      );
      withdrawnResults.push({
        card_id: card.id,
        display_id: card.display_id ?? null,
      });
    }

    if (values.json) {
      io.stdout(JSON.stringify({ withdrawn: withdrawnResults }, null, 2));
    } else {
      for (const item of withdrawnResults) {
        const label = item.display_id ? `${item.display_id} (${item.card_id})` : item.card_id;
        io.stdout(`Withdrew ${label}`);
      }
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runDepend(
  mode: 'depend' | 'undepend',
  args: string[],
  io: AgentVerbIo,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length < 2) {
    throw new Error(`Usage: b8s ${mode} <card_id> <dep_id...> [--as <name>] [--db <path>] [--json]`);
  }

  const [cardRef, ...depRefs] = positionals;
  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, cardRef!);
    const deps: Card[] = [];
    for (const depRef of depRefs) {
      deps.push(await resolveCardRef(store, depRef));
    }

    const updated: Array<{ card_id: string; depends_on_id: string; changed: boolean }> = [];
    for (const dep of deps) {
      if (mode === 'depend') {
        await store.addDependency({ card_id: card.id, depends_on_id: dep.id }, actor);
        updated.push({ card_id: card.id, depends_on_id: dep.id, changed: true });
      } else {
        const res = await store.removeDependency(card.id, dep.id, actor);
        updated.push({ card_id: card.id, depends_on_id: dep.id, changed: res.removed });
      }
    }

    if (values.json) {
      io.stdout(JSON.stringify({ mode, dependencies: updated }, null, 2));
    } else {
      for (const dep of deps) {
        if (mode === 'depend') {
          io.stdout(`${formatCardLabel(card)} now depends on ${formatCardLabel(dep)}`);
        } else {
          const entry = updated.find((item) => item.depends_on_id === dep.id);
          io.stdout(
            entry?.changed
              ? `Removed dependency ${formatCardLabel(dep)} from ${formatCardLabel(card)}`
              : `No dependency ${formatCardLabel(dep)} on ${formatCardLabel(card)}`,
          );
        }
      }
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runStart(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      takeover: { type: 'boolean', default: false },
      note: { type: 'string', short: 'm' },
      message: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      ttl: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s start <id> [--takeover] [-m <plan> | --stdin | --file <path>] [--ttl <seconds>] [--as <name>] [--db <path>] [--json]',
    );
  }
  if (values.note !== undefined && values.message !== undefined) {
    throw new Error('Specify either -m/--note or --message, not both');
  }

  const planNote = await resolveOptionalText(
    values.note ?? values.message,
    values.stdin,
    values.file,
    io,
  );
  const leaseTtlSeconds =
    values.ttl !== undefined ? parseIntegerArg(values.ttl, '--ttl', 30) : undefined;

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, positionals[0]);
    const sessionId = createPrefixedId('cli');
    const claim = await store.claimCard(
      {
        card_id: card.id,
        agent_id: actor.actor_id,
        session_id: sessionId,
        role: 'subagent',
        harness: 'cli',
        ...(values.takeover ? { takeover: true } : {}),
        ...(leaseTtlSeconds !== undefined ? { lease_ttl_seconds: leaseTtlSeconds } : {}),
      },
      actor,
    );

    if (planNote !== undefined && planNote.length > 0) {
      await store.createTaskNote(
        {
          card_id: card.id,
          kind: 'plan',
          body: planNote,
        },
        actor,
      );
    }

    if (values.json) {
      io.stdout(JSON.stringify(claim, null, 2));
    } else {
      io.stdout(
        `Started ${formatCardLabel(card)} as ${actor.actor_id} (lease_token=${String(claim.lease_token)}, column=${claim.column})`,
      );
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runPause(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      note: { type: 'string', short: 'm' },
      message: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s pause <id> [-m <note> | --stdin | --file <path>] [--as <name>] [--db <path>] [--json]',
    );
  }
  if (values.note !== undefined && values.message !== undefined) {
    throw new Error('Specify either -m/--note or --message, not both');
  }

  const noteText = await resolveOptionalText(
    values.note ?? values.message,
    values.stdin,
    values.file,
    io,
  );
  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, positionals[0]);
    const activeLease = await store.getActiveLease(card.id);

    let released;
    if (activeLease) {
      if (activeLease.agent_id !== actor.actor_id) {
        throw new Error(
          `Card '${formatCardLabel(card)}' is claimed by '${activeLease.agent_id}', not '${actor.actor_id}'`,
        );
      }
      released = await store.releaseCard(
        {
          card_id: card.id,
          agent_id: actor.actor_id,
          session_id: activeLease.session_id,
          lease_token: activeLease.lease_token,
          role: 'subagent',
          harness: 'cli',
          target_column: 'ready',
          ...(noteText && noteText.length > 0 ? { reason: noteText } : {}),
        },
        actor,
      );
    } else if (card.column === 'in_progress') {
      if (
        card.started_by !== null &&
        card.started_by !== undefined &&
        card.started_by !== actor.actor_id &&
        card.started_by !== 'human'
      ) {
        throw new Error(
          `Card '${formatCardLabel(card)}' was started by '${card.started_by}', not '${actor.actor_id}'`,
        );
      }
      released = await store.releaseCard(
        {
          card_id: card.id,
          agent_id: actor.actor_id,
          session_id: createPrefixedId('cli'),
          force: true,
          role: 'subagent',
          harness: 'cli',
          target_column: 'ready',
          ...(noteText && noteText.length > 0 ? { reason: noteText } : {}),
        },
        actor,
      );
    } else {
      throw new Error(
        `Card '${formatCardLabel(card)}' is not in progress (column: '${card.column}')`,
      );
    }

    if (noteText !== undefined && noteText.length > 0) {
      await store.createTaskNote(
        {
          card_id: card.id,
          kind: 'note',
          body: noteText,
        },
        actor,
      );
    }

    if (values.json) {
      io.stdout(JSON.stringify(released, null, 2));
    } else {
      io.stdout(`Paused ${formatCardLabel(card)} -> ${released.column}`);
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runFinish(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      summary: { type: 'string', short: 'm' },
      message: { type: 'string' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      commit: { type: 'string' },
      branch: { type: 'string' },
      repo: { type: 'string' },
      'test-command': { type: 'string' },
      'test-exit-code': { type: 'string' },
      ack: { type: 'boolean', default: false },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s finish <id> -m <summary> | --stdin | --file <path> [--commit <sha>] [--branch <branch>] [--repo <dir>] [--ack] [--as <name>] [--db <path>] [--json]',
    );
  }
  if (values.summary !== undefined && values.message !== undefined) {
    throw new Error('Specify either -m/--summary or --message, not both');
  }

  const summary = await resolveOptionalText(
    values.summary ?? values.message,
    values.stdin,
    values.file,
    io,
  );
  if (!summary || summary.length === 0) {
    throw new Error('finish requires a non-empty summary (-m/--summary, --stdin, or --file)');
  }

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, positionals[0]);
    const activeLease = await store.getActiveLease(card.id);
    if (!activeLease) {
      throw new Error(
        `Card '${formatCardLabel(card)}' has no active lease; run 'b8s start ${card.display_id ?? card.id}' first`,
      );
    }
    if (activeLease.agent_id !== actor.actor_id) {
      throw new Error(
        `Card '${formatCardLabel(card)}' is claimed by '${activeLease.agent_id}', not '${actor.actor_id}'`,
      );
    }

    let receipt: ReceiptSubmission | undefined;
    if (values.commit !== undefined || values.branch !== undefined) {
      const candidateDirs = [
        ...(values.repo ? [path.resolve(io.cwd, values.repo)] : []),
        ...(card.worktree_path ? [card.worktree_path] : []),
        ...(card.repo && path.isAbsolute(card.repo) ? [card.repo] : []),
        io.cwd,
      ];
      let resolvedRepoDir: string | undefined;
      for (const dir of candidateDirs) {
        if (await isDirectoryOnDisk(dir)) {
          resolvedRepoDir = dir;
          break;
        }
      }

      const rawCommits = parseDepsArgs(values.commit !== undefined ? [values.commit] : []);
      const commitShas =
        rawCommits.length > 0
          ? rawCommits
          : resolvedRepoDir
            ? await (async () => {
                const head = await runGitCommand(resolvedRepoDir, ['rev-parse', 'HEAD']);
                return head ? [head] : [];
              })()
            : [];
      if (commitShas.length === 0) {
        throw new Error('Option --commit requires at least one commit SHA (or a git repo HEAD)');
      }

      const branch =
        values.branch?.trim() ||
        card.branch?.trim() ||
        (resolvedRepoDir ? await runGitCommand(resolvedRepoDir, ['rev-parse', '--abbrev-ref', 'HEAD']) : undefined);
      if (!branch) {
        throw new Error('Option --branch is required when current git branch cannot be detected');
      }

      const testExitCode =
        values['test-exit-code'] !== undefined
          ? parseIntegerArg(values['test-exit-code'], '--test-exit-code', 0)
          : 0;

      receipt = {
        branch,
        commit_shas: commitShas,
        test_command: values['test-command']?.trim() || 'b8s finish',
        test_exit_code: testExitCode,
        ...(resolvedRepoDir ? { repo_path: resolvedRepoDir } : {}),
      };
    }

    const result = await store.finishTask(
      {
        card_id: card.id,
        agent_id: actor.actor_id,
        session_id: activeLease.session_id,
        lease_token: activeLease.lease_token,
        role: 'subagent',
        harness: 'cli',
        summary,
        ...(receipt ? { receipt } : {}),
        ...(values.ack ? { ack_card_version: card.version } : {}),
      },
      actor,
    );

    const stopLabels: string[] = [];
    for (const stopId of result.reached_stop_before_ids) {
      const stopCard = await store.getCard(stopId);
      stopLabels.push(stopCard ? formatCardLabel(stopCard) : stopId);
    }

    if (values.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(
        `Finished ${formatCardLabel(card)} -> ${result.column} (yolo: ${result.yolo_outcome})`,
      );
      if (result.escalation_reason) {
        io.stdout(`  escalation: ${result.escalation_reason}`);
      }
      if (stopLabels.length > 0) {
        io.stdout(`  YOLO stops here (ready for human): ${stopLabels.join(', ')}`);
      }
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runAsk(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length < 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s ask <id> [<question> | --stdin | --file <path>] [--as <name>] [--db <path>] [--json]',
    );
  }

  const [cardRef, ...questionParts] = positionals;
  const inlineQuestion = questionParts.length > 0 ? questionParts.join(' ') : undefined;
  let question = await resolveOptionalText(inlineQuestion, values.stdin, values.file, io);
  if (question) {
    question = question.replace(/^question:\s*/i, '').trim();
  }
  if (!question || question.length === 0) {
    throw new Error('ask requires a non-empty question');
  }

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, cardRef!);
    const activeLease = await store.getActiveLease(card.id);
    const result = await store.askHuman(
      {
        card_id: card.id,
        question,
        asked_by: actor.actor_id,
        ...(activeLease && activeLease.agent_id === actor.actor_id
          ? { lease_token: activeLease.lease_token }
          : {}),
      },
      actor,
    );

    if (values.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(
        `Waiting for you on ${formatCardLabel(result.card)}: ${result.note.body} (note=${result.note.id})`,
      );
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runNote(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      kind: { type: 'string', default: 'note' },
      stdin: { type: 'boolean', default: false },
      file: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length < 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: b8s note <id> [<text> | --stdin | --file <path>] [--kind note|question|change_request|plan|summary|system] [--as <name>] [--db <path>] [--json]',
    );
  }

  const kind: TaskNoteKind = TaskNoteKindSchema.parse(values.kind.trim());
  const [cardRef, ...textParts] = positionals;
  const inlineText = textParts.length > 0 ? textParts.join(' ') : undefined;
  const body = await resolveOptionalText(inlineText, values.stdin, values.file, io);
  if (!body || body.length === 0) {
    throw new Error('note requires non-empty text');
  }

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, cardRef!);
    const wasWaiting = card.waiting_for_human === true;
    const result = await store.createTaskNote(
      {
        card_id: card.id,
        kind,
        body,
      },
      actor,
    );

    const clearedWaiting = wasWaiting && result.card.waiting_for_human === false;
    if (values.json) {
      io.stdout(JSON.stringify({ ...result, cleared_waiting_for_human: clearedWaiting }, null, 2));
    } else {
      io.stdout(
        `Added ${result.note.kind} note ${result.note.id} to ${formatCardLabel(result.card)}${clearedWaiting ? ' (cleared waiting_for_human)' : ''}`,
      );
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runAttach(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      note: { type: 'string', short: 'm' },
      message: { type: 'string' },
      artifacts: { type: 'string' },
      as: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 2 || !positionals[0]?.trim() || !positionals[1]?.trim()) {
    throw new Error(
      'Usage: b8s attach <id> <filePath> [-m/--note <text>] [--artifacts <dir>] [--as <name>] [--db <path>] [--json]',
    );
  }
  if (values.note !== undefined && values.message !== undefined) {
    throw new Error('Specify either -m/--note or --message, not both');
  }

  const cardRef = positionals[0];
  const filePath = path.resolve(io.cwd, positionals[1]);
  const stat = await fs.lstat(filePath);
  if (!stat.isFile()) {
    throw new Error(`Attachment path is not a regular file: ${filePath}`);
  }
  if (stat.size === 0) {
    throw new Error(`Attachment file is empty: ${filePath}`);
  }
  if (stat.size > DEFAULT_MAX_ARTIFACT_BYTES) {
    throw new Error(
      `Attachment size ${String(stat.size)} bytes exceeds maximum ${String(DEFAULT_MAX_ARTIFACT_BYTES)} bytes (10 MiB)`,
    );
  }

  const bytes = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.svg' || looksLikeSvgContent(bytes)) {
    throw new Error('SVG attachments are rejected for security; attach PNG, JPEG, GIF, WebP, or non-script files');
  }

  const raster = detectRasterImageMime(bytes);
  if (IMAGE_EXTENSIONS.has(ext) && raster === null) {
    throw new Error(`Invalid image magic bytes for ${path.basename(filePath)} (${ext})`);
  }

  const kind = raster ? 'image' : 'file';
  const mimeType = raster ? raster.mime : (TEXT_FILE_MIME_BY_EXT[ext] ?? 'application/octet-stream');
  const label = path.basename(filePath);

  const actor = resolveAgentActor(values.as);
  const dbPath = await resolveDbPathForVerb(io.cwd, values.db);
  const artifactsDir = values.artifacts
    ? path.resolve(io.cwd, values.artifacts)
    : path.join(path.dirname(dbPath), 'artifacts');
  const store = openVerbStore(dbPath);

  try {
    const card = await resolveCardRef(store, cardRef);
    if (card.column === 'done') {
      throw new Error(`Cannot attach files to completed card ${formatCardLabel(card)}`);
    }

    const storage = new ArtifactStorage(artifactsDir, { maxBytes: DEFAULT_MAX_ARTIFACT_BYTES });
    const saved = await storage.saveArtifact(
      store,
      {
        card_id: card.id,
        agent_id: actor.actor_id,
        kind,
        mime_type: mimeType,
        label,
        data: bytes,
      },
      actor,
    );

    const inlineNote = values.note ?? values.message;
    const noteBody =
      inlineNote !== undefined && inlineNote.trim().length > 0
        ? inlineNote.trim()
        : `Attached ${label} (${saved.artifact.id})`;

    const noteRes = await store.createTaskNote(
      {
        card_id: card.id,
        kind: 'note',
        body: noteBody,
        attachment_ids: [saved.artifact.id],
      },
      actor,
    );

    if (values.json) {
      io.stdout(
        JSON.stringify(
          {
            artifact: saved.artifact,
            note: noteRes.note,
            card_id: card.id,
          },
          null,
          2,
        ),
      );
    } else {
      io.stdout(
        `Attached ${saved.artifact.id} (${saved.artifact.mime_type}, ${String(saved.artifact.byte_size)} bytes) to ${formatCardLabel(card)} (note=${noteRes.note.id})`,
      );
    }
    return 0;
  } finally {
    await store.close();
  }
}

export async function runClose(args: string[], io: AgentVerbIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 1) {
    throw new Error('Usage: b8s close [boardSlugOrPath] [--db <path>] [--json]');
  }

  const registry = await loadProjectsRegistry();
  if (registry.projects.length === 0) {
    throw new Error('No registered projects to close');
  }

  const targetArg = positionals[0]?.trim();
  let matched = undefined;

  if (targetArg && targetArg.length > 0) {
    const resolvedTarget = path.resolve(io.cwd, targetArg);
    matched = registry.projects.find(
      (entry) =>
        entry.id === targetArg ||
        path.resolve(entry.repo_path) === resolvedTarget ||
        path.resolve(entry.db_path) === resolvedTarget,
    );
    if (!matched) {
      throw new Error(`Registered project not found: ${targetArg}`);
    }
  } else if (values.db !== undefined) {
    const resolvedDb = path.resolve(io.cwd, values.db);
    matched = registry.projects.find((entry) => path.resolve(entry.db_path) === resolvedDb);
    if (!matched) {
      throw new Error(`No registered project matches database: ${resolvedDb}`);
    }
  } else {
    const resolvedCwd = path.resolve(io.cwd);
    const resolvedDb = await resolveDbPathForVerb(io.cwd);
    matched =
      registry.projects.find(
        (entry) =>
          path.resolve(entry.repo_path) === resolvedCwd ||
          path.resolve(entry.db_path) === path.resolve(resolvedDb),
      ) ??
      (registry.active_project_id !== null
        ? registry.projects.find((entry) => entry.id === registry.active_project_id)
        : undefined);
    if (!matched) {
      throw new Error('No matching or active registered project found to close');
    }
  }

  const nextRegistry = await unregisterProject(matched.id);
  const dbExists = fsSync.existsSync(matched.db_path);

  if (values.json) {
    io.stdout(
      JSON.stringify(
        {
          closed_project: matched,
          active_project_id: nextRegistry.active_project_id,
          db_preserved: dbExists,
        },
        null,
        2,
      ),
    );
  } else {
    io.stdout(
      `Closed project "${matched.name}" (id: ${matched.id}; active: ${nextRegistry.active_project_id ?? 'none'}; db preserved at ${matched.db_path})`,
    );
  }
  return 0;
}
