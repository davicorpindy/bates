import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PSTACK_REVISION, PSTACK_SKILLS, skillFiles, type PstackSkill } from '@bates/mcp';
import { BATES_SKILL_MD, BATES_SKILL_NAME } from './bates-skill.js';
import {
  COMPRESSION_SKILLS,
  getCompressionSkillManifest,
  isCompressionSkill,
  loadCompressionSkillFiles,
} from './compression-skills.js';

const ALL_SKILLS = [BATES_SKILL_NAME, ...PSTACK_SKILLS, ...COMPRESSION_SKILLS] as const;
type SkillName = (typeof ALL_SKILLS)[number];

export interface SkillInfo {
  name: SkillName;
  source: 'bates' | 'pstack' | 'compression';
  revision: string;
  license: string;
}

export interface InstallSkillsOptions {
  names?: ReadonlyArray<string> | undefined;
  claude?: boolean | undefined;
  skipIfModified?: boolean | undefined;
  check?: boolean | undefined;
}

export interface InstallSkillsResult {
  added: number;
  roots: string[];
  installedSkills: SkillName[];
  checkedOnly: boolean;
}

export interface InstallBatesSkillOptions {
  claude?: boolean | undefined;
  skipIfModified?: boolean | undefined;
}

function isKnownSkill(name: string): name is SkillName {
  return (ALL_SKILLS as readonly string[]).includes(name);
}

function isPstackSkill(name: string): name is PstackSkill {
  return (PSTACK_SKILLS as readonly string[]).includes(name);
}

function buildSkillEntry(name: SkillName): { name: SkillName; files: Record<string, string> } {
  if (name === BATES_SKILL_NAME) {
    return { name, files: { 'SKILL.md': BATES_SKILL_MD } };
  }
  if (isPstackSkill(name)) {
    return { name, files: skillFiles(name) };
  }
  return { name, files: loadCompressionSkillFiles(name) };
}

function shouldMirrorToClaude(name: SkillName): boolean {
  return name === BATES_SKILL_NAME || isCompressionSkill(name);
}

async function inspect(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function stageSkillFiles(
  root: string,
  entries: ReadonlyArray<{ name: string; files: Record<string, string> }>,
  options: { skipIfModified?: boolean | undefined } = {},
): Promise<{ dirs: string[]; pending: Map<string, string> }> {
  const dirs = [
    path.dirname(root),
    root,
    ...entries.map((entry) => path.join(root, entry.name)),
  ];
  for (const dir of dirs) {
    const stats = await inspect(dir);
    if (stats && !stats.isDirectory()) {
      throw new Error(`Expected real directory: ${dir}`);
    }
  }
  const pending = new Map<string, string>();
  for (const entry of entries) {
    for (const [file, text] of Object.entries(entry.files)) {
      const target = path.join(root, entry.name, file);
      const stats = await inspect(target);
      if (!stats) {
        pending.set(target, text);
      } else if (!stats.isFile() || (await readFile(target, 'utf8')) !== text) {
        if (options.skipIfModified && stats.isFile()) {
          continue;
        }
        throw new Error(`Refusing to overwrite ${target}`);
      }
    }
  }
  return { dirs, pending };
}

async function commitStagedFiles(dirs: string[], pending: Map<string, string>): Promise<number> {
  if (pending.size === 0) {
    return 0;
  }
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
  }
  for (const [target, text] of pending) {
    await writeFile(target, text, { flag: 'wx' });
  }
  return pending.size;
}

/**
 * Lists all bundled skills (`bates`, vendored `pstack` skills, and vendored compression skills)
 * with their source, pinned revision, and SPDX license identifier.
 */
export function listSkills(): SkillInfo[] {
  return [
    { name: BATES_SKILL_NAME, source: 'bates', revision: 'local', license: 'Apache-2.0 AND MIT' },
    ...PSTACK_SKILLS.map(
      (name): SkillInfo => ({
        name,
        source: 'pstack',
        revision: PSTACK_REVISION,
        license: 'MIT',
      }),
    ),
    ...COMPRESSION_SKILLS.map((name): SkillInfo => {
      const manifest = getCompressionSkillManifest(name);
      return {
        name,
        source: 'compression',
        revision: manifest.commit_sha,
        license: manifest.license,
      };
    }),
  ];
}

/**
 * Installs selected bundled skills (or all skills when `names` is omitted) into `.agents/skills/`
 * and mirrors `bates` and compression skills into `.claude/skills/` when `.claude/` exists or
 * `claude: true`. With `check: true`, validates presence and byte parity without writing files.
 */
