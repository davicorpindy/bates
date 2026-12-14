import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BureauhausError,
  SqliteStore,
  type ActorContext,
  type Decision,
} from '@bureauhaus/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CODEX_BUDGET_BYTES,
  compilePolicyFiles,
  sha256Hex,
} from './compiler.js';
import { reconcilePolicyFiles } from './reconciler.js';

const FIXED_ISO = '2026-12-14T02:00:00.000Z';

const TEST_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator-1',
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-policy-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeDecision(
  overrides: Partial<Decision> & Pick<Decision, 'id' | 'title' | 'rule_key' | 'rule_value'>,
): Decision {
  return {
    rationale: 'Keep invariants crisp and verifiable.',
    scope: 'global',
    scope_target: null,
    rule_kind: 'invariant',
    status: 'active',
    conflicts_with_id: null,
    review_after: null,
    source_hash: null,
    proposed_by_actor_type: 'user',
    proposed_by_actor_id: 'operator-1',
    approved_by: 'operator-1',
    approved_at: FIXED_ISO,
    version: 1,
    created_at: FIXED_ISO,
    updated_at: FIXED_ISO,
    ...overrides,
  };
}

async function seedActiveDecision(
  store: SqliteStore,
  input: {
    title: string;
    rationale: string;
    scope: Decision['scope'];
    scope_target?: string | null;
    rule_kind: string;
    rule_key: string;
    rule_value: string;
  },
): Promise<Decision> {
  const proposed = await store.proposeDecision(
    {
      title: input.title,
      rationale: input.rationale,
      scope: input.scope,
      scope_target: input.scope_target ?? null,
      rule_kind: input.rule_kind,
      rule_key: input.rule_key,
      rule_value: input.rule_value,
    },
    TEST_ACTOR,
  );
  const approved = await store.updateDecision(
    {
      id: proposed.decision.id,
      expected_version: proposed.decision.version,
      status: 'active',
      approved_by: TEST_ACTOR.actor_id,
      approved_at: FIXED_ISO,
    },
    TEST_ACTOR,
  );
  return approved.decision;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) =>
      fs.rm(dir, { recursive: true, force: true }),
    ),
  );
});

