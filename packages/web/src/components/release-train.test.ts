import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Card, Receipt, Release } from '@bates/core';
import {
  ReleaseTrain,
  buildChangesetSnippetPreview,
  buildReleasePleaseConfigPreview,
  computeMilestoneProgress,
  createDemoReleaseCards,
  createDemoReleaseReceipts,
  createDemoReleases,
  formatBumpBadge,
  generateReceiptChangelogPreview,
  partitionReleaseCards,
  selectAuthoritativeReceipt,
  shouldCelebrateReleaseShipped,
} from './ReleaseTrain.js';
import { detectTransitionCelebrationKeys } from './dither-engine.js';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 't_sample',
    title: 'Sample card',
    description: 'Sample description',
    column: 'ready',
    priority: 'P1',
    rank: 'a',
    department: 'core',
    repo: '@bates/core',
    branch: 'feat/sample',
    worktree_path: '.worktrees/t_sample',
    pr_url: null,
    target_release: '0.1.0-dev',
    semver_bump: 'patch',
    version: 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [],
    metadata_json: '{}',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRelease(overrides: Partial<Release> = {}): Release {
  return {
    id: 'rel_0_1_0_dev',
    version: '0.1.0-dev',
    bump: 'minor',
    theme: 'Foundations',
    status: 'planned',
    changelog_md: '',
    confirmed_by: null,
    confirmed_at: null,
    tag_name: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: 'rcpt_sample',
    card_id: 't_sample',
    agent_id: 'claude-sonnet-4',
    lease_token: 1,
    branch: 'feat/sample',
    commit_shas: ['1234567890abcdef'],
    diffstat: '2 files changed, 48 insertions(+)',
    test_command: 'npm run test:run',
    test_exit_code: 0,
    test_output_tail: 'ok',
    artifact_ids: [],
    verification_mode: 'verified',
    verification_details: null,
    verified_at: '2026-12-01T01:00:00.000Z',
    created_at: '2026-12-01T01:00:00.000Z',
    ...overrides,
  };
}

