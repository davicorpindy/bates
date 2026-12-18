import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BatesError,
  SqliteStore,
  type ActorContext,
  type Decision,
} from '@bates/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BATES_BLOCK_BEGIN,
  BATES_BLOCK_END,
  DEFAULT_CODEX_BUDGET_BYTES,
  LEGACY_BUREAUHAUS_BLOCK_BEGIN,
  LEGACY_BUREAUHAUS_BLOCK_END,
  compileHarnessContractMarkdown,
  compilePolicyFiles,
  detectAgentInstructionTargets,
  resolveProjectRootFromInput,
  sha256Hex,
  syncHarnessInstructionFiles,
} from './compiler.js';
import {
  BOTH_RUNTIME_DIRECTIVE,
  CAVEMAN_RUNTIME_DIRECTIVE,
  PONYTAIL_RUNTIME_DIRECTIVE,
} from './compressor.js';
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
      /^<!-- bates:generated sha256=[a-f0-9]{64} decisions=dec_global_a,dec_global_b,dec_repo_1,dec_dept_1,dec_model_1 -->\n/,
    );
    expect(agentsMd).toContain('Generated by Bates Policy Compiler; edit via Decisions board');
    expect(agentsMd).toContain('.agents/skills/bates/SKILL.md');
    expect(agentsMd).toContain('propose`/`ask`/`finish');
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

    expect(thrown).toBeInstanceOf(BatesError);
    expect((thrown as BatesError).code).toBe('POLICY_DENIED');
    expect((thrown as BatesError).details?.budget_bytes).toBe(DEFAULT_CODEX_BUDGET_BYTES);
    expect(Number((thrown as BatesError).details?.bytes_used)).toBeGreaterThan(
      DEFAULT_CODEX_BUDGET_BYTES,
    );
  });
});

