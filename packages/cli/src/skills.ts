import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PSTACK_REVISION, PSTACK_SKILLS, skillFiles } from '@bureauhaus/mcp';

async function inspect(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function runSkills(args: string[], cwd: string, print: (line: string) => void) {
  const [action = 'list', selection] = args;
  if (action === 'list' && !selection) {
    print(`cursor/plugins@${PSTACK_REVISION}\n${PSTACK_SKILLS.join('\n')}`);
    return 0;
  }
  const selected = PSTACK_SKILLS.filter(name => !selection || name === selection);
  if (args.length > 2 || !selected.length || action !== 'install') {
    throw new Error('Usage: b8s skills list | b8s skills install [name]');
  }
  const root = path.join(cwd, '.agents', 'skills');
  const dirs = [path.dirname(root), root, ...selected.map(name => path.join(root, name))];
  for (const dir of dirs) {
    const stats = await inspect(dir);
    if (stats && !stats.isDirectory()) throw new Error(`Expected real directory: ${dir}`);
  }
  const pending = new Map<string,string>();
  for (const name of selected) {
    for (const [file, text] of Object.entries(skillFiles(name))) {
      const target = path.join(root, name, file);
      const stats = await inspect(target);
      if (!stats) pending.set(target, text);
      else if (!stats.isFile() || await readFile(target, 'utf8') !== text) {
        throw new Error(`Refusing to overwrite ${target}`);
      }
    }
  }
  for (const dir of dirs) await mkdir(dir, {recursive:true});
  for (const [target, text] of pending) await writeFile(target, text, {flag:'wx'});
  print(`${pending.size} files added in ${root} at ${PSTACK_REVISION}`);
  return 0;
}