describe('compilePolicyFiles', () => {
  it('compiles byte-identical output across shuffled decision inputs and filters inactive rules', () => {
    const decisions: Decision[] = [
      makeDecision({
        id: 'dec_model_1',
        title: 'Model rule for flash',
        scope: 'model',
        scope_target: 'flash',
        rule_kind: 'routing',
        rule_key: 'max_diff_lines',
        rule_value: '400',
      }),
      makeDecision({
        id: 'dec_dept_1',
        title: 'Core WIP cap',
        scope: 'department',
        scope_target: 'core',
        rule_kind: 'wip_limit',
        rule_key: 'dept_wip',
        rule_value: '3',
      }),
      makeDecision({
        id: 'dec_repo_1',
        title: 'Require strict typecheck',
        scope: 'repo',
        scope_target: 'bureauhaus',
        rule_kind: 'verification',
        rule_key: 'typecheck_gate',
        rule_value: 'strict',
      }),
      makeDecision({
        id: 'dec_global_b',
        title: 'Strict tests before done',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'tests_before_done',
        rule_value: 'true',
      }),
      makeDecision({
        id: 'dec_global_a',
        title: 'No silent fallbacks',
        scope: 'global',
        rule_kind: 'invariant',
        rule_key: 'fail_closed',
        rule_value: 'true',
        rationale:
          'All policy gates must fail closed on schema, budget, or receipt validation errors.\nNever mask broken checks with fallback defaults.',
      }),
      makeDecision({
        id: 'dec_proposed_ignored',
        title: 'Unapproved rule',
        scope: 'global',
        rule_kind: 'invariant',
        rule_key: 'ignored_proposed',
        rule_value: 'true',
        status: 'proposed',
      }),
      makeDecision({
        id: 'dec_retired_ignored',
        title: 'Retired rule',
        scope: 'global',
        rule_kind: 'invariant',
        rule_key: 'ignored_retired',
        rule_value: 'true',
        status: 'retired',
      }),
    ];

    const forward = compilePolicyFiles(decisions);
    const reversed = compilePolicyFiles([...decisions].reverse());
    const rotated = compilePolicyFiles([
      decisions[3]!,
      decisions[0]!,
      decisions[6]!,
      decisions[2]!,
      decisions[4]!,
      decisions[5]!,
      decisions[1]!,
    ]);

    expect(forward).toEqual(reversed);
    expect(forward).toEqual(rotated);

    expect(forward.decisionIds).toEqual([
      'dec_global_a',
      'dec_global_b',
      'dec_repo_1',
      'dec_dept_1',
      'dec_model_1',
    ]);
    expect(forward.budgetBytes).toBe(DEFAULT_CODEX_BUDGET_BYTES);
    expect(forward.bytesUsed).toBe(Buffer.byteLength(forward.files['AGENTS.md'], 'utf8'));

    const agentsMd = forward.files['AGENTS.md'];
    expect(agentsMd).not.toContain('\r');
    expect(agentsMd).toMatch(
      /^<!-- bureauhaus:generated sha256=[a-f0-9]{64} decisions=dec_global_a,dec_global_b,dec_repo_1,dec_dept_1,dec_model_1 -->\n/,
    );
    expect(agentsMd).toContain('Generated by Bureauhaus Policy Compiler; edit via Decisions board');
    expect(agentsMd).toContain('## Global Policy');
    expect(agentsMd).toContain('## Repository Rules');
    expect(agentsMd).toContain('## Department Rules');
    expect(agentsMd).toContain('## Model Rules');
    expect(agentsMd).toContain('docs/decisions/dec_global_a.md');
    expect(agentsMd).not.toContain('ignored_proposed');
    expect(agentsMd).not.toContain('ignored_retired');

    expect(forward.files['CLAUDE.md']).toContain('AGENTS.md');
    expect(forward.files['CLAUDE.md']).toContain('fail_closed');
    expect(forward.files['GEMINI.md']).toContain('AGENTS.md');
    expect(forward.files['GEMINI.md']).toContain('tests_before_done');

    expect(forward.hashes['AGENTS.md']).toBe(
      sha256Hex(Buffer.from(forward.files['AGENTS.md'], 'utf8')),
    );
    expect(forward.hashes['CLAUDE.md']).toBe(
      sha256Hex(Buffer.from(forward.files['CLAUDE.md'], 'utf8')),
    );
    expect(forward.hashes['GEMINI.md']).toBe(
      sha256Hex(Buffer.from(forward.files['GEMINI.md'], 'utf8')),
    );
  });

  it('fails closed with POLICY_DENIED when compiled AGENTS.md exceeds 32 KiB budget', () => {
    const oversizedDecisions: Decision[] = Array.from({ length: 260 }, (_, index) =>
      makeDecision({
        id: `dec_big_${String(index).padStart(3, '0')}`,
        title: `Enforce invariant rule number ${index} across all repository worktrees`,
        rule_kind: 'invariant',
        rule_key: `rule_${String(index).padStart(3, '0')}`,
        rule_value: `value_${String(index).padStart(3, '0')}`,
        rationale:
          'Long detailed rationale explaining why this policy rule is mandatory for safe multi-agent coordination.',
      }),
    );

    let thrown: unknown;
    try {
      compilePolicyFiles(oversizedDecisions);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(BureauhausError);
    expect((thrown as BureauhausError).code).toBe('POLICY_DENIED');
    expect((thrown as BureauhausError).details?.budget_bytes).toBe(DEFAULT_CODEX_BUDGET_BYTES);
    expect(Number((thrown as BureauhausError).details?.bytes_used)).toBeGreaterThan(
      DEFAULT_CODEX_BUDGET_BYTES,
    );
  });
});

describe('reconcilePolicyFiles', () => {
  it('writes files, passes check, detects 1-byte hand-edit without overwriting, and opens idempotent drift decision', async () => {
    const repoDir = await makeTempDir();
    const store = new SqliteStore(':memory:');

    try {
      await seedActiveDecision(store, {
        title: 'Run tests before completion',
        rationale: 'Verified test exit code 0 is mandatory before moving a card to done.',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'tests_before_done',
        rule_value: 'true',
      });

      const initialCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(initialCheck.clean).toBe(false);
      expect(initialCheck.writtenFiles).toEqual([]);
      expect(initialCheck.drifts.map((d) => d.reason)).toEqual([
        'missing_on_disk',
        'missing_on_disk',
        'missing_on_disk',
      ]);
      expect(await store.listDecisions({ rule_key: 'drift:AGENTS.md' })).toEqual([]);

      const writeResult = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'write',
      });
      expect(writeResult.clean).toBe(true);
      expect(writeResult.drifts).toEqual([]);
      expect(writeResult.writtenFiles).toEqual(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
      expect(writeResult.budgetBytes).toBe(DEFAULT_CODEX_BUDGET_BYTES);
      expect(writeResult.bytesUsed).toBeGreaterThan(0);

      const cleanCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(cleanCheck.clean).toBe(true);
      expect(cleanCheck.drifts).toEqual([]);

      const agentsPath = path.join(repoDir, 'AGENTS.md');
      const originalBytes = await fs.readFile(agentsPath);
      const handEditedBytes = Buffer.concat([originalBytes, Buffer.from(' ', 'utf8')]);
      expect(handEditedBytes.byteLength).toBe(originalBytes.byteLength + 1);
      await fs.writeFile(agentsPath, handEditedBytes);

      const driftCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(driftCheck.clean).toBe(false);
      expect(driftCheck.writtenFiles).toEqual([]);
      expect(driftCheck.drifts).toHaveLength(1);
      expect(driftCheck.drifts[0]?.relPath).toBe('AGENTS.md');
      expect(driftCheck.drifts[0]?.reason).toBe('modified_on_disk');
      expect(driftCheck.drifts[0]?.actualSha256).toBe(sha256Hex(handEditedBytes));
      expect(driftCheck.drifts[0]?.decisionId).toBeTruthy();

      const driftDecisions = await store.listDecisions({ rule_key: 'drift:AGENTS.md' });
      expect(driftDecisions).toHaveLength(1);
      expect(driftDecisions[0]?.scope).toBe('global');
      expect(driftDecisions[0]?.rule_kind).toBe('policy_drift');
      expect(driftDecisions[0]?.rule_value).toBe(sha256Hex(handEditedBytes));
      expect(driftDecisions[0]?.status).toBe('proposed');

      // Re-checking and attempting write must remain idempotent and NEVER overwrite hand-edit
      const secondCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(secondCheck.clean).toBe(false);
      expect(secondCheck.drifts[0]?.decisionId).toBe(driftDecisions[0]?.id);

      const blockedWrite = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'write',
      });
      expect(blockedWrite.clean).toBe(false);
      expect(blockedWrite.writtenFiles).toEqual([]);
      expect(blockedWrite.drifts).toHaveLength(1);

      expect(await store.listDecisions({ rule_key: 'drift:AGENTS.md' })).toHaveLength(1);
      const preservedBytes = await fs.readFile(agentsPath);
      expect(preservedBytes.equals(handEditedBytes)).toBe(true);
    } finally {
      await store.close();
    }
  });

  it('updates unmodified stale files cleanly when active decisions change without opening drift decisions', async () => {
    const repoDir = await makeTempDir();
    const store = new SqliteStore(':memory:');

    try {
      await seedActiveDecision(store, {
        title: 'Initial invariant',
        rationale: 'First active rule.',
        scope: 'global',
        rule_kind: 'invariant',
        rule_key: 'first_rule',
        rule_value: 'one',
      });

      const firstWrite = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'write',
      });
      expect(firstWrite.clean).toBe(true);

      await seedActiveDecision(store, {
        title: 'Second invariant',
        rationale: 'Added after initial write.',
        scope: 'repo',
        scope_target: 'bureauhaus',
        rule_kind: 'invariant',
        rule_key: 'second_rule',
        rule_value: 'two',
      });

      const staleCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(staleCheck.clean).toBe(false);
      expect(staleCheck.drifts.some((d) => d.reason === 'stale_on_disk')).toBe(true);
      const allDecisions = await store.listDecisions();
      expect(allDecisions.filter((d) => d.rule_kind === 'policy_drift')).toEqual([]);

      const refreshWrite = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'write',
      });
      expect(refreshWrite.clean).toBe(true);
      expect(refreshWrite.writtenFiles).toContain('AGENTS.md');

      const postRefreshCheck = await reconcilePolicyFiles(store, repoDir, TEST_ACTOR, {
        mode: 'check',
      });
      expect(postRefreshCheck.clean).toBe(true);
      expect(await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8')).toContain('second_rule');
    } finally {
      await store.close();
    }
  });
});
