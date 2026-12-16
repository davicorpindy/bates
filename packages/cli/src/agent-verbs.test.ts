import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  loadProjectsRegistry,
  type ActorContext,
} from '@bates/core';
import { runCli } from './index.js';

const USER_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator',
};

// Minimal valid 1x1 PNG bytes
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const tempDirs: string[] = [];
const originalProjectsFile = process.env.BATES_PROJECTS_FILE;
const originalAuthTokenDir = process.env.BATES_AUTH_TOKEN_DIR;
const originalBatesAgent = process.env.BATES_AGENT;
const originalKanvasAgent = process.env.KANVAS_AGENT;

beforeEach(async () => {
  const regDir = await makeTempDir('bates-verbs-reg-');
  process.env.BATES_PROJECTS_FILE = path.join(regDir, 'projects.json');
  process.env.BATES_AUTH_TOKEN_DIR = path.join(regDir, 'auth');
  delete process.env.BATES_AGENT;
  delete process.env.KANVAS_AGENT;
});

afterEach(async () => {
  if (originalProjectsFile === undefined) {
    delete process.env.BATES_PROJECTS_FILE;
  } else {
    process.env.BATES_PROJECTS_FILE = originalProjectsFile;
  }
  if (originalAuthTokenDir === undefined) {
    delete process.env.BATES_AUTH_TOKEN_DIR;
  } else {
    process.env.BATES_AUTH_TOKEN_DIR = originalAuthTokenDir;
  }
  if (originalBatesAgent === undefined) {
    delete process.env.BATES_AGENT;
  } else {
    process.env.BATES_AGENT = originalBatesAgent;
  }
  if (originalKanvasAgent === undefined) {
    delete process.env.KANVAS_AGENT;
  } else {
    process.env.KANVAS_AGENT = originalKanvasAgent;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bates-verbs-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function execCli(
  argv: string[],
  cwd: string,
  stdin?: string,
): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    cwd,
    stdin,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

function openDirectStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
  });
}

