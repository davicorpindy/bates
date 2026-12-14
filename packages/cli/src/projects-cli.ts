import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  inferProjectName,
  loadProjectsRegistry,
  registerProject,
  setActiveProject,
  unregisterProject,
  type ActorContext,
} from '@bureauhaus/core';
import { DefaultPolicyEvaluator } from '@bureauhaus/policy';

const LOCAL_OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'local-operator',
};

const PROJECTS_HELP = [
  'Usage: bureauhaus projects <subcommand> [options]',
  '',
  'Subcommands:',
  '  list [--json]                              List registered projects',
  '  add <repoPath> [--name <name>] [--use]     Register a project (initializing DB if missing)',
  '  use <projectId>                            Switch the active project',
  '  remove <projectId>                         Unregister a project',
].join('\n');

function openStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

async function runProjectsList(
  args: string[],
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for projects list: ${positionals.join(' ')}`,
    );
  }

  const registry = await loadProjectsRegistry();
  if (values.json) {
    stdout(JSON.stringify(registry, null, 2));
    return 0;
  }

  if (registry.projects.length === 0) {
    stdout('No projects registered.');
    return 0;
  }

  for (const project of registry.projects) {
    const marker = project.id === registry.active_project_id ? '*' : ' ';
    stdout(`${marker} ${project.id}  ${project.name}  (${project.repo_path})`);
    stdout(`    db: ${project.db_path}`);
  }
  return 0;
}

async function runProjectsAdd(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      name: { type: 'string' },
      db: { type: 'string' },
      artifacts: { type: 'string' },
      use: { type: 'boolean', default: false },
    },
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error(
      'Usage: bureauhaus projects add <repoPath> [--name <name>] [--db <path>] [--artifacts <dir>] [--use]',
    );
  }

  const resolvedRepoPath = path.resolve(cwd, positionals[0]);
  let repoStat: fsSync.Stats;
  try {
    repoStat = await fs.stat(resolvedRepoPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`Project directory does not exist: ${resolvedRepoPath}`);
    }
    throw error;
  }
  if (!repoStat.isDirectory()) {
    throw new Error(`Project path is not a directory: ${resolvedRepoPath}`);
  }

  const dbPath = values.db
    ? path.resolve(cwd, values.db)
    : path.join(resolvedRepoPath, '.bureauhaus', 'bureauhaus.db');
  const artifactsDir = values.artifacts
    ? path.resolve(cwd, values.artifacts)
    : path.join(resolvedRepoPath, '.bureauhaus', 'artifacts');

  const explicitName = values.name?.trim();
  const boardName = explicitName || inferProjectName(resolvedRepoPath);

  await fs.mkdir(artifactsDir, { recursive: true });
  const store = openStore(dbPath);
  try {
    const meta = await store.getBoardMeta();
    if (meta === null) {
      await store.upsertBoardMeta(
        {
          id: 'default',
          name: boardName,
        },
        LOCAL_OPERATOR_ACTOR,
      );
    }
  } finally {
    await store.close();
  }

  const { registry, project } = await registerProject({
    repoPath: resolvedRepoPath,
    name: explicitName,
    dbPath,
    artifactsDir,
    activate: values.use,
  });

  stdout(`Registered project "${project.name}" (id: ${project.id})`);
  stdout(`  repo: ${project.repo_path}`);
  stdout(`  db: ${project.db_path}`);
  stdout(`  active: ${String(registry.active_project_id === project.id)}`);
  return 0;
}

async function runProjectsUse(
  args: string[],
  stdout: (line: string) => void,
): Promise<number> {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {},
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error('Usage: bureauhaus projects use <projectId>');
  }

  const { project } = await setActiveProject(positionals[0]);
  stdout(`Active project set to "${project.name}" (id: ${project.id})`);
  return 0;
}

async function runProjectsRemove(
  args: string[],
  stdout: (line: string) => void,
): Promise<number> {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {},
  });

  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error('Usage: bureauhaus projects remove <projectId>');
  }

  const projectId = positionals[0].trim();
  const registry = await unregisterProject(projectId);
  stdout(
    `Removed project "${projectId}" (active: ${registry.active_project_id ?? 'none'})`,
  );
  return 0;
}

/**
 * Handles `bureauhaus projects <list|add|use|remove>`.
 */
export async function runProjectsCommand(
  args: string[],
  cwd: string,
  stdout: (line: string) => void,
): Promise<number> {
  const [subcommand, ...rest] = args;

  if (subcommand === '--help' || subcommand === '-h') {
    stdout(PROJECTS_HELP);
    return 0;
  }

  switch (subcommand) {
    case 'list':
      return runProjectsList(rest, stdout);
    case 'add':
      return runProjectsAdd(rest, cwd, stdout);
    case 'use':
      return runProjectsUse(rest, stdout);
    case 'remove':
      return runProjectsRemove(rest, stdout);
    default:
      throw new Error(
        'Usage: bureauhaus projects <list|add|use|remove> [options]',
      );
  }
}
