#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const NPM_PACKAGE_NAME = '@bureauhaus/cli';
const UNSAFE_WINDOWS_SHELL_ARG_PATTERN = /[&|<>^%!"';`\r\n]/;
const MANUAL_FALLBACK_HINT =
  'Manual fallback: run `npm install && npm run build && npm run build:web && npm link --workspace=@bureauhaus/cli`.';

function parseArgs(argv) {
  let repo = null;
  let noLink = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-link') {
      noLink = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--repo') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --repo');
      }
      repo = next;
      i += 1;
    } else if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length);
      if (!repo) {
        throw new Error('Missing value for --repo');
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!repo) {
    throw new Error('Missing required --repo <dir> argument');
  }

  const repoDir = path.resolve(repo);
  if (!fs.existsSync(repoDir) || !fs.statSync(repoDir).isDirectory()) {
    throw new Error(`Repository directory does not exist: ${repoDir}`);
  }

  return { repoDir, noLink, dryRun };
}

function runNpmStep(npmCmd, args, repoDir, dryRun) {
  for (const arg of args) {
    if (UNSAFE_WINDOWS_SHELL_ARG_PATTERN.test(arg)) {
      return {
        exitCode: 1,
        detail: `Refused to invoke "${npmCmd}" with disallowed shell metacharacters in argument: ${arg}`,
      };
    }
  }

  process.stdout.write(`Running: ${npmCmd} ${args.join(' ')}\n`);
  if (dryRun) {
    return { exitCode: 0, detail: '' };
  }

  const result = spawnSync(npmCmd, args, {
    cwd: repoDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) {
    const err = result.error;
    const code =
      'code' in err && typeof err.code === 'string' && err.code.length > 0
        ? err.code
        : null;
    const detail =
      code && !err.message.includes(code) ? `${err.message} (${code})` : err.message;
    return {
      exitCode: typeof result.status === 'number' && result.status !== 0 ? result.status : 1,
      detail,
    };
  }

  if (result.status !== 0) {
    const detail = result.signal
      ? `terminated by signal ${result.signal}`
      : `exited with status ${String(result.status ?? 1)}`;
    return {
      exitCode: result.status ?? 1,
      detail,
    };
  }

  return { exitCode: 0, detail: '' };
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    process.stderr.write(
      'Usage: node scripts/update-steps.mjs --repo <dir> [--no-link] [--dry-run]\n',
    );
    process.exit(1);
  }

  const { repoDir, noLink, dryRun } = parsed;
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  const requiredSteps = [['install'], ['run', 'build'], ['run', 'build:web']];
  for (const args of requiredSteps) {
    const res = runNpmStep(npmCmd, args, repoDir, dryRun);
    if (res.exitCode !== 0) {
      process.stderr.write(
        `Update step failed (${npmCmd} ${args.join(' ')}): ${res.detail}\n`,
      );
      process.stderr.write(`${MANUAL_FALLBACK_HINT}\n`);
      process.exit(res.exitCode);
    }
  }

  if (!noLink) {
    const linkArgs = ['link', `--workspace=${NPM_PACKAGE_NAME}`];
    const linkRes = runNpmStep(npmCmd, linkArgs, repoDir, dryRun);
    if (linkRes.exitCode !== 0) {
      process.stderr.write(
        `Warning: npm link --workspace=${NPM_PACKAGE_NAME} exited ${String(linkRes.exitCode)}; run it manually if b8s/bureauhaus shims need refreshing.\n`,
      );
    }
  }
}

main();
