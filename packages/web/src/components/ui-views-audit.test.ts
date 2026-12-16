import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentIdentity, BoardSnapshotOutput, Card, Decision, Receipt, Release } from '@bates/core';
import { DecisionsBoard, createDemoDecisions } from './DecisionsBoard.js';
import { PixelStudio } from './PixelStudio.js';
import {
  resetStudioSimulationRegistry,
  resolveStudioViewKey,
  setStudioViewState,
} from '../studio/simulation-registry.js';
import {
  ReleaseTrain,
  createDemoReleaseCards,
  createDemoReleaseReceipts,
  createDemoReleases,
} from './ReleaseTrain.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const VIEW_FILES = [
  'DecisionsBoard.tsx',
  'ReleaseTrain.tsx',
  'PixelStudio.tsx',
] as const;

describe('UI-05 token hygiene & icon standards across secondary views', () => {
  it('contains zero hardcoded hex colors, rgba() colors, or raw Unicode arrows/triangles', () => {
    for (const filename of VIEW_FILES) {
      const source = readFileSync(resolve(THIS_DIR, filename), 'utf8');

      const hexMatches = source.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
      expect(
        hexMatches,
        `${filename} has hardcoded hex colors: ${hexMatches.join(', ')}`,
      ).toEqual([]);

      const rgbaMatches = source.match(/rgba\s*\(/gi) ?? [];
      expect(rgbaMatches, `${filename} has hardcoded rgba() values`).toEqual([]);

      const arrowMatches = source.match(/[→←↑↓▲▼▶◀▸▾]/g) ?? [];
      expect(
        arrowMatches,
        `${filename} has raw Unicode arrows/triangles: ${arrowMatches.join(', ')}`,
      ).toEqual([]);
    }
  });

  it('uses shared semantic --bh-* surface, hover, border, state, and contrast tokens', () => {
    const decisionsSrc = readFileSync(resolve(THIS_DIR, 'DecisionsBoard.tsx'), 'utf8');
    const releaseSrc = readFileSync(resolve(THIS_DIR, 'ReleaseTrain.tsx'), 'utf8');
    const studioSrc = readFileSync(resolve(THIS_DIR, 'PixelStudio.tsx'), 'utf8');

    for (const [name, src] of [
      ['DecisionsBoard.tsx', decisionsSrc],
      ['ReleaseTrain.tsx', releaseSrc],
      ['PixelStudio.tsx', studioSrc],
    ] as const) {
      expect(src, `${name} missing --bh-bg-surface`).toContain('--bh-bg-surface');
      expect(src, `${name} missing --bh-bg-elevated`).toContain('--bh-bg-elevated');
      expect(src, `${name} missing --bh-surface-hover`).toContain('--bh-surface-hover');
      expect(src, `${name} missing --bh-border-hairline`).toContain('--bh-border-hairline');
      expect(src, `${name} missing --bh-border-strong`).toContain('--bh-border-strong');
      expect(src, `${name} missing --bh-text-meta`).toContain('--bh-text-meta');
      expect(src, `${name} missing --bh-on-accent`).toContain('--bh-on-accent');
      expect(src, `${name} missing --bh-state-todo`).toContain('--bh-state-todo');
    }
  });
});

describe('UI-05 DecisionsBoard wrapping, deduplication, and approver legibility', () => {
  it('never uses break-all on prose and deduplicates identical title/rationale/rule_value payloads', () => {
    const decisionsSrc = readFileSync(resolve(THIS_DIR, 'DecisionsBoard.tsx'), 'utf8');
    expect(decisionsSrc).not.toContain('break-all');

    const proseRule =
      'Fail closed on invalid or incomplete inputs: never invent data or suppress errors to force a green build.';
    const duplicateDecision: Decision = {
      id: 'dec_fail_closed',
      title: proseRule,
      rationale: proseRule,
      scope: 'global',
      scope_target: null,
      rule_kind: 'require',
      rule_key: 'fail-closed-integrity',
      rule_value: proseRule,
      status: 'active',
      conflicts_with_id: null,
      review_after: null,
      source_hash: null,
      proposed_by_actor_type: 'user',
      proposed_by_actor_id: 'local-operator',
      approved_by: 'local-operator',
      approved_at: '2026-12-15T10:30:00.000Z',
      version: 3,
      created_at: '2026-12-14T00:00:00.000Z',
      updated_at: '2026-12-15T10:30:00.000Z',
    };

    const markup = renderToStaticMarkup(
      createElement(DecisionsBoard, {
        initialDecisions: [duplicateDecision, ...createDemoDecisions(Date.parse('2026-12-15T12:00:00.000Z'))],
        initialBytesUsed: 4_096,
      }),
    );

    expect(markup).not.toContain('break-all');
    // The prose rule appears once in aria-label and once as the card <h3> heading (not 3x inline)
    const occurrences = markup.split(proseRule).length - 1;
    expect(occurrences).toBe(2);

    // Progressive disclosure toggle for raw rule payload
    expect(markup).toContain('Raw rule');
    expect(markup).toContain('aria-expanded="false"');

    // Approver identity + timestamp remain legible without truncate clipping or mid-word squeezing
    expect(markup).toContain('approved by');
    expect(markup).toContain('local-operator');
    expect(markup).toContain('2026-12-15');
    expect(markup).not.toMatch(/<span[^>]*truncate[^>]*>approved by/);
    expect(markup).toContain('min-w-[min(100%,150px)] flex-1 leading-snug text-[var(--bh-text-muted)]');
    expect(markup).not.toMatch(/\[overflow-wrap:(anywhere|break-word)\][^>]*>approved by/);

    // Contiguous SHA-256 hash keeps overflow-wrap:anywhere
    expect(markup).toContain('[overflow-wrap:anywhere]');
  });
});

describe('UI-05 ReleaseTrain stat pills and scroll-contained previews', () => {
  it('renders spaced tabular-nums stat pills and max-h-[340px] scroll-contained changelog/JSON previews', () => {
    const fixedNow = Date.parse('2026-12-15T12:00:00.000Z');
    const longUrlCard: Card = {
      ...createDemoReleaseCards(fixedNow)[0]!,
      id: 't_long_url',
      title:
        'Verify release preview wrapping with long commit link https://github.com/davicorpindy/bates/commit/abcdef1234567890abcdef1234567890abcdef12',
      target_release: '0.1.0-dev',
    };
    const longReceipt: Receipt = {
      id: 'rcpt_long',
      card_id: 't_long_url',
      agent_id: 'release-engineer',
      lease_token: 42,
      branch: 'feat/long-branch-name-without-spaces-for-wrapping-audit',
      commit_shas: ['abcdef1234567890abcdef1234567890abcdef12'],
      diffstat: '12 files changed, 842 insertions(+)',
      test_command:
        'npm run test:run -- packages/web/src/components/ui-views-audit.test.ts --reporter=verbose',
      test_exit_code: 0,
      test_output_tail: 'ok',
      artifact_ids: [],
      verification_mode: 'verified',
      verification_details: null,
      verified_at: '2026-12-15T12:00:00.000Z',
      created_at: '2026-12-15T12:00:00.000Z',
    };
    const releases: Release[] = [createDemoReleases(fixedNow)[0]!];
    const receiptsMap = createDemoReleaseReceipts(fixedNow);
    receiptsMap.set('t_long_url', [longReceipt]);

    const markup = renderToStaticMarkup(
      createElement(ReleaseTrain, {
        initialReleases: releases,
        cards: [...createDemoReleaseCards(fixedNow), longUrlCard],
        receiptsByCardId: receiptsMap,
      }),
    );

    // Cleanly spaced stat pills instead of jammed "done:4 review:0"
    expect(markup).toContain('Done: 4');
    expect(markup).toContain('Review: 0');
    expect(markup).toContain('Active: 0');
    expect(markup).toContain('Ready: 0');
    expect(markup).not.toContain('done:4');
    expect(markup).not.toContain('review:0');

    // Scroll containment & anywhere-wrapping on changelog + JSON manifest previews
    expect(markup).toContain('max-h-[340px]');
    expect(markup).toContain('overflow-auto');
    expect(markup).toContain('[overflow-wrap:anywhere]');
    expect(markup).toContain('border-[var(--bh-border-hairline)]');
  });
});

describe('UI-05 PixelStudio chrome & icon alignment', () => {
  it('renders PixelStudio controls and crew roster using semantic tokens without raw Unicode arrows', () => {
    const nowMs = new Date(2026, 11, 16, 10, 0, 0).getTime();
    const markup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-ui-05',
        nowMs,
      }),
    );

    expect(markup).toContain('var(--bh-bg-surface)');
    expect(markup).toContain('var(--bh-bg-elevated)');
    expect(markup).toContain('var(--bh-surface-hover)');
    expect(markup).toContain('var(--bh-border-hairline)');
    expect(markup).toContain('var(--bh-text-meta)');
    expect(markup).toContain('var(--bh-on-accent)');
    expect(markup).toContain('<svg');
    expect(markup).not.toMatch(/[→←↑↓▲▼▶◀▸▾]/);
  });

  it('separates Active Card label from long card IDs with gap-2, display_id, and [overflow-wrap:anywhere] in Crew Profile inspector', () => {
    resetStudioSimulationRegistry();
    const nowMs = new Date(2026, 11, 16, 10, 0, 0).getTime();
    const longCardId = 'card_e655fc4f0d314995a1b2c3d4e5f60718';
    const snapshot: BoardSnapshotOutput = {
      counts: {
        backlog: 0,
        ready: 0,
        in_progress: 1,
        review: 0,
        blocked: 0,
        done: 0,
        archived: 0,
      },
      cards: [
        {
          id: longCardId,
          display_id: 'UI-99',
          title: 'Fix PixelStudio Active Card inspector wrapping',
          column: 'in_progress',
          priority: 'P1',
          rank: '000010',
          department: 'ui',
          repo: 'bates',
          target_release: 'v1.3.0',
          semver_bump: 'patch',
          version: 1,
          blocked_by: [],
          active_lease_agent_id: 'ui-engineer',
        },
      ],
      ready_count: 0,
      active_agents: [
        {
          id: 'ui-engineer',
          display_name: 'ui-engineer',
          department_id: 'ui',
          status: 'working',
          current_card_id: longCardId,
          role: 'subagent',
        },
      ],
      latest_event_seq: 1,
      truncated: false,
    };
    const agents: AgentIdentity[] = [
      {
        id: 'ui-engineer',
        display_name: 'ui-engineer',
        department_id: 'ui',
        seat_id: null,
        avatar_seed: 'ui-engineer',
        avatar_config_json: '{}',
        status: 'working',
        current_card_id: longCardId,
        latest_artifact_id: null,
        last_seen_at: '2026-12-16T10:00:00.000Z',
        role: 'subagent',
      },
    ];

    setStudioViewState(resolveStudioViewKey('proj-active-card-wrap'), {
      zoomMode: 'fit',
      manualZoom: 1,
      panOffset: { x: 0, y: 0 },
      lightingMode: 'live',
      manualHour: 10,
      showDemoCrew: false,
      userPaused: null,
      pinnedTarget: { type: 'agent', agentId: 'ui-engineer' },
    });

    const markup = renderToStaticMarkup(
      createElement(PixelStudio, {
        projectId: 'proj-active-card-wrap',
        nowMs,
        snapshot,
        agents,
      }),
    );

    expect(markup).toContain('Active Card');
    expect(markup).toContain('UI-99');
    expect(markup).toContain(`data-testid="studio-active-card-id"`);
    expect(markup).toContain(longCardId);
    expect(markup).toContain('[overflow-wrap:anywhere] select-all');
    expect(markup).toContain('gap-2');
    expect(markup).not.toContain(`Active Card</span><span class="text-[var(--bh-text-secondary)]">${longCardId}`);
  });
});