export async function installSkills(
  baseDir: string,
  options: InstallSkillsOptions = {},
): Promise<InstallSkillsResult> {
  const requested = options.names && options.names.length > 0 ? options.names : ALL_SKILLS;
  const selectedNames: SkillName[] = [];
  for (const rawName of requested) {
    if (!isKnownSkill(rawName)) {
      throw new Error(`Unknown skill: ${rawName}`);
    }
    if (!selectedNames.includes(rawName)) {
      selectedNames.push(rawName);
    }
  }

  const agentsRoot = path.join(baseDir, '.agents', 'skills');
  const agentsEntries = selectedNames.map(buildSkillEntry);
  const agentsPlan = await stageSkillFiles(agentsRoot, agentsEntries, {
    skipIfModified: options.skipIfModified,
  });

  const claudeDotDir = path.join(baseDir, '.claude');
  const claudeDotStats = await inspect(claudeDotDir);
  const claudeEntries = agentsEntries.filter((entry) => shouldMirrorToClaude(entry.name));
  const shouldInstallClaude =
    claudeEntries.length > 0 &&
    (options.claude === true || (claudeDotStats !== undefined && claudeDotStats.isDirectory()));

  const plans: Array<{ root: string; dirs: string[]; pending: Map<string, string> }> = [
    { root: agentsRoot, ...agentsPlan },
  ];

  if (shouldInstallClaude) {
    const claudeRoot = path.join(claudeDotDir, 'skills');
    const claudePlan = await stageSkillFiles(claudeRoot, claudeEntries, {
      skipIfModified: options.skipIfModified,
    });
    plans.push({ root: claudeRoot, ...claudePlan });
  }

  if (options.check) {
    const missing = plans.reduce((sum, plan) => sum + plan.pending.size, 0);
    if (missing > 0) {
      throw new Error(`Skills check failed: ${missing} missing file(s)`);
    }
    return {
      added: 0,
      roots: plans.map((plan) => plan.root),
      installedSkills: selectedNames,
      checkedOnly: true,
    };
  }

  let added = 0;
  const roots: string[] = [];
  for (const plan of plans) {
    added += await commitStagedFiles(plan.dirs, plan.pending);
    roots.push(plan.root);
  }
  return { added, roots, installedSkills: selectedNames, checkedOnly: false };
}

/**
 * Installs `.agents/skills/bates/SKILL.md` and, when `.claude/` exists (or `claude: true`),
 * `.claude/skills/bates/SKILL.md`. Rejects symlinked directories and refuses to overwrite
 * locally modified files unless `skipIfModified` is set.
 */
export async function installBatesSkill(
  baseDir: string,
  options: InstallBatesSkillOptions = {},
): Promise<{ added: number; roots: string[] }> {
  const { added, roots } = await installSkills(baseDir, {
    names: [BATES_SKILL_NAME],
    claude: options.claude,
    skipIfModified: options.skipIfModified,
  });
  return { added, roots };
}

function formatSkillsList(): string {
  const compressionLines = COMPRESSION_SKILLS.map((name) => {
    const manifest = getCompressionSkillManifest(name);
    const repoSlug = manifest.upstream_repo.replace(/^https:\/\/github\.com\//, '');
    return `${repoSlug}@${manifest.commit_sha}\n${name}`;
  });
  return [
    BATES_SKILL_NAME,
    `cursor/plugins@${PSTACK_REVISION}`,
    ...PSTACK_SKILLS,
    ...compressionLines,
  ].join('\n');
}

export async function runSkills(args: string[], cwd: string, print: (line: string) => void) {
  let claudeFlag = false;
  let checkFlag = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--claude') {
      claudeFlag = true;
    } else if (arg === '--check') {
      checkFlag = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option for skills: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const [action = 'list', selection] = positional;
  if (action === 'list' && !selection && !claudeFlag && !checkFlag) {
    print(formatSkillsList());
    return 0;
  }

  const isKnownSelection = !selection || isKnownSkill(selection);

  if (action === 'show' && positional.length === 2 && selection && isKnownSkill(selection) && !claudeFlag && !checkFlag) {
    const entry = buildSkillEntry(selection);
    const markdown = entry.files['SKILL.md'];
    if (markdown === undefined) {
      throw new Error(`Skill ${selection} is missing SKILL.md`);
    }
    print(markdown);
    return 0;
  }

  if (positional.length > 2 || !isKnownSelection || action !== 'install') {
    throw new Error(
      'Usage: b8s skills list | b8s skills show <name> | b8s skills install [name] [--claude] [--check]',
    );
  }

  const result = await installSkills(cwd, {
    names: selection ? [selection] : undefined,
    claude: claudeFlag,
    check: checkFlag,
  });

  if (result.checkedOnly) {
    print(
      `Skills check passed in ${result.roots.join(' and ')} (0 files missing, pstack@${PSTACK_REVISION})`,
    );
    return 0;
  }

  print(
    `${result.added} files added in ${result.roots.join(' and ')} (pstack@${PSTACK_REVISION})`,
  );
  return 0;
}
