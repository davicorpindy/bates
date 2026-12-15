import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runCli } from './index.js';

it('installs pinned skills offline, rejects traversal and preserves local edits', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'b8s-skills-'));
  const lines: string[] = [];
  const stdout = (line: string) => lines.push(line);
  const run = (...args: string[]) => runCli(['skills', ...args], {cwd, stdout, stderr: stdout});
  try {
    expect(await run('list')).toBe(0);
    expect(lines[0]).toContain('poteto-mode');
    expect(await run('install', '../bad')).toBe(1);
    const dir = join(cwd,'.agents');
    await symlink(cwd, dir, 'junction');
    expect(await run('install')).toBe(1);
    await rm(dir);
    expect(await run('install')).toBe(0);
    const worker = join(dir,'skills','poteto-mode','worker.md');
    expect(await readFile(worker,'utf8')).toContain('operator');
    expect(await run('install')).toBe(0);
    expect(lines.at(-1)).toContain('0 files added');
    await writeFile(worker,'local');
    expect(await run('install')).toBe(1);
    expect(await readFile(worker,'utf8')).toBe('local');
  } finally {
    await rm(cwd, {recursive:true,force:true});
  }
});
