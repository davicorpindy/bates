import {
  DefaultDagEngine,
  SqliteStore,
  isBureauhausError,
  type ActorContext,
  type ErrorCode,
  type ReceiptVerifier,
  type SemverBump,
} from '@bureauhaus/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUREAUHAUS_RELEASE_VERSION,
  bumpSemver,
  confirmAndShipRelease,
  emitChangesetMarkdown,
  emitReleasePleaseConfig,
  generateReceiptChangelog,
  getChangesetFilename,
  parseSemver,
  proposeSemverRelease,
} from './index.js';

const USER_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_1',
};

const AGENT_ACTOR: ActorContext = {
  actor_type: 'agent',
  actor_id: 'agent_release_bot',
  agent_model: 'flash',
  session_id: 'sess_release_1',
};

const SYSTEM_ACTOR: ActorContext = {
  actor_type: 'system',
  actor_id: 'scheduler',
};

const VERIFIED_TAG_VERIFIER: ReceiptVerifier = {
  async verify(input) {
    const isVerified = input.submission.branch.startsWith('verified/');
    return {
      valid: true,
      verification_mode: isVerified ? 'verified' : 'agent_asserted',
      branch: input.submission.branch,
      commit_shas: [...input.submission.commit_shas],
      diffstat: input.submission.diffstat ?? '1 file changed, 10 insertions(+)',
      verification_details: { verifier: 'test-stub', verified: isVerified },
      verified_at: isVerified ? new Date().toISOString() : null,
    };
  },
};

async function expectErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: ErrorCode,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(isBureauhausError(caught)).toBe(true);
  if (isBureauhausError(caught)) {
    expect(caught.code).toBe(expectedCode);
  }
}

async function createCompletedCardWithReceipt(
  store: SqliteStore,
  params: {
    id: string;
    title: string;
    description?: string;
    targetRelease: string;
    semverBump: SemverBump;
    branch: string;
    commitSha: string;
    diffstat: string;
    testCommand: string;
    testOutputTail?: string;
  },
): Promise<void> {
  await store.createCard(
    {
      id: params.id,
      title: params.title,
      description: params.description ?? 'RAW_AGENT_PROSE_SHOULD_NOT_LEAK',
      column: 'ready',
      priority: 'P1',
      target_release: params.targetRelease,
      semver_bump: params.semverBump,
    },
    USER_ACTOR,
  );

  const claim = await store.claimCard(
    {
      card_id: params.id,
      agent_id: AGENT_ACTOR.actor_id,
      session_id: 'sess_worker',
      agent_model: 'flash',
    },
    AGENT_ACTOR,
  );

  await store.completeCard(
    {
      card_id: params.id,
      agent_id: AGENT_ACTOR.actor_id,
      session_id: 'sess_worker',
      lease_token: claim.lease_token,
      receipt: {
        branch: params.branch,
        commit_shas: [params.commitSha],
        diffstat: params.diffstat,
        test_command: params.testCommand,
        test_exit_code: 0,
        test_output_tail:
          params.testOutputTail ?? 'SECRET_TEST_OUTPUT_TAIL_PROSE',
      },
    },
    AGENT_ACTOR,
  );
}

const openStores: SqliteStore[] = [];

function createTestStore(verifier?: ReceiptVerifier): SqliteStore {
  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
    ...(verifier !== undefined ? { receipt_verifier: verifier } : {}),
  });
  openStores.push(store);
  return store;
}

afterEach(async () => {
  while (openStores.length > 0) {
    const store = openStores.pop();
    if (store) {
      await store.close();
    }
  }
});