describe('compileHarnessContractMarkdown & syncHarnessInstructionFiles', () => {
  it('removes automatic pstack guidance when a workspace is synced with opt-out', async () => {
    const dir = await makeTempDir();
    try {
      vi.stubEnv('BATES_POTETO_MODE', undefined);
      vi.stubEnv('BUREAUHAUS_POTETO_MODE', undefined);
      syncHarnessInstructionFiles(dir, []);
      const instructions = () => fs.readFile(path.join(dir, 'AGENTS.md'), 'utf8');
      expect(await instructions()).toContain('pstack_skill');
      vi.stubEnv('BATES_POTETO_MODE', '0');
      syncHarnessInstructionFiles(dir, []);
      expect(await instructions()).not.toContain('poteto');
      expect(await instructions()).toContain('claim_task');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('compiles concise universal PM + cheap-tier poteto-mode + MCP telemetry contract', () => {
    const md = compileHarnessContractMarkdown({ harness: 'claude' });
    expect(md).toContain('Active Harness:** `claude`');
    expect(md).toContain('PM');
    expect(md).toContain('role: "pm"');
    expect(md).toContain('helium');
    expect(md).toContain('poteto-mode');
    expect(md).toContain('claim_task');
    expect(md).toContain('ack_card_version');
    expect(md).toContain('inbox.review_decision');
    expect(md).toContain('pending_feedback_cards.review_verdict');
    expect(md).toContain('pending_decisions');
    expect(md).toContain('board_snapshot');
    expect(md).toContain('board_snapshot.groups');
    expect(md).toContain('create_group');
    expect(md).toContain('Ungrouped');
    expect(md).toContain('next_task');
    expect(md).toContain('completion_summary');
    expect(md).toContain('request_review');
    expect(md).toContain('Call `post_progress` (summary + `percent_complete`) at least every ~90 s and at each milestone; heartbeats alone show no progress.');
    expect(md).toContain('Call `complete_task` directly unless `requires_approval`');
    expect(md).toContain('keep sending heartbeats');
    expect(md).toContain('On denial revise and resubmit');
    expect(md).toContain('On approval call `complete_task` with receipt');
    expect(md).toContain('work_state: "waiting_for_input"');
    expect(md).toContain('work_state: "working"');
    expect(md).toContain('.agents/skills/bates/SKILL.md');
    expect(md).toContain('propose`/`ask`/`finish');
    expect(md).toContain('_update');
    expect(md).toContain('update_available');
    expect(md).toContain('b8s update');
    expect(md).toContain(
      'On `claim_task` pass short first-name `display_name` once; keep separate from `agent_model`.',
    );
    expect(md).toContain(BOTH_RUNTIME_DIRECTIVE);
    expect(md).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(md).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(Buffer.byteLength(md, 'utf8')).toBeLessThan(2048);
    expect(
      Buffer.byteLength(compileHarnessContractMarkdown({ harness: 'antigravity' }), 'utf8'),
    ).toBeLessThan(2048);

    const uncompressed = compileHarnessContractMarkdown({
      harness: 'claude',
      compressionStyle: 'off',
    });
    expect(Buffer.byteLength(md, 'utf8')).toBeLessThan(Buffer.byteLength(uncompressed, 'utf8'));
    for (const style of ['caveman', 'ponytail', 'both'] as const) {
      const styled = compileHarnessContractMarkdown({
        harness: 'claude',
        compressionStyle: style,
      });
      expect(Buffer.byteLength(styled, 'utf8')).toBeLessThan(
        Buffer.byteLength(uncompressed, 'utf8'),
      );
      expect(Buffer.byteLength(styled, 'utf8')).toBeLessThan(2048);
    }
    expect(uncompressed).toContain(
      'On `claim_task` pass a short first-name `display_name` once; keep separate from `agent_model`.',
    );
    expect(uncompressed).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(uncompressed).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(uncompressed).not.toContain(BOTH_RUNTIME_DIRECTIVE);
  });

  it('produces deterministic SHA-256 hashes, respects bates:instruction_style decisions, and achieves positive savings on verbose multi-decision bundles', () => {
    const verboseDecisions: Decision[] = Array.from({ length: 8 }, (_, index) =>
      makeDecision({
        id: `dec_verbose_${index}`,
        title: `In order to enforce the rule ${index} across the repository`,
        scope: index % 2 === 0 ? 'global' : 'repo',
        scope_target: index % 2 === 0 ? null : 'bates',
        rule_kind: 'invariant',
        rule_key: `verbose_rule_${index}`,
        rule_value: 'true',
        rationale:
          'In order to never skip the final gate, please note that you should utilize the verified helper at all times, just in case for future extensibility.',
      }),
    );

    const offBundle = compilePolicyFiles(verboseDecisions, { compressionStyle: 'off' });
    const bothBundle = compilePolicyFiles(verboseDecisions, { compressionStyle: 'both' });
    const cavemanBundle = compilePolicyFiles(verboseDecisions, { compressionStyle: 'caveman' });
    const ponytailBundle = compilePolicyFiles(verboseDecisions, { compressionStyle: 'ponytail' });

    expect(offBundle.compression.style).toBe('off');
    expect(offBundle.compression.totalSavedBytes).toBe(0);
    expect(bothBundle.compression.style).toBe('both');
    expect(bothBundle.compression.totalCompressedBytes).toBeLessThan(
      bothBundle.compression.totalRawBytes,
    );
    expect(bothBundle.compression.totalSavedBytes).toBeGreaterThan(0);
    expect(bothBundle.compression.totalSavedTokens).toBeGreaterThan(0);
    expect(bothBundle.compression.savingsPercent).toBeGreaterThan(0);
    expect(bothBundle.bytesUsed).toBeLessThan(offBundle.bytesUsed);
    expect(bothBundle.files['AGENTS.md']).toContain(BOTH_RUNTIME_DIRECTIVE);
    expect(bothBundle.files['AGENTS.md']).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(bothBundle.files['AGENTS.md']).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(bothBundle.files['AGENTS.md']).toContain('never skip');
    expect(cavemanBundle.files['AGENTS.md']).toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(cavemanBundle.files['AGENTS.md']).not.toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(cavemanBundle.files['AGENTS.md']).not.toContain(BOTH_RUNTIME_DIRECTIVE);
    expect(ponytailBundle.files['AGENTS.md']).toContain(PONYTAIL_RUNTIME_DIRECTIVE);
    expect(ponytailBundle.files['AGENTS.md']).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(ponytailBundle.files['AGENTS.md']).not.toContain(BOTH_RUNTIME_DIRECTIVE);

    // Deterministic hashes under reversed decision order
    const reversedBoth = compilePolicyFiles([...verboseDecisions].reverse(), {
      compressionStyle: 'both',
    });
    expect(bothBundle.hashes).toEqual(reversedBoth.hashes);

    // Active bates:instruction_style decision drives default style resolution
    const styleDecision = makeDecision({
      id: 'dec_style_off',
      title: 'Disable compression for audit',
      rule_key: 'bates:instruction_style',
      rule_value: 'off',
    });
    const decisionDriven = compilePolicyFiles([...verboseDecisions, styleDecision]);
    expect(decisionDriven.compression.style).toBe('off');
    expect(decisionDriven.files['AGENTS.md']).not.toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(decisionDriven.files['AGENTS.md']).not.toContain(BOTH_RUNTIME_DIRECTIVE);
    expect(compileHarnessContractMarkdown(decisionDriven ? [styleDecision] : [])).not.toContain(
      BOTH_RUNTIME_DIRECTIVE,
    );
  });

  it('deduplicates repetitive project_decision boilerplate and preserves details links with >10% savings across all compression styles', () => {
    const projectDecisions: Decision[] = Array.from({ length: 6 }, (_, index) =>
      makeDecision({
        id: `pk_dec_00${index + 1}`,
        title: `Track all planned, active, blocked, reviewed, and completed work in board.jso...`,
        rule_kind: 'project_decision',
        rule_key: `project-kanban:decision:00${index + 1}`,
        rule_value: `Track all planned, active, blocked, reviewed, and completed work in board.json until cutover step ${index + 1} (t_012).`,
        rationale: `Track all planned, active, blocked, reviewed, and completed work in board.json until cutover step ${index + 1} (t_012).\nExtra detail line.`,
      }),
    );

    const offBundle = compilePolicyFiles(projectDecisions, { compressionStyle: 'off' });
    for (const style of ['caveman', 'ponytail', 'both'] as const) {
      const bundle = compilePolicyFiles(projectDecisions, { compressionStyle: style });
      const agentsMetrics = bundle.compression.byFile['AGENTS.md'];
      expect(agentsMetrics.rawBytes).toBe(offBundle.compression.byFile['AGENTS.md'].rawBytes);
      expect(agentsMetrics.savedBytes).toBeGreaterThan(0);
      expect(agentsMetrics.savedTokens).toBeGreaterThan(0);
      expect(agentsMetrics.savingsPercent).toBeGreaterThan(10);
      expect(bundle.files['AGENTS.md']).toContain('project-kanban:decision:001');
      expect(bundle.files['AGENTS.md']).not.toContain('`project_decision`');
      expect(bundle.files['AGENTS.md']).toContain('docs/decisions/pk_dec_001.md');
    }
  });

  it('idempotently inserts/updates managed blocks while preserving custom user content in AGENTS.md, CLAUDE.md, and GEMINI.md', async () => {
    const repoDir = await makeTempDir();
    const customAgentsPrefix = '# Team Custom Header\n\nKeep this preamble verbatim.\n\n';
    const customAgentsSuffix = '\n\n## Custom Footer\nDo not overwrite me.\n';
    const customClaude = '# My Claude Notes\nAlways keep local notes.\n';

    await fs.writeFile(
      path.join(repoDir, 'AGENTS.md'),
      `${customAgentsPrefix}${BATES_BLOCK_BEGIN}\nstale content\n${BATES_BLOCK_END}${customAgentsSuffix}`,
      'utf8',
    );
    await fs.writeFile(path.join(repoDir, 'CLAUDE.md'), customClaude, 'utf8');

    const decisions: Decision[] = [
      makeDecision({
        id: 'dec_g1',
        title: 'Cheap tier default',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'cheap_tier',
        rule_value: 'flash',
      }),
      makeDecision({
        id: 'dec_r1',
        title: 'Strict typecheck',
        scope: 'repo',
        scope_target: 'bureauhaus',
        rule_kind: 'require',
        rule_key: 'typecheck',
        rule_value: 'strict',
      }),
    ];

    const first = syncHarnessInstructionFiles(repoDir, decisions, { harness: 'claude' });
    expect(first.harness).toBe('claude');
    expect(first.updatedFiles).toEqual(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
    for (const fileName of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
      expect(first.bytesByFile[fileName]).toBeGreaterThan(0);
      expect(first.bytesByFile[fileName]).toBeLessThanOrEqual(DEFAULT_CODEX_BUDGET_BYTES);
    }

    const agentsText = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
    expect(agentsText.startsWith(customAgentsPrefix)).toBe(true);
    expect(agentsText.endsWith(customAgentsSuffix)).toBe(true);
    expect(agentsText).not.toContain('stale content');
    expect(agentsText).toContain('cheap_tier');
    expect(agentsText).toContain('typecheck');
    expect(agentsText).toContain('pending_decisions');
    expect(agentsText).toContain('completion_summary');
    expect(agentsText).toContain('work_state: "waiting_for_input"');

    const claudeText = await fs.readFile(path.join(repoDir, 'CLAUDE.md'), 'utf8');
    expect(claudeText.startsWith(customClaude)).toBe(true);
    expect(claudeText).toContain(BATES_BLOCK_BEGIN);
    expect(claudeText).toContain('cheap_tier');
    expect(claudeText).not.toContain('`typecheck`');
    expect(claudeText).toContain('pending_decisions');
    expect(claudeText).toContain('completion_summary');
    expect(claudeText).toContain('work_state: "waiting_for_input"');

    const geminiText = await fs.readFile(path.join(repoDir, 'GEMINI.md'), 'utf8');
    expect(geminiText).toContain(BATES_BLOCK_BEGIN);
    expect(geminiText).toContain(BATES_BLOCK_END);
    expect(geminiText).toContain('pending_decisions');
    expect(geminiText).toContain('completion_summary');
    expect(geminiText).toContain('work_state: "waiting_for_input"');

    // Second run with identical state is strictly idempotent (0 writes)
    const second = syncHarnessInstructionFiles(repoDir, decisions, { harness: 'claude' });
    expect(second.updatedFiles).toEqual([]);
    expect(await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8')).toBe(agentsText);
  });

  it('enforces 32 KiB cap when active decisions are huge and fails closed if user content leaves insufficient room', async () => {
    const repoDir = await makeTempDir();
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

    const bounded = syncHarnessInstructionFiles(repoDir, oversizedDecisions, {
      harness: 'codex',
    });
    expect(bounded.bytesByFile['AGENTS.md']).toBeLessThanOrEqual(DEFAULT_CODEX_BUDGET_BYTES);
    expect(bounded.bytesByFile['CLAUDE.md']).toBeLessThanOrEqual(DEFAULT_CODEX_BUDGET_BYTES);
    expect(bounded.bytesByFile['GEMINI.md']).toBeLessThanOrEqual(DEFAULT_CODEX_BUDGET_BYTES);

    const agentsBounded = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
    expect(Buffer.byteLength(agentsBounded, 'utf8')).toBeLessThanOrEqual(
      DEFAULT_CODEX_BUDGET_BYTES,
    );
    expect(agentsBounded).toContain('query MCP `get_policy`');

    // If user-owned text alone leaves no room for the minimal managed block, fail closed without writing
    const userDir = await makeTempDir();
    const hugeUserContent = 'x'.repeat(DEFAULT_CODEX_BUDGET_BYTES - 100);
    await fs.writeFile(path.join(userDir, 'AGENTS.md'), hugeUserContent, 'utf8');

    let thrown: unknown;
    try {
      syncHarnessInstructionFiles(userDir, [], { harness: 'codex' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BatesError);
    expect((thrown as BatesError).code).toBe('POLICY_DENIED');
    expect(await fs.readFile(path.join(userDir, 'AGENTS.md'), 'utf8')).toBe(hugeUserContent);
  });

  it('resolves project root from a nested file path and detects root + dot-folder instruction targets', async () => {
    const repoDir = await makeTempDir();
    await fs.mkdir(path.join(repoDir, '.git'));
    await fs.mkdir(path.join(repoDir, '.claude'));
    await fs.mkdir(path.join(repoDir, '.cursor'));
    await fs.writeFile(path.join(repoDir, '.codex'), 'not-a-directory', 'utf8');
    await fs.writeFile(path.join(repoDir, 'CODEX.md'), '# Existing CODEX\n', 'utf8');
    await fs.writeFile(
      path.join(repoDir, '.claude', 'CLAUDE.md'),
      `${BATES_BLOCK_BEGIN}\nmanaged\n${BATES_BLOCK_END}\n`,
      'utf8',
    );

    const nestedDir = path.join(repoDir, 'packages', 'core', 'src');
    await fs.mkdir(nestedDir, { recursive: true });
    const nestedFile = path.join(nestedDir, 'index.ts');
    await fs.writeFile(nestedFile, 'export const ok = true;\n', 'utf8');

    expect(resolveProjectRootFromInput(repoDir)).toEqual({
      rootDir: repoDir,
      inputWasFile: false,
    });
    expect(resolveProjectRootFromInput(nestedFile)).toEqual({
      rootDir: repoDir,
      inputWasFile: true,
    });

    // Without markers within 8 levels, falls back to parent directory of the file
    const isolatedRoot = await makeTempDir();
    let deepDir = isolatedRoot;
    for (let i = 0; i < 10; i += 1) {
      deepDir = path.join(deepDir, `d${i}`);
    }
    await fs.mkdir(deepDir, { recursive: true });
    const deepFile = path.join(deepDir, 'note.txt');
    await fs.writeFile(deepFile, 'hi', 'utf8');
    await fs.writeFile(path.join(isolatedRoot, 'package.json'), '{}', 'utf8');
    expect(resolveProjectRootFromInput(deepFile)).toEqual({
      rootDir: deepDir,
      inputWasFile: true,
    });

    const detected = detectAgentInstructionTargets(nestedFile);
    expect(detected.rootDir).toBe(repoDir);
    expect(detected.inputWasFile).toBe(true);
    expect(detected.detectedDotFolders).toEqual(['.claude', '.cursor']);
    expect(detected.existingFiles).toEqual(['CODEX.md']);
    expect(detected.targets).toEqual([
      {
        dotFolder: '.claude',
        relPath: '.claude/CLAUDE.md',
        absPath: path.join(repoDir, '.claude', 'CLAUDE.md'),
        kind: 'shim',
        exists: true,
        hasManagedBlock: true,
      },
      {
        dotFolder: '.cursor',
        relPath: '.cursor/rules/bates.mdc',
        absPath: path.join(repoDir, '.cursor', 'rules', 'bates.mdc'),
        kind: 'cursor_mdc',
        exists: false,
        hasManagedBlock: false,
      },
    ]);
  });

  it('syncs existing CODEX.md and detected dot-folder targets (.claude, .gemini, .codex, .cursor, .agents) idempotently', async () => {
    const repoDir = await makeTempDir();
    await fs.mkdir(path.join(repoDir, '.bates'));
    await fs.mkdir(path.join(repoDir, '.claude'));
    await fs.mkdir(path.join(repoDir, '.gemini'));
    await fs.mkdir(path.join(repoDir, '.codex'));
    await fs.mkdir(path.join(repoDir, '.cursor'));
    await fs.mkdir(path.join(repoDir, '.agents'));
    await fs.writeFile(path.join(repoDir, 'CODEX.md'), '# Codex Notes\nKeep this.\n', 'utf8');
    await fs.writeFile(path.join(repoDir, '.claude', 'CLAUDE.md'), '# Local Claude\n', 'utf8');

    const triggerFile = path.join(repoDir, 'src', 'app.ts');
    await fs.mkdir(path.dirname(triggerFile), { recursive: true });
    await fs.writeFile(triggerFile, 'export {};\n', 'utf8');

    const decisions: Decision[] = [
      makeDecision({
        id: 'dec_g1',
        title: 'Cheap tier default',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'cheap_tier',
        rule_value: 'flash',
      }),
      makeDecision({
        id: 'dec_r1',
        title: 'Strict typecheck',
        scope: 'repo',
        scope_target: 'bates',
        rule_kind: 'require',
        rule_key: 'typecheck',
        rule_value: 'strict',
      }),
    ];

    const first = syncHarnessInstructionFiles(triggerFile, decisions, { harness: 'cursor' });
    expect(first.rootDir).toBe(repoDir);
    expect(first.detectedDotFolders).toEqual([
      '.claude',
      '.gemini',
      '.codex',
      '.cursor',
      '.agents',
    ]);
    expect(first.detectedFiles).toEqual(['CODEX.md']);
    expect(first.updatedFiles).toEqual([
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      'CODEX.md',
      '.claude/CLAUDE.md',
      '.gemini/GEMINI.md',
      '.codex/AGENTS.md',
      '.cursor/rules/bates.mdc',
      '.agents/AGENTS.md',
    ]);

    // Full targets include repo-scoped rules; shims + cursor_mdc include global invariants only
    for (const fullRel of ['CODEX.md', '.codex/AGENTS.md', '.agents/AGENTS.md']) {
      const content = await fs.readFile(path.join(repoDir, ...fullRel.split('/')), 'utf8');
      expect(content).toContain('### Active Policy Decisions');
      expect(content).toContain('cheap_tier');
      expect(content).toContain('`typecheck`');
      expect(first.bytesByFile[fullRel]).toBe(Buffer.byteLength(content, 'utf8'));
    }
    expect(await fs.readFile(path.join(repoDir, 'CODEX.md'), 'utf8')).toContain('# Codex Notes');

    const claudeDot = await fs.readFile(path.join(repoDir, '.claude', 'CLAUDE.md'), 'utf8');
    expect(claudeDot.startsWith('# Local Claude\n')).toBe(true);
    expect(claudeDot).toContain('### Active Global Invariants');
    expect(claudeDot).toContain('cheap_tier');
    expect(claudeDot).not.toContain('`typecheck`');

    const geminiDot = await fs.readFile(path.join(repoDir, '.gemini', 'GEMINI.md'), 'utf8');
    expect(geminiDot).toContain('### Active Global Invariants');
    expect(geminiDot).not.toContain('`typecheck`');

    const cursorMdcPath = path.join(repoDir, '.cursor', 'rules', 'bates.mdc');
    const cursorMdc = await fs.readFile(cursorMdcPath, 'utf8');
    expect(cursorMdc.startsWith('---\ndescription: Bates Agent Operating Contract & Active Policy\nalwaysApply: true\n---\n\n')).toBe(true);
    expect(cursorMdc).toContain(BATES_BLOCK_BEGIN);
    expect(cursorMdc).toContain('### Active Global Invariants');
    expect(cursorMdc).toContain('.agents/skills/bates/SKILL.md');
    expect(cursorMdc).not.toContain('`typecheck`');

    // Second run is strictly idempotent and preserves user-edited frontmatter/footer in .mdc
    const second = syncHarnessInstructionFiles(triggerFile, decisions, { harness: 'cursor' });
    expect(second.updatedFiles).toEqual([]);

    const customCursorMdc = `${cursorMdc.replace('alwaysApply: true', 'alwaysApply: false')}\n# User Cursor Rule\n`;
    await fs.writeFile(cursorMdcPath, customCursorMdc, 'utf8');
    const third = syncHarnessInstructionFiles(repoDir, decisions, { harness: 'codex' });
    expect(third.updatedFiles).toContain('.cursor/rules/bates.mdc');
    const updatedCursorMdc = await fs.readFile(cursorMdcPath, 'utf8');
    expect(updatedCursorMdc).toContain('alwaysApply: false');
    expect(updatedCursorMdc).toContain('# User Cursor Rule');
    expect(updatedCursorMdc).toContain('Active Harness:** `codex`');

    // Absent dot-folders & absent CODEX.md are never created
    const bareDir = await makeTempDir();
    const bare = syncHarnessInstructionFiles(bareDir, decisions);
    expect(bare.updatedFiles).toEqual(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
    await expect(fs.stat(path.join(bareDir, 'CODEX.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(bareDir, '.cursor'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('upgrades legacy <!-- bureauhaus:begin --> blocks and .cursor/rules/bureauhaus.mdc cleanly in place without duplicates', async () => {
    const repoDir = await makeTempDir();
    await fs.mkdir(path.join(repoDir, '.bureauhaus'));
    await fs.mkdir(path.join(repoDir, '.cursor', 'rules'), { recursive: true });

    await fs.writeFile(
      path.join(repoDir, 'AGENTS.md'),
      `# Custom Top\n\n${LEGACY_BUREAUHAUS_BLOCK_BEGIN}\nold bureauhaus policy\n${LEGACY_BUREAUHAUS_BLOCK_END}\n\n# Custom Bottom\n`,
      'utf8',
    );
    await fs.writeFile(
      path.join(repoDir, 'CLAUDE.md'),
      `# Claude Top\n\n${LEGACY_BUREAUHAUS_BLOCK_BEGIN}\nold claude\n${LEGACY_BUREAUHAUS_BLOCK_END}\n`,
      'utf8',
    );
    await fs.writeFile(
      path.join(repoDir, 'GEMINI.md'),
      `${LEGACY_BUREAUHAUS_BLOCK_BEGIN}\nold gemini\n${LEGACY_BUREAUHAUS_BLOCK_END}\n# Gemini Footer\n`,
      'utf8',
    );
    const legacyCursorPath = path.join(repoDir, '.cursor', 'rules', 'bureauhaus.mdc');
    await fs.writeFile(
      legacyCursorPath,
      `---\ndescription: Bureauhaus Agent Operating Contract & Active Policy\nalwaysApply: false\n---\n\n${LEGACY_BUREAUHAUS_BLOCK_BEGIN}\nold cursor\n${LEGACY_BUREAUHAUS_BLOCK_END}\n\n# Keep Cursor Footer\n`,
      'utf8',
    );

    const result = syncHarnessInstructionFiles(repoDir, [], { harness: 'antigravity' });
    expect(result.updatedFiles).toEqual([
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      '.cursor/rules/bates.mdc',
    ]);

    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursor/rules/bates.mdc']) {
      const text = await fs.readFile(path.join(repoDir, ...rel.split('/')), 'utf8');
      expect(text).toContain(BATES_BLOCK_BEGIN);
      expect(text).toContain(BATES_BLOCK_END);
      expect(text).not.toContain(LEGACY_BUREAUHAUS_BLOCK_BEGIN);
      expect(text).not.toContain(LEGACY_BUREAUHAUS_BLOCK_END);
      expect(text.split(BATES_BLOCK_BEGIN)).toHaveLength(2);
    }

    const agentsText = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
    expect(agentsText).toContain('# Custom Top');
    expect(agentsText).toContain('# Custom Bottom');

    const batesCursorText = await fs.readFile(
      path.join(repoDir, '.cursor', 'rules', 'bates.mdc'),
      'utf8',
    );
    expect(batesCursorText).toContain('description: Bates Agent Operating Contract & Active Policy');
    expect(batesCursorText).toContain('alwaysApply: false');
    expect(batesCursorText).toContain('# Keep Cursor Footer');
    await expect(fs.stat(legacyCursorPath)).rejects.toMatchObject({ code: 'ENOENT' });

    // Subsequent sync is idempotent
    expect(syncHarnessInstructionFiles(repoDir, [], { harness: 'antigravity' }).updatedFiles).toEqual([]);
  });

  it('enforces the 32 KiB cap on dot-folder instruction files as well as root files', async () => {
    const repoDir = await makeTempDir();
    await fs.mkdir(path.join(repoDir, '.codex'));
    const hugeUserContent = 'y'.repeat(DEFAULT_CODEX_BUDGET_BYTES - 100);
    await fs.writeFile(path.join(repoDir, '.codex', 'AGENTS.md'), hugeUserContent, 'utf8');

    let thrown: unknown;
    try {
      syncHarnessInstructionFiles(repoDir, [], { harness: 'codex' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BatesError);
    expect((thrown as BatesError).code).toBe('POLICY_DENIED');
    expect(await fs.readFile(path.join(repoDir, '.codex', 'AGENTS.md'), 'utf8')).toBe(
      hugeUserContent,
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