describe('ReleaseTrain pure helpers', () => {
  it('computes milestone completion progress across column states and empty sets', () => {
    const empty = computeMilestoneProgress([]);
    expect(empty).toEqual({
      total: 0,
      done: 0,
      review: 0,
      inProgress: 0,
      ready: 0,
      blocked: 0,
      backlog: 0,
      percent: 0,
      isComplete: false,
    });

    const cards = [
      makeCard({ id: 't_1', column: 'done', target_release: '0.2.0-dev' }),
      makeCard({ id: 't_2', column: 'done', target_release: '0.2.0-dev' }),
      makeCard({ id: 't_3', column: 'review', target_release: '0.2.0-dev' }),
      makeCard({ id: 't_4', column: 'blocked', target_release: '0.2.0-dev' }),
      makeCard({ id: 't_5', column: 'done', target_release: '0.3.0-dev' }),
    ];

    const scoped = computeMilestoneProgress(cards, '0.2.0-dev');
    expect(scoped.total).toBe(4);
    expect(scoped.done).toBe(2);
    expect(scoped.review).toBe(1);
    expect(scoped.blocked).toBe(1);
    expect(scoped.percent).toBe(50);
    expect(scoped.isComplete).toBe(false);

    const complete = computeMilestoneProgress(cards, '0.3.0-dev');
    expect(complete.total).toBe(1);
    expect(complete.done).toBe(1);
    expect(complete.percent).toBe(100);
    expect(complete.isComplete).toBe(true);
  });

  it('partitions cards into SemVer-ordered milestones and sorts cards by bump severity', () => {
    const releases = [
      makeRelease({ id: 'rel_5', version: '0.5.0-dev' }),
      makeRelease({ id: 'rel_1', version: '0.1.0', status: 'shipped' }),
      makeRelease({ id: 'rel_3', version: '0.3.0-dev' }),
      makeRelease({ id: 'rel_2', version: '0.2.0-dev' }),
      makeRelease({ id: 'rel_4', version: '0.4.0-dev' }),
    ];

    const cards = [
      makeCard({ id: 't_none', target_release: '0.2.0-dev', semver_bump: 'none' }),
      makeCard({ id: 't_patch', target_release: '0.2.0-dev', semver_bump: 'patch' }),
      makeCard({ id: 't_major', target_release: '0.2.0-dev', semver_bump: 'major' }),
      makeCard({ id: 't_minor', target_release: '0.2.0-dev', semver_bump: 'minor' }),
      makeCard({ id: 't_shipped_dev', target_release: '0.1.0-dev', semver_bump: 'minor' }),
      makeCard({ id: 't_unassigned', target_release: null, semver_bump: 'patch' }),
      makeCard({ id: 't_unknown_rel', target_release: '9.9.9', semver_bump: 'patch' }),
    ];

    const partition = partitionReleaseCards(releases, cards);

    expect(partition.orderedReleases.map((r) => r.version)).toEqual([
      '0.1.0',
      '0.2.0-dev',
      '0.3.0-dev',
      '0.4.0-dev',
      '0.5.0-dev',
    ]);

    expect(partition.byReleaseId['rel_2']?.map((c) => c.id)).toEqual([
      't_major',
      't_minor',
      't_patch',
      't_none',
    ]);
    expect(partition.byReleaseId['rel_1']?.map((c) => c.id)).toEqual([
      't_shipped_dev',
    ]);
    expect(partition.unassigned.map((c) => c.id)).toEqual([
      't_unassigned',
      't_unknown_rel',
    ]);
  });

  it('formats bump badges consistently for major, minor, patch, and none', () => {
    expect(formatBumpBadge('major')).toMatchObject({
      bump: 'major',
      label: 'major',
      accent: 'var(--bh-state-blocked)',
    });
    expect(formatBumpBadge('minor')).toMatchObject({
      bump: 'minor',
      label: 'minor',
      accent: 'var(--bh-state-todo)',
    });
    expect(formatBumpBadge('patch')).toMatchObject({
      bump: 'patch',
      label: 'patch',
      accent: 'var(--bh-state-review)',
    });
    expect(formatBumpBadge('none')).toMatchObject({
      bump: 'none',
      label: 'none',
      accent: 'var(--bh-text-muted)',
    });
  });

  it('prefers verified receipts and builds receipt-grounded changelogs and release snippets', () => {
    const card = makeCard({
      id: 't_020',
      title: 'Release Train UI',
      department: 'art',
      repo: '@bates/web',
      semver_bump: 'minor',
    });
    const asserted = makeReceipt({
      id: 'rcpt_2',
      card_id: 't_020',
      verification_mode: 'agent_asserted',
      created_at: '2026-12-02T00:00:00.000Z',
    });
    const verified = makeReceipt({
      id: 'rcpt_1',
      card_id: 't_020',
      verification_mode: 'verified',
      commit_shas: ['abcdef1234567890'],
      test_command: 'npm run test:run -- release-train',
      test_exit_code: 0,
      created_at: '2026-12-01T00:00:00.000Z',
    });

    const chosen = selectAuthoritativeReceipt([asserted, verified]);
    expect(chosen?.id).toBe('rcpt_1');

    const receiptsMap = new Map<string, Receipt[]>([['t_020', [asserted, verified]]]);
    const md = generateReceiptChangelogPreview('0.4.0-dev', [card], receiptsMap);
    expect(md).toContain('## 0.4.0-dev');
    expect(md).toContain('### Features');
    expect(md).toContain('**t_020** Release Train UI [VERIFIED]');
    expect(md).toContain('commits: abcdef1');
    expect(md).toContain('`npm run test:run -- release-train` (exit 0)');

    const release = makeRelease({ version: '0.4.0-dev' });
    const rpConfig = buildReleasePleaseConfigPreview(release, [card]);
    expect(rpConfig).toContain('"separate-pull-requests": true');
    expect(rpConfig).toContain('"@bates/web"');
    expect(rpConfig).toContain('"extra-label": "0.4.0-dev"');

    const changeset = buildChangesetSnippetPreview(card, chosen);
    expect(changeset.filename).toBe('.changeset/t_020.md');
    expect(changeset.content).toContain('"@bates/web": minor');
    expect(changeset.content).toContain('- Verification: [VERIFIED]');
  });
});

