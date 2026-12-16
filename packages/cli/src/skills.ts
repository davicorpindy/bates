import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PSTACK_REVISION, PSTACK_SKILLS, skillFiles } from '@bates/mcp';
import { BATES_SKILL_MD, BATES_SKILL_NAME } from './bates-skill.js';

const ALL_SKILLS = [BATES_SKILL_NAME, ...PSTACK_SKILLS] as const;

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

export interface InstallBatesSkillOptions {
  claude?: boolean | undefined;
  skipIfModified?: boolean | undefined;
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
  const batesEntry = [{ name: BATES_SKILL_NAME, files: { 'SKILL.md': BATES_SKILL_MD } }];
  const agentsRoot = path.join(baseDir, '.agents', 'skills');
  const agentsPlan = await stageSkillFiles(agentsRoot, batesEntry, {
    skipIfModified: options.skipIfModified,
  });

  const claudeDotDir = path.join(baseDir, '.claude');
  const claudeDotStats = await inspect(claudeDotDir);
  const shouldInstallClaude =
    options.claude === true || (claudeDotStats !== undefined && claudeDotStats.isDirectory());

  const plans: Array<{ root: string; dirs: string[]; pending: Map<string, string> }> = [
    { root: agentsRoot, ...agentsPlan },
  ];

  if (shouldInstallClaude) {
    const claudeRoot = path.join(claudeDotDir, 'skills');
    const claudePlan = await stageSkillFiles(claudeRoot, batesEntry, {
      skipIfModified: options.skipIfModified,
    });
    plans.push({ root: claudeRoot, ...claudePlan });
  }

  let added = 0;
  const roots: string[] = [];
  for (const plan of plans) {
    added += await commitStagedFiles(plan.dirs, plan.pending);
    roots.push(plan.root);
  }
  return { added, roots };
}

export async function runSkills(args: string[], cwd: string, print: (line: string) => void) {
  let claudeFlag = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === '--claude') {
      claudeFlag = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option for skills: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const [action = 'list', selection] = positional;
  if (action === 'list' && !selection && !claudeFlag) {
    print(`${BATES_SKILL_NAME}\ncursor/plugins@${PSTACK_REVISION}\n${PSTACK_SKILLS.join('\n')}`);
    return 0;
  }

  const selectedPstack = PSTACK_SKILLS.filter((name) => !selection || name === selection);
  const includeBates = !selection || selection === BATES_SKILL_NAME;
  const isKnownSelection = !selection || ALL_SKILLS.some((name) => name === selection);

  if (positional.length > 2 || !isKnownSelection || action !== 'install') {
    throw new Error('Usage: b8s skills list | b8s skills install [name] [--claude]');
  }

  const agentsRoot = path.join(cwd, '.agents', 'skills');
  const agentsEntries: Array<{ name: string; files: Record<string, string> }> = [
    ...selectedPstack.map((name) => ({ name, files: skillFiles(name) })),
    ...(includeBates ? [{ name: BATES_SKILL_NAME, files: { 'SKILL.md': BATES_SKILL_MD } }] : []),
  ];

  const agentsPlan = await stageSkillFiles(agentsRoot, agentsEntries);

  const claudeDotDir = path.join(cwd, '.claude');
  const claudeDotStats = await inspect(claudeDotDir);
  const shouldInstallClaude =
    includeBates &&
    (claudeFlag || (claudeDotStats !== undefined && claudeDotStats.isDirectory()));

  let claudePlan: { dirs: string[]; pending: Map<string, string> } | undefined;
  const claudeRoot = path.join(claudeDotDir, 'skills');
  if (shouldInstallClaude) {
    claudePlan = await stageSkillFiles(claudeRoot, [
      { name: BATES_SKILL_NAME, files: { 'SKILL.md': BATES_SKILL_MD } },
    ]);
  }

  let added = await commitStagedFiles(agentsPlan.dirs, agentsPlan.pending);
  if (claudePlan) {
    added += await commitStagedFiles(claudePlan.dirs, claudePlan.pending);
  }

  const claudeNote = shouldInstallClaude ? ` and ${claudeRoot}` : '';
  print(`${added} files added in ${agentsRoot}${claudeNote} (pstack@${PSTACK_REVISION})`);
  return 0;
}
