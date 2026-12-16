import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { runCli } from './index.js';

it('installs pinned skills offline, rejects traversal and preserves local edits', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'b8s-skills-'));
  const lines: string[] = [];
  const stdout = (line: string) => lines.push(line);
  const run = (...args: string[]) => runCli(['skills', ...args], { cwd, stdout, stderr: stdout });
  try {
    expect(await run('list')).toBe(0);
    expect(lines[0]).toContain('bates');
    expect(lines[0]).toContain('poteto-mode');
    expect(await run('install', '../bad')).toBe(1);
    const dir = join(cwd, '.agents');
    await symlink(cwd, dir, 'junction');
    expect(await run('install')).toBe(1);
    await rm(dir);
    expect(await run('install')).toBe(0);
    const worker = join(dir, 'skills', 'poteto-mode', 'worker.md');
    expect(await readFile(worker, 'utf8')).toContain('operator');
    const batesSkill = join(dir, 'skills', 'bates', 'SKILL.md');
    expect(await readFile(batesSkill, 'utf8')).toContain('SPDX-License-Identifier: Apache-2.0 AND MIT');
    expect(await run('install')).toBe(0);
    expect(lines.at(-1)).toContain('0 files added');
    await writeFile(worker, 'local');
    expect(await run('install')).toBe(1);
    expect(await readFile(worker, 'utf8')).toBe('local');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('installs bates SKILL.md matching repo .agents/skills/bates/SKILL.md and supports --claude / .claude detection', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'b8s-bates-skill-'));
  const lines: string[] = [];
  const stdout = (line: string) => lines.push(line);
  const run = (...args: string[]) => runCli(['skills', ...args], { cwd, stdout, stderr: stdout });

  try {
    expect(await run('install', 'bates', '--claude')).toBe(0);
    const repoSkillPath = resolve(
      fileURLToPath(import.meta.url),
      '..',
      '..',
      '..',
      '..',
      '.agents',
      'skills',
      'bates',
      'SKILL.md',
    );
    const repoSkill = await readFile(repoSkillPath, 'utf8');
    const agentsSkill = await readFile(join(cwd, '.agents', 'skills', 'bates', 'SKILL.md'), 'utf8');
    const claudeSkill = await readFile(join(cwd, '.claude', 'skills', 'bates', 'SKILL.md'), 'utf8');
    expect(agentsSkill).toBe(repoSkill);
    expect(claudeSkill).toBe(repoSkill);
    expect(agentsSkill).toContain('Copyright (c) 2026 XMihura');
    expect(agentsSkill).toContain('THIRD_PARTY_NOTICES.md');
    expect(agentsSkill).toContain('## Groups & Workstreams');
    expect(agentsSkill).toContain('board_snapshot.groups');
    expect(agentsSkill).toContain('Ungrouped');

    // Auto-detects existing .claude/ directory without --claude flag
    const cwd2 = await mkdtemp(join(tmpdir(), 'b8s-bates-claude-dir-'));
    try {
      await mkdir(join(cwd2, '.claude'));
      expect(
        await runCli(['skills', 'install', 'bates'], { cwd: cwd2, stdout, stderr: stdout }),
      ).toBe(0);
      const autoClaude = await readFile(join(cwd2, '.claude', 'skills', 'bates', 'SKILL.md'), 'utf8');
      expect(autoClaude).toBe(repoSkill);
    } finally {
      await rm(cwd2, { recursive: true, force: true });
    }

    // b8s init installs .agents/skills/bates/SKILL.md and preserves custom edits on re-init
    const cwd3 = await mkdtemp(join(tmpdir(), 'b8s-bates-init-skill-'));
    try {
      const regDir = await mkdtemp(join(tmpdir(), 'b8s-bates-init-reg-'));
      const prevProj = process.env.BATES_PROJECTS_FILE;
      const prevAuth = process.env.BATES_AUTH_TOKEN_DIR;
      process.env.BATES_PROJECTS_FILE = join(regDir, 'projects.json');
      process.env.BATES_AUTH_TOKEN_DIR = join(regDir, 'auth');
      try {
        expect(await runCli(['init', '--dir', cwd3, '--name', 'Skill Init'], { cwd: cwd3, stdout, stderr: stdout })).toBe(0);
        const initSkillPath = join(cwd3, '.agents', 'skills', 'bates', 'SKILL.md');
        expect(await readFile(initSkillPath, 'utf8')).toBe(repoSkill);
        await writeFile(initSkillPath, 'custom local skill', 'utf8');
        expect(await runCli(['init', '--dir', cwd3, '--name', 'Skill Init'], { cwd: cwd3, stdout, stderr: stdout })).toBe(0);
        expect(await readFile(initSkillPath, 'utf8')).toBe('custom local skill');
      } finally {
        if (prevProj === undefined) delete process.env.BATES_PROJECTS_FILE;
        else process.env.BATES_PROJECTS_FILE = prevProj;
        if (prevAuth === undefined) delete process.env.BATES_AUTH_TOKEN_DIR;
        else process.env.BATES_AUTH_TOKEN_DIR = prevAuth;
        await rm(regDir, { recursive: true, force: true });
      }
    } finally {
      await rm(cwd3, { recursive: true, force: true });
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