describe('Kanvas-parity b8s agent CLI verbs', () => {
  it('runs the full CLI loop: add-group -> propose -> batch -> edit -> depend/undepend -> withdraw -> start -> ask -> note -> pause -> finish', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, '.bates', 'bates.db');

    expect((await execCli(['init', '--dir', workDir, '--name', 'Loop Board'], workDir)).code).toBe(0);

    // 1. add-group (explicit prefix + idempotent re-run)
    const grpRes = await execCli(
      ['add-group', 'State Machine', '--prefix', 'SM', '--db', dbPath, '--json'],
      workDir,
    );
    expect(grpRes.code).toBe(0);
    const grpParsed = JSON.parse(grpRes.stdout.join('\n')) as {
      group: { id: string; prefix: string; name: string };
      created: boolean;
    };
    expect(grpParsed.created).toBe(true);
    expect(grpParsed.group.prefix).toBe('SM');

    const grpDup = await execCli(['add-group', 'state machine', '--db', dbPath, '--json'], workDir);
    expect(grpDup.code).toBe(0);
    expect((JSON.parse(grpDup.stdout.join('\n')) as { created: boolean }).created).toBe(false);

    // 2. propose with --stdin and --group
    const prop1 = await execCli(
      ['propose', 'Guard transitions', '--group', 'SM', '--stdin', '--as', 'claude', '--db', dbPath, '--json'],
      workDir,
      '  Enforce column transitions.\r\nDone when tested.  ',
    );
    expect(prop1.code).toBe(0);
    const prop1Data = JSON.parse(prop1.stdout.join('\n')) as {
      card: { id: string; display_id: string; column: string; description: string };
    };
    expect(prop1Data.card.display_id).toBe('SM-01');
    expect(prop1Data.card.column).toBe('backlog');
    expect(prop1Data.card.description).toBe('Enforce column transitions.\nDone when tested.');

    // 3. propose with --file and --deps using display_id SM-01
    const descFile = path.join(workDir, 'spec.md');
    await fs.writeFile(descFile, 'Follow-up task description\n', 'utf8');
    const prop2 = await execCli(
      ['propose', 'Add CLI tests', '--group', 'SM', '--file', descFile, '--deps', 'SM-01', '--db', dbPath, '--json'],
      workDir,
    );
    expect(prop2.code).toBe(0);
    const prop2Data = JSON.parse(prop2.stdout.join('\n')) as {
      card: { id: string; display_id: string };
      depends_on: string[];
    };
    expect(prop2Data.card.display_id).toBe('SM-02');
    expect(prop2Data.depends_on).toEqual([prop1Data.card.id]);

    // 4. batch with --stdin (groups + tasks referencing earlier batch title + existing display_id)
    const batchPayload = JSON.stringify({
      groups: ['Flight Tests'],
      tasks: [
        {
          title: 'Build harness',
          group: 'Flight Tests',
          desc: 'Creates automated harness.',
          deps: ['SM-01'],
        },
        {
          title: 'Run smoke flight',
          group: 'Flight Tests',
          description: 'Runs flight verification.',
          depends_on: ['Build harness'],
        },
        {
          title: 'Disposable proposal',
          group: 'SM',
        },
      ],
    });
    const batchRes = await execCli(['batch', '--stdin', '--db', dbPath, '--json'], workDir, batchPayload);
    expect(batchRes.code).toBe(0);
    const batchParsed = JSON.parse(batchRes.stdout.join('\n')) as {
      groups: Array<{ prefix: string; name: string }>;
      cards: Array<{ id: string; display_id: string; title: string }>;
    };
    expect(batchParsed.groups).toHaveLength(1);
    expect(batchParsed.groups[0]?.prefix).toBe('FT');
    expect(batchParsed.cards.map((c) => c.display_id)).toEqual(['FT-01', 'FT-02', 'SM-03']);

    // Atomic batch rollback on invalid dependency
    const badBatch = await execCli(
      ['batch', '--stdin', '--db', dbPath],
      workDir,
      JSON.stringify([{ title: 'Should rollback', deps: ['NOPE-99'] }]),
    );
    expect(badBatch.code).toBe(1);

    // 5. edit proposal by display_id (SM-01) with -m note, then withdraw SM-03
    const editProp = await execCli(
      ['edit', 'SM-01', '--title', 'Guard all transitions', '--desc', 'Updated spec', '-m', 'Clarified scope', '--as', 'claude', '--db', dbPath],
      workDir,
    );
    expect(editProp.code).toBe(0);
    expect(editProp.stdout.join('\n')).toContain('SM-01');

    const withdrawRes = await execCli(['withdraw', 'SM-03', '--db', dbPath], workDir);
    expect(withdrawRes.code).toBe(0);
    expect(withdrawRes.stdout.join('\n')).toContain('Withdrew SM-03');

    // 6. depend / undepend by display_id + cycle rejection
    expect((await execCli(['undepend', 'SM-02', 'SM-01', '--db', dbPath], workDir)).code).toBe(0);
    expect((await execCli(['depend', 'SM-02', 'SM-01', '--db', dbPath], workDir)).code).toBe(0);
    const cycleRes = await execCli(['depend', 'SM-01', 'SM-02', '--db', dbPath], workDir);
    expect(cycleRes.code).toBe(1);

    // Approve SM-01 and SM-02 as human operator
    const store = openDirectStore(dbPath);
    try {
      await store.approveProposal({ card_id: prop1Data.card.id }, USER_ACTOR);
      await store.approveProposal({ card_id: prop2Data.card.id }, USER_ACTOR);
    } finally {
      await store.close();
    }

    // 7. edit guard on approved card + withdraw guard on approved card
    const editApproved = await execCli(
      ['edit', 'SM-01', '--title', 'Sneaky rewrite', '--as', 'claude', '--db', dbPath],
      workDir,
    );
    expect(editApproved.code).toBe(1);
    expect(editApproved.stderr.join('\n')).toContain('cannot edit title or description');

    const withdrawApproved = await execCli(['withdraw', 'SM-01', '--db', dbPath], workDir);
    expect(withdrawApproved.code).toBe(1);

    // 8. start SM-01 with plan note, ask human, note clears waiting_for_human, pause, restart, finish
    process.env.KANVAS_AGENT = 'codex';
    const startRes = await execCli(['start', 'SM-01', '-m', 'Plan: verify transitions', '--db', dbPath], workDir);
    expect(startRes.code).toBe(0);
    expect(startRes.stdout.join('\n')).toContain('as codex');

    const askRes = await execCli(['ask', 'SM-01', 'Keep strict error code?', '--db', dbPath], workDir);
    expect(askRes.code).toBe(0);
    expect(askRes.stdout.join('\n')).toContain('Waiting for you on SM-01');

    const storeCheck = openDirectStore(dbPath);
    try {
      const askedCard = await storeCheck.getCardOrThrow(prop1Data.card.id);
      expect(askedCard.waiting_for_human).toBe(true);
      expect(askedCard.question_text).toBe('Keep strict error code?');
    } finally {
      await storeCheck.close();
    }

    const noteRes = await execCli(['note', 'SM-01', 'Yes, keep strict error codes.', '--db', dbPath], workDir);
    expect(noteRes.code).toBe(0);
    expect(noteRes.stdout.join('\n')).toContain('cleared waiting_for_human');

    const pauseRes = await execCli(['pause', 'SM-01', '-m', 'Pausing for lunch', '--db', dbPath], workDir);
    expect(pauseRes.code).toBe(0);
    expect(pauseRes.stdout.join('\n')).toContain('-> ready');

    // Restart and finish to review
    expect((await execCli(['start', 'SM-01', '--db', dbPath], workDir)).code).toBe(0);
    const finishRes = await execCli(
      ['finish', 'SM-01', '--stdin', '--db', dbPath],
      workDir,
      'Implemented strict transition guards; all unit tests pass.',
    );
    expect(finishRes.code).toBe(0);
    expect(finishRes.stdout.join('\n')).toContain('-> review');
  });

  it('supports start --takeover on human-started tasks and Verified YOLO finish with real git commits + stop-before notices', async () => {
    const repoDir = await makeTempDir('bates-yolo-cli-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@bates.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Bates Test'], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();

    const dbPath = path.join(repoDir, '.bates', 'bates.db');
    expect((await execCli(['init', '--dir', repoDir, '--name', 'YOLO Board'], repoDir)).code).toBe(0);

    const store = openDirectStore(dbPath);
    let midCardId = '';
    let midFailCardId = '';
    let stopCardId = '';
    try {
      await store.upsertBoardMeta(
        {
          name: 'YOLO Board',
          config_json: JSON.stringify({
            receipt_policy: { allowed_modes: ['verified'] },
          }),
        },
        USER_ACTOR,
      );
      await store.createGroup({ name: 'Engine', prefix: 'EN' }, USER_ACTOR);
      const midOk = await store.createCard(
        { title: 'Human started mid task', group_id: 'EN', column: 'in_progress' },
        USER_ACTOR,
      );
      midCardId = midOk.card.id;
      const midNoReceipt = await store.createCard(
        { title: 'Mid task without receipt', group_id: 'EN', column: 'ready', depends_on: [midCardId] },
        USER_ACTOR,
      );
      midFailCardId = midNoReceipt.card.id;
      const yoloTarget = await store.createCard(
        { title: 'Final YOLO target', group_id: 'EN', column: 'ready', depends_on: [midFailCardId] },
        USER_ACTOR,
      );
      const stopBefore = await store.createCard(
        { title: 'Deploy gate', group_id: 'EN', column: 'ready', depends_on: [midCardId] },
        USER_ACTOR,
      );
      stopCardId = stopBefore.card.id;
      await store.setYoloMode({ card_id: yoloTarget.card.id, yolo_mode: 'yolo' }, USER_ACTOR);
      await store.setYoloMode({ card_id: stopCardId, yolo_mode: 'yolo_before' }, USER_ACTOR);
    } finally {
      await store.close();
    }

    // Cannot claim human-started task without --takeover
    const noTakeover = await execCli(['start', 'EN-01', '--as', 'claude', '--db', dbPath], repoDir);
    expect(noTakeover.code).toBe(1);

    // With --takeover, succeeds and finish with --commit + --branch auto-completes EN-01 and reports reached_stop_before_ids (EN-04)
    expect((await execCli(['start', 'EN-01', '--takeover', '--as', 'claude', '--db', dbPath], repoDir)).code).toBe(0);
    const finishAuto = await execCli(
      ['finish', 'EN-01', '-m', 'Verified commit on main', '--commit', headSha, '--branch', 'main', '--as', 'claude', '--db', dbPath],
      repoDir,
    );
    expect(finishAuto.code).toBe(0);
    const finishAutoOut = finishAuto.stdout.join('\n');
    expect(finishAutoOut).toContain('-> done (yolo: auto_done)');
    expect(finishAutoOut).toContain('EN-04');

    // Intermediate YOLO task EN-02 without receipt escalates to review (fail-closed)
    expect((await execCli(['start', 'EN-02', '--as', 'claude', '--db', dbPath], repoDir)).code).toBe(0);
    const finishEsc = await execCli(
      ['finish', 'EN-02', '-m', 'Finished without receipt', '--as', 'claude', '--db', dbPath],
      repoDir,
    );
    expect(finishEsc.code).toBe(0);
    const finishEscOut = finishEsc.stdout.join('\n');
    expect(finishEscOut).toContain('-> review (yolo: escalated_to_review)');
    expect(finishEscOut).toContain('no proof-of-work receipt provided');
  });

  it('validates attach magic bytes / SVG / size limits and close unregisters without deleting DB', async () => {
    const workDir = await makeTempDir();
    const dbPath = path.join(workDir, '.bates', 'bates.db');

    expect((await execCli(['init', '--dir', workDir, '--name', 'Attach Board'], workDir)).code).toBe(0);

    const store = openDirectStore(dbPath);
    let cardId = '';
    let doneId = '';
    try {
      await store.createGroup({ name: 'UI', prefix: 'UI' }, USER_ACTOR);
      cardId = (await store.createCard({ title: 'Render view', group_id: 'UI', column: 'ready' }, USER_ACTOR)).card.id;
      doneId = (await store.createCard({ title: 'Already done', group_id: 'UI', column: 'done' }, USER_ACTOR)).card.id;
    } finally {
      await store.close();
    }

    const validPng = path.join(workDir, 'shot.png');
    await fs.writeFile(validPng, VALID_PNG_BYTES);
    const attachOk = await execCli(
      ['attach', 'UI-01', validPng, '-m', 'Screenshot', '--as', 'claude', '--db', dbPath, '--json'],
      workDir,
    );
    expect(attachOk.code).toBe(0);
    const attachData = JSON.parse(attachOk.stdout.join('\n')) as {
      artifact: { id: string; mime_type: string; sha256: string };
      note: { attachment_ids: string[] };
    };
    expect(attachData.artifact.mime_type).toBe('image/png');
    expect(attachData.note.attachment_ids).toEqual([attachData.artifact.id]);
    await expect(
      fs.stat(path.join(workDir, '.bates', 'artifacts', attachData.artifact.sha256)),
    ).resolves.toBeDefined();

    // Corrupt PNG rejected
    const badPng = path.join(workDir, 'fake.png');
    await fs.writeFile(badPng, Buffer.from('not-a-png'));
    expect((await execCli(['attach', cardId, badPng, '--db', dbPath], workDir)).code).toBe(1);

    // SVG rejected
    const svgPath = path.join(workDir, 'evil.svg');
    await fs.writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await execCli(['attach', cardId, svgPath, '--db', dbPath], workDir)).code).toBe(1);

    // > 10 MiB rejected
    const hugePng = path.join(workDir, 'huge.png');
    const hugeBuf = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
    VALID_PNG_BYTES.copy(hugeBuf);
    await fs.writeFile(hugePng, hugeBuf);
    expect((await execCli(['attach', cardId, hugePng, '--db', dbPath], workDir)).code).toBe(1);

    // Done card refused
    expect((await execCli(['attach', doneId, validPng, '--db', dbPath], workDir)).code).toBe(1);

    // close unregisters project from registry WITHOUT deleting .bates/bates.db
    const beforeReg = await loadProjectsRegistry();
    expect(beforeReg.projects).toHaveLength(1);
    const closeRes = await execCli(['close'], workDir);
    expect(closeRes.code).toBe(0);
    expect(closeRes.stdout.join('\n')).toContain('db preserved');
    const afterReg = await loadProjectsRegistry();
    expect(afterReg.projects).toHaveLength(0);
    await expect(fs.stat(dbPath)).resolves.toBeDefined();
  });
});