describe('ReleaseTrain static markup rendering', () => {
  it('renders 0.1.0-dev..0.5.0-dev milestones, staggered release_shipped DitherTransition, receipt changelogs, snippets, and human gate', () => {
    const fixedNow = Date.parse('2026-12-14T12:00:00.000Z');
    const demoReleases = createDemoReleases(fixedNow);
    const demoCards = createDemoReleaseCards(fixedNow);
    const demoReceipts = createDemoReleaseReceipts(fixedNow);

    const markup = renderToStaticMarkup(
      createElement(ReleaseTrain, {
        initialReleases: demoReleases,
        cards: demoCards,
        receiptsByCardId: demoReceipts,
        bearerToken: 'tok_operator_demo',
        rgbFringe: true,
      }),
    );

    // Ordered milestones 0.1.0-dev .. 0.5.0-dev appear in ascending order
    const idx01 = markup.indexOf('data-release-version="0.1.0-dev"');
    const idx02 = markup.indexOf('data-release-version="0.2.0-dev"');
    const idx03 = markup.indexOf('data-release-version="0.3.0-dev"');
    const idx04 = markup.indexOf('data-release-version="0.4.0-dev"');
    const idx05 = markup.indexOf('data-release-version="0.5.0-dev"');
    expect(idx01).toBeGreaterThan(-1);
    expect(idx01).toBeLessThan(idx02);
    expect(idx02).toBeLessThan(idx03);
    expect(idx03).toBeLessThan(idx04);
    expect(idx04).toBeLessThan(idx05);

    // DitherTransition trigger="release_shipped" appears on shipped release numeral + its cards;
    // unshipped milestones and their cards emit data-dither-trigger="none"
    const shippedTriggerMatches =
      markup.match(/data-dither-trigger="release_shipped"/g) ?? [];
    // 0.1.0-dev has 1 milestone numeral wrapper + 3 tagged cards = 4 triggers
    expect(shippedTriggerMatches.length).toBe(4);
    expect(markup).toContain('data-dither-trigger="none"');
    expect(markup).toContain('data-dither-fringe="on"');
    expect(markup).not.toContain('data-dither-phase="pending"');
    expect(markup).not.toContain('<canvas');

    // Progress bars & counts
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('3/3 done (100%)');

    // Tagged cards show semver_bump pills & receipt verification badges
    expect(markup).toContain('minor');
    expect(markup).toContain('patch');
    expect(markup).toContain('major');
    expect(markup).toContain('VERIFIED');
    expect(markup).toContain('AGENT_ASSERTED');
    expect(markup).toContain('UNVERIFIED');

    // Receipt-grounded Markdown changelog preview rendered via MarkdownView
    expect(markup).toContain('Receipt-Grounded Changelog Preview');
    expect(markup).toContain('Raw MD');
    expect(markup).toContain('>0.1.0-dev</h2>');
    expect(markup).toContain('>Features</h3>');
    expect(markup).toContain('commits: a1b2c3d');

    // Copyable release-please-config.json & .changeset/*.md preview controls
    expect(markup).toContain('release-please-config.json');
    expect(markup).toContain('.changeset/t_001.md');
    expect(markup).toContain('Copy Snippet');
    expect(markup).toContain('&quot;separate-pull-requests&quot;: true');

    // Human operator gate controls + locked shipped state
    expect(markup).toContain('Propose Bump');
    expect(markup).toContain('Confirm &amp; Ship Release');
    expect(markup).toContain('Human Operator Gate');
    expect(markup).toContain('Release Locked');
    expect(markup).toContain('Operator Bearer Ready');

    // What Ship Executes dry-run checklist panel on planned/proposed releases
    expect(markup).toContain('What Ship Executes');
    expect(markup).toContain('Lock milestone in Bates ledger (SQLite + SSE + Bayer dither)');
    expect(markup).toContain('Update CHANGELOG.md');
    expect(markup).toContain('Bump package.json version');
    expect(markup).toContain('Commit &amp; create annotated Git tag');
    expect(markup).toContain('Publish GitHub Release (gh release create)');
    expect(markup).toContain('Preview Dry-Run');

    // Aggregate work-hours metrics in train overview and per milestone (0.1.0-dev: 115m active, 150m elapsed, 35m wait)
    expect(markup).toContain('data-testid="release-train-work-metrics"');
    expect(markup).toContain('Active Agent Hours:');
    expect(markup).toContain('Wall-Clock Elapsed:');
    expect(markup).toContain('Waiting/Paused:');
    expect(markup).toContain('data-testid="release-milestone-work-metrics-0.1.0-dev"');
    expect(markup).toContain('1h 55m');
    expect(markup).toContain('2h 30m');
    expect(markup).toContain('35m');
    expect(markup).toContain('(3/3 timed)');
    expect(markup).toContain('data-testid="work-metrics-badge"');
  });

  it('shows Bearer Token Unset notice when no bearerToken prop is provided', () => {
    const release = makeRelease({
      id: 'rel_unauth',
      version: '0.2.0-dev',
      status: 'proposed',
    });
    const markup = renderToStaticMarkup(
      createElement(ReleaseTrain, {
        initialReleases: [release],
        cards: [makeCard({ id: 't_100', target_release: '0.2.0-dev' })],
      }),
    );

    expect(markup).toContain('Bearer Token Unset');
    expect(markup).toContain('Confirm &amp; Ship Release');
    expect(markup).toContain('(0/1 timed)');
  });

  it('celebrates only proposed/planned -> shipped release milestones and their cards and toggles data-dither-fringe', () => {
    expect(shouldCelebrateReleaseShipped(undefined, 'shipped')).toBe(false);
    expect(shouldCelebrateReleaseShipped('shipped', 'shipped')).toBe(false);
    expect(shouldCelebrateReleaseShipped('planned', 'proposed')).toBe(false);
    expect(shouldCelebrateReleaseShipped('proposed', 'shipped')).toBe(true);
    expect(shouldCelebrateReleaseShipped('planned', 'shipped')).toBe(true);

    const prevMap = new Map<string, string>([
      ['milestone:rel_1', 'shipped'],
      ['card:rel_1:t_1', 'shipped'],
      ['milestone:rel_2', 'proposed'],
      ['card:rel_2:t_2', 'proposed'],
      ['card:rel_2:t_3', 'proposed'],
      ['milestone:rel_3', 'planned'],
    ]);
    const celebrated = detectTransitionCelebrationKeys(
      prevMap,
      [
        {
          id: 'milestone:rel_1',
          state: 'shipped',
          celebrationKey: 'milestone:rel_1:shipped:v0.1.0-dev',
        },
        {
          id: 'card:rel_1:t_1',
          state: 'shipped',
          celebrationKey: 'rel_1:t_1:shipped:v0.1.0-dev',
        },
        {
          id: 'milestone:rel_2',
          state: 'shipped',
          celebrationKey: 'milestone:rel_2:shipped:v0.2.0-dev',
        },
        {
          id: 'card:rel_2:t_2',
          state: 'shipped',
          celebrationKey: 'rel_2:t_2:shipped:v0.2.0-dev',
        },
        {
          id: 'card:rel_2:t_3',
          state: 'shipped',
          celebrationKey: 'rel_2:t_3:shipped:v0.2.0-dev',
        },
        {
          id: 'milestone:rel_3',
          state: 'proposed',
          celebrationKey: 'milestone:rel_3:shipped:v0.3.0-dev',
        },
      ],
      shouldCelebrateReleaseShipped,
    );
    expect(celebrated).toEqual([
      'milestone:rel_2:shipped:v0.2.0-dev',
      'rel_2:t_2:shipped:v0.2.0-dev',
      'rel_2:t_3:shipped:v0.2.0-dev',
    ]);

    const fringeOffMarkup = renderToStaticMarkup(
      createElement(ReleaseTrain, {
        initialReleases: [makeRelease({ id: 'rel_shipped', status: 'shipped' })],
        cards: [makeCard({ id: 't_101', target_release: '0.1.0-dev' })],
        rgbFringe: false,
      }),
    );
    expect(fringeOffMarkup).toContain('data-dither-fringe="off"');
    expect(fringeOffMarkup).not.toContain('data-dither-fringe="on"');
  });
});