describe('@bureauhaus/release', () => {
  it('exports package version aligned with core', () => {
    expect(BUREAUHAUS_RELEASE_VERSION).toBe('0.1.0-dev');
  });

  describe('parseSemver & bumpSemver (Smart SemVer 2.0.0)', () => {
    it('parses valid SemVer strings and rejects malformed versions', () => {
      expect(parseSemver('0.1.0-dev')).toEqual({
        major: 0,
        minor: 1,
        patch: 0,
        prerelease: 'dev',
        build: null,
      });
      expect(parseSemver('v2.3.4-alpha.1+build.9')).toEqual({
        major: 2,
        minor: 3,
        patch: 4,
        prerelease: 'alpha.1',
        build: 'build.9',
      });

      expect(() => parseSemver('1.2')).toThrow();
      expect(() => parseSemver('01.2.3')).toThrow();
    });

    it('enforces 0.x policy: major intents bump minor unless allowMajorOneZero or preOneZero=false', () => {
      expect(bumpSemver('0.1.4', 'major')).toBe('0.2.0');
      expect(bumpSemver('0.1.4', 'major', { preOneZero: true })).toBe('0.2.0');
      expect(bumpSemver('0.1.4', 'major', { allowMajorOneZero: true })).toBe('1.0.0');
      expect(bumpSemver('0.1.4', 'major', { preOneZero: false })).toBe('1.0.0');
    });

    it('bumps minor and patch cleanly and strips or preserves -dev', () => {
      expect(bumpSemver('0.1.4-dev', 'minor')).toBe('0.2.0');
      expect(bumpSemver('0.1.4-dev', 'patch')).toBe('0.1.5');
      expect(bumpSemver('0.1.4-dev', 'patch', { preserveDev: true })).toBe('0.1.5-dev');
      expect(bumpSemver('1.2.3', 'major')).toBe('2.0.0');
      expect(bumpSemver('1.2.3', 'minor')).toBe('1.3.0');
      expect(bumpSemver('1.2.3', 'patch')).toBe('1.2.4');
      expect(bumpSemver('0.1.0-dev', 'none')).toBe('0.1.0');
      expect(bumpSemver('0.1.0-dev', 'none', { preserveDev: true })).toBe('0.1.0-dev');
    });
  });

  describe('proposeSemverRelease & generateReceiptChangelog', () => {
    it('computes Smart SemVer bump, rationale counts, and receipt-grounded changelog without raw agent prose', async () => {
      const store = createTestStore(VERIFIED_TAG_VERIFIER);

      await createCompletedCardWithReceipt(store, {
        id: 't_fix',
        title: 'Fix SQLite lock retry',
        description: 'DO_NOT_LEAK_FIX_DESCRIPTION',
        targetRelease: 'train-1',
        semverBump: 'patch',
        branch: 'verified/fix-lock',
        commitSha: 'aaaa111122223333444455556666777788889999',
        diffstat: '1 file changed, 12 insertions(+)',
        testCommand: 'npm run test:run -- lock.test.ts',
        testOutputTail: 'DO_NOT_LEAK_FIX_TAIL',
      });

      await createCompletedCardWithReceipt(store, {
        id: 't_feat',
        title: 'Add Release Train engine',
        description: 'DO_NOT_LEAK_FEAT_DESCRIPTION',
        targetRelease: 'train-1',
        semverBump: 'minor',
        branch: 'agent/feat-release',
        commitSha: 'bbbb111122223333444455556666777788889999',
        diffstat: '4 files changed, 240 insertions(+)',
        testCommand: 'npm run test:run -- release.test.ts',
        testOutputTail: 'DO_NOT_LEAK_FEAT_TAIL',
      });

      await store.createCard(
        {
          id: 't_unverified',
          title: 'Pending docs card',
          description: 'DO_NOT_LEAK_UNVERIFIED_DESCRIPTION',
          column: 'review',
          target_release: 'train-1',
          semver_bump: 'none',
        },
        USER_ACTOR,
      );

      const proposal = await proposeSemverRelease(
        store,
        {
          targetRelease: 'train-1',
          currentVersion: '0.1.0-dev',
          theme: 'Wave 3 Release Train',
        },
        AGENT_ACTOR,
      );

      expect(proposal.proposedBump).toBe('minor');
      expect(proposal.nextVersion).toBe('0.2.0');
      expect(proposal.rationale).toEqual({
        totalCards: 3,
        breakingCount: 0,
        featureCount: 1,
        fixCount: 1,
        noneCount: 1,
        unverifiedCount: 2, // t_feat is agent_asserted, t_unverified has no receipt
        preOneZeroApplied: false,
        requiresMajorConfirmation: false,
      });

      expect(proposal.release.status).toBe('proposed');
      expect(proposal.release.version).toBe('0.2.0');
      expect(proposal.release.bump).toBe('minor');
      expect(proposal.release.theme).toBe('Wave 3 Release Train');
      expect(proposal.release.changelog_md).toBe(proposal.changelogMd);

      expect(proposal.changelogMd).toContain('## 0.2.0');
      expect(proposal.changelogMd).toContain('### Features');
      expect(proposal.changelogMd).toContain('### Fixes');
      expect(proposal.changelogMd).toContain('### Other');
      expect(proposal.changelogMd).toContain('[VERIFIED]');
      expect(proposal.changelogMd).toContain('[AGENT_ASSERTED]');
      expect(proposal.changelogMd).toContain('[UNVERIFIED — no receipt recorded]');
      expect(proposal.changelogMd).toContain('aaaa111');
      expect(proposal.changelogMd).toContain('bbbb111');
      expect(proposal.changelogMd).toContain('4 files changed, 240 insertions(+)');
      expect(proposal.changelogMd).toContain('`npm run test:run -- release.test.ts` (exit 0)');
      expect(proposal.changelogMd).not.toContain('DO_NOT_LEAK');
    });

    it('defaults bump to patch when all cards have semver_bump=none and applies 0.x major->minor guard', async () => {
      const store = createTestStore();

      await store.createCard(
        {
          id: 't_none_only',
          title: 'Internal cleanup',
          column: 'done',
          target_release: 'train-none',
          semver_bump: 'none',
        },
        USER_ACTOR,
      );

      const noneProposal = await proposeSemverRelease(
        store,
        { targetRelease: 'train-none', currentVersion: '0.1.0-dev' },
        USER_ACTOR,
      );
      expect(noneProposal.proposedBump).toBe('patch');
      expect(noneProposal.nextVersion).toBe('0.1.1');

      await store.createCard(
        {
          id: 't_breaking',
          title: 'Breaking schema change',
          column: 'done',
          target_release: 'train-breaking',
          semver_bump: 'major',
        },
        USER_ACTOR,
      );

      const preOneZeroProposal = await proposeSemverRelease(
        store,
        { targetRelease: 'train-breaking', currentVersion: '0.2.0' },
        USER_ACTOR,
      );
      expect(preOneZeroProposal.proposedBump).toBe('major');
      expect(preOneZeroProposal.nextVersion).toBe('0.3.0');
      expect(preOneZeroProposal.rationale.preOneZeroApplied).toBe(true);
      expect(preOneZeroProposal.rationale.requiresMajorConfirmation).toBe(true);

      const oneZeroProposal = await proposeSemverRelease(
        store,
        {
          targetRelease: 'train-breaking',
          currentVersion: '0.2.0',
          allowMajorOneZero: true,
        },
        USER_ACTOR,
      );
      expect(oneZeroProposal.nextVersion).toBe('1.0.0');
      expect(oneZeroProposal.rationale.preOneZeroApplied).toBe(false);
      expect(oneZeroProposal.rationale.requiresMajorConfirmation).toBe(false);

      // Re-proposing for the same nextVersion updates the existing unshipped release
      const updated = await proposeSemverRelease(
        store,
        {
          targetRelease: 'train-breaking',
          currentVersion: '0.2.0',
          allowMajorOneZero: true,
          theme: 'Updated 1.0 theme',
        },
        USER_ACTOR,
      );
      expect(updated.release.id).toBe(oneZeroProposal.release.id);
      expect(updated.release.theme).toBe('Updated 1.0 theme');
    });

    it('produces identical changelog output regardless of input card/receipt order', async () => {
      const store = createTestStore(VERIFIED_TAG_VERIFIER);
      await createCompletedCardWithReceipt(store, {
        id: 'c_b',
        title: 'Card B',
        targetRelease: 'train-det',
        semverBump: 'minor',
        branch: 'verified/b',
        commitSha: '1234567890abcdef',
        diffstat: '1 file changed, 5 insertions(+)',
        testCommand: 'npm test',
      });
      await createCompletedCardWithReceipt(store, {
        id: 'c_a',
        title: 'Card A',
        targetRelease: 'train-det',
        semverBump: 'minor',
        branch: 'verified/a',
        commitSha: 'fedcba0987654321',
        diffstat: '2 files changed, 8 insertions(+)',
        testCommand: 'npm test',
      });

      const cards = await store.listCards({ target_release: 'train-det' });
      const receipts = await store.listReceipts();
      const mapForward = new Map(
        cards.map((card) => [
          card.id,
          receipts.filter((r) => r.card_id === card.id),
        ]),
      );
      const mapReverse = new Map(
        [...cards].reverse().map((card) => [
          card.id,
          receipts.filter((r) => r.card_id === card.id).reverse(),
        ]),
      );

      const md1 = generateReceiptChangelog('0.2.0', cards, mapForward);
      const md2 = generateReceiptChangelog(
        '0.2.0',
        [...cards].reverse(),
        mapReverse,
      );
      expect(md1).toBe(md2);
    });
  });

  describe('confirmAndShipRelease (human operator gate)', () => {
    it('rejects agent and system actors with POLICY_DENIED and does not mutate release', async () => {
      const store = createTestStore();
      await store.createCard(
        {
          id: 't_gate',
          title: 'Operator gated feature',
          column: 'done',
          target_release: 'train-gate',
          semver_bump: 'minor',
        },
        USER_ACTOR,
      );

      const proposal = await proposeSemverRelease(
        store,
        { targetRelease: 'train-gate', currentVersion: '0.1.0-dev' },
        AGENT_ACTOR,
      );

      await expectErrorCode(
        () => confirmAndShipRelease(store, proposal.release.id, AGENT_ACTOR),
        'POLICY_DENIED',
      );
      await expectErrorCode(
        () => confirmAndShipRelease(store, proposal.release.id, SYSTEM_ACTOR),
        'POLICY_DENIED',
      );

      const unchanged = await store.getRelease(proposal.release.id);
      expect(unchanged?.status).toBe('proposed');
      expect(unchanged?.confirmed_by).toBeNull();
      expect(unchanged?.tag_name).toBeNull();
    });

    it('ships release for user actor, stamps tag_name and confirmed_by, and rejects duplicate ships', async () => {
      const store = createTestStore();
      await store.createCard(
        {
          id: 't_ship',
          title: 'Shippable feature',
          column: 'done',
          target_release: 'train-ship',
          semver_bump: 'minor',
        },
        USER_ACTOR,
      );

      const proposal = await proposeSemverRelease(
        store,
        { targetRelease: 'train-ship', currentVersion: '0.1.0' },
        USER_ACTOR,
      );

      const shipped = await confirmAndShipRelease(
        store,
        proposal.release.id,
        USER_ACTOR,
        { idempotencyKey: 'ship-key-1' },
      );

      expect(shipped.release.status).toBe('shipped');
      expect(shipped.release.confirmed_by).toBe(USER_ACTOR.actor_id);
      expect(shipped.release.confirmed_at).not.toBeNull();
      expect(shipped.release.tag_name).toBe('v0.2.0');
      expect(shipped.event.event_type).toBe('release.shipped');

      // Idempotent replay succeeds with identical result
      const replayed = await confirmAndShipRelease(
        store,
        proposal.release.id,
        USER_ACTOR,
        { idempotencyKey: 'ship-key-1' },
      );
      expect(replayed.release.tag_name).toBe('v0.2.0');

      // Non-idempotent repeat ship fails with VERSION_CONFLICT
      await expectErrorCode(
        () => confirmAndShipRelease(store, proposal.release.id, USER_ACTOR),
        'VERSION_CONFLICT',
      );
    });
  });

  describe('config emitters (release-please & changesets)', () => {
    it('emits deterministic, valid release-please-config.json and .release-please-manifest.json', async () => {
      const store = createTestStore();
      const r1 = await store.createRelease(
        { version: '0.1.0', bump: 'minor', status: 'shipped', tag_name: 'v0.1.0' },
        USER_ACTOR,
      );
      const r2 = await store.createRelease(
        { version: '0.2.0', bump: 'minor', status: 'shipped', tag_name: 'v0.2.0' },
        USER_ACTOR,
      );
      const r3 = await store.createRelease(
        { version: '0.3.0', bump: 'minor', status: 'proposed' },
        USER_ACTOR,
      );

      const pkgListA = [
        { path: 'packages/release', packageName: '@bureauhaus/release' },
        { path: 'packages/core', packageName: '@bureauhaus/core' },
      ];
      const pkgListB = [...pkgListA].reverse();

      const out1 = emitReleasePleaseConfig(
        [r3.release, r1.release, r2.release],
        pkgListA,
      );
      const out2 = emitReleasePleaseConfig(
        [r1.release, r2.release, r3.release],
        pkgListB,
      );

      expect(out1.configJson).toBe(out2.configJson);
      expect(out1.manifestJson).toBe(out2.manifestJson);

      const parsedConfig = JSON.parse(out1.configJson) as {
        $schema: string;
        packages: Record<string, { 'package-name': string; 'release-type': string }>;
      };
      const parsedManifest = JSON.parse(out1.manifestJson) as Record<string, string>;

      expect(Object.keys(parsedConfig.packages)).toEqual([
        'packages/core',
        'packages/release',
      ]);
      expect(parsedConfig.packages['packages/release']?.['package-name']).toBe(
        '@bureauhaus/release',
      );
      // Uses highest shipped release version (0.2.0) rather than proposed (0.3.0)
      expect(parsedManifest).toEqual({
        'packages/core': '0.2.0',
        'packages/release': '0.2.0',
      });
    });

    it('emits deterministic .changeset/<card.id>.md frontmatter and receipt summary', async () => {
      const store = createTestStore(VERIFIED_TAG_VERIFIER);
      await createCompletedCardWithReceipt(store, {
        id: 't_019',
        title: 'Implement Release Train engine',
        description: 'RAW_PROSE_EXCLUDED',
        targetRelease: 'v0.2.0',
        semverBump: 'minor',
        branch: 'verified/t019-release',
        commitSha: 'deadbeef1234567890',
        diffstat: '4 files changed, 420 insertions(+)',
        testCommand: 'npm run test:run -- release.test.ts',
        testOutputTail: 'RAW_TAIL_EXCLUDED',
      });

      const card = await store.getCardOrThrow('t_019');
      const receipts = await store.listReceipts('t_019');
      const receipt = receipts[0] ?? null;

      expect(getChangesetFilename(card.id)).toBe('.changeset/t_019.md');

      const md1 = emitChangesetMarkdown(card, receipt, '@bureauhaus/release');
      const md2 = emitChangesetMarkdown(card, receipt, '@bureauhaus/release');
      expect(md1).toBe(md2);
      expect(md1).toContain('---\n"@bureauhaus/release": minor\n---');
      expect(md1).toContain('t_019: Implement Release Train engine');
      expect(md1).toContain('[VERIFIED]');
      expect(md1).toContain('deadbee');
      expect(md1).toContain('4 files changed, 420 insertions(+)');
      expect(md1).toContain('`npm run test:run -- release.test.ts` (exit 0)');
      expect(md1).not.toContain('RAW_PROSE_EXCLUDED');
      expect(md1).not.toContain('RAW_TAIL_EXCLUDED');

      // Handles none bump and missing receipt cleanly
      const noneCard = { ...card, semver_bump: 'none' as const };
      const noneMd = emitChangesetMarkdown(noneCard, null, '@bureauhaus/release');
      expect(noneMd).toContain('---\n---');
      expect(noneMd).toContain('[UNVERIFIED — no receipt recorded]');
    });
  });
});
