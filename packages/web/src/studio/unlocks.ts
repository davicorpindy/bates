/**
 * Verified-output studio decoration unlock ledger.
 *
 * Anti-gamification invariant: unlocks are earned exclusively from passing
 * verified receipts (`verification_mode === 'verified'` and `test_exit_code === 0`)
 * and shipped releases (`status === 'shipped'`). Raw activity, heartbeats,
 * comments, planned/proposed releases, failing tests, and `agent_asserted`
 * receipts grant zero progress.
 */

import type { EventRecord, Receipt, Release } from '@bureauhaus/core';
import type { PropType } from './props-catalog.js';

export const STUDIO_UNLOCK_IDS = [
  'bonsai_garden',
  'espresso_bar_pro',
  'vintage_synthesizer',
  'neon_skyline_sign',
  'retro_arcade_cabinet',
  'gold_espresso_bar',
  'holographic_release_trophy',
] as const;

export type StudioUnlockId = (typeof STUDIO_UNLOCK_IDS)[number];

export type StudioUnlockCategory = 'ambient' | 'lounge' | 'hardware' | 'trophy';

export interface StudioUnlockRequirement {
  readonly minPassingVerifiedReceipts: number;
  readonly minShippedReleases: number;
}

export interface StudioUnlockDefinition {
  readonly id: StudioUnlockId;
  readonly label: string;
  readonly description: string;
  readonly category: StudioUnlockCategory;
  readonly propType: PropType;
  readonly accentColor: string;
  readonly variant: number;
  readonly requirement: StudioUnlockRequirement;
}

export const STUDIO_UNLOCK_CATALOG: readonly StudioUnlockDefinition[] = [
  {
    id: 'bonsai_garden',
    label: 'Zen Bonsai Garden',
    description: 'Awarded for your first verified green test receipt.',
    category: 'ambient',
    propType: 'plant_fiddle',
    accentColor: '#7ce8a4',
    variant: 3,
    requirement: {
      minPassingVerifiedReceipts: 1,
      minShippedReleases: 0,
    },
  },
  {
    id: 'espresso_bar_pro',
    label: 'Dual-Boiler Espresso Bar',
    description: 'Unlocked after 3 passing verified receipts.',
    category: 'lounge',
    propType: 'espresso_machine',
    accentColor: '#e89c4a',
    variant: 1,
    requirement: {
      minPassingVerifiedReceipts: 3,
      minShippedReleases: 0,
    },
  },
  {
    id: 'vintage_synthesizer',
    label: 'Vintage Analog Synthesizer',
    description: 'Unlocked after 5 passing verified receipts.',
    category: 'hardware',
    propType: 'sound_turntable',
    accentColor: '#a394e8',
    variant: 2,
    requirement: {
      minPassingVerifiedReceipts: 5,
      minShippedReleases: 0,
    },
  },
  {
    id: 'neon_skyline_sign',
    label: 'Neon Skyline Marquee',
    description: 'Awarded upon shipping your first confirmed release.',
    category: 'ambient',
    propType: 'whiteboard_release',
    accentColor: '#4be1d6',
    variant: 2,
    requirement: {
      minPassingVerifiedReceipts: 0,
      minShippedReleases: 1,
    },
  },
  {
    id: 'retro_arcade_cabinet',
    label: 'Retro Pixel Arcade Cabinet',
    description: 'Unlocked with 8 passing verified receipts and 1 shipped release.',
    category: 'lounge',
    propType: 'qa_oscilloscope',
    accentColor: '#f2b84b',
    variant: 3,
    requirement: {
      minPassingVerifiedReceipts: 8,
      minShippedReleases: 1,
    },
  },
  {
    id: 'gold_espresso_bar',
    label: 'Brass Reserve Espresso Bar',
    description: 'Unlocked with 12 passing verified receipts and 2 shipped releases.',
    category: 'lounge',
    propType: 'espresso_machine',
    accentColor: '#ffdf8c',
    variant: 2,
    requirement: {
      minPassingVerifiedReceipts: 12,
      minShippedReleases: 2,
    },
  },
  {
    id: 'holographic_release_trophy',
    label: 'Holographic Release Trophy',
    description: 'Master builder honor: 20 passing verified receipts and 3 shipped releases.',
    category: 'trophy',
    propType: 'server_rack',
    accentColor: '#6fa8dc',
    variant: 4,
    requirement: {
      minPassingVerifiedReceipts: 20,
      minShippedReleases: 3,
    },
  },
] as const;

export interface EvaluateStudioUnlocksInput {
  readonly receipts: ReadonlyArray<Receipt>;
  readonly releases: ReadonlyArray<Release>;
  readonly events?: ReadonlyArray<EventRecord> | undefined;
}

export interface StudioUnlockMetrics {
  readonly verifiedReceipts: number;
  readonly passingVerifiedReceipts: number;
  readonly shippedReleases: number;
}

export interface StudioUnlockMilestone {
  readonly id: StudioUnlockId;
  readonly label: string;
  readonly propType: PropType;
  readonly requirement: StudioUnlockRequirement;
  readonly remainingPassingVerifiedReceipts: number;
  readonly remainingShippedReleases: number;
  readonly progressRatio: number;
}

export interface StudioUnlockEvaluation {
  readonly unlockedIds: readonly StudioUnlockId[];
  readonly lockedIds: readonly StudioUnlockId[];
  readonly metrics: StudioUnlockMetrics;
  readonly nextMilestones: readonly StudioUnlockMilestone[];
}

export function isStudioUnlockId(value: string): value is StudioUnlockId {
  return (STUDIO_UNLOCK_IDS as readonly string[]).includes(value);
}

export function getStudioUnlockDefinition(
  id: StudioUnlockId,
): StudioUnlockDefinition | undefined {
  return STUDIO_UNLOCK_CATALOG.find((item) => item.id === id);
}

function isVerifiedReceipt(receipt: Receipt): boolean {
  switch (receipt.verification_mode) {
    case 'verified':
    case 'verified_remote':
      return true;
    case 'client_attested':
    case 'agent_asserted':
      return false;
  }
}

function isPassingVerifiedReceipt(receipt: Receipt): boolean {
  return isVerifiedReceipt(receipt) && receipt.test_exit_code === 0;
}

function isShippedRelease(release: Release): boolean {
  return release.status === 'shipped';
}

function computeProgressRatio(
  requirement: StudioUnlockRequirement,
  passingVerifiedReceipts: number,
  shippedReleases: number,
): number {
  const parts: number[] = [];
  if (requirement.minPassingVerifiedReceipts > 0) {
    parts.push(
      Math.min(1, passingVerifiedReceipts / requirement.minPassingVerifiedReceipts),
    );
  }
  if (requirement.minShippedReleases > 0) {
    parts.push(Math.min(1, shippedReleases / requirement.minShippedReleases));
  }
  if (parts.length === 0) {
    return 1;
  }
  const sum = parts.reduce((acc, value) => acc + value, 0);
  return sum / parts.length;
}

/**
 * Evaluates which Studio decorations are unlocked based strictly on unique
 * verified receipts (`test_exit_code === 0`) and shipped releases.
 */
export function evaluateStudioUnlocks(
  input: EvaluateStudioUnlocksInput,
): StudioUnlockEvaluation {
  // Intentionally ignore `input.events`: activity/heartbeat/comment logs grant 0 unlock progress.
  void input.events;

  const seenReceiptIds = new Set<string>();
  let verifiedReceipts = 0;
  let passingVerifiedReceipts = 0;

  for (const receipt of input.receipts) {
    if (seenReceiptIds.has(receipt.id)) {
      continue;
    }
    seenReceiptIds.add(receipt.id);

    if (isVerifiedReceipt(receipt)) {
      verifiedReceipts += 1;
      if (isPassingVerifiedReceipt(receipt)) {
        passingVerifiedReceipts += 1;
      }
    }
  }

  const seenReleaseIds = new Set<string>();
  let shippedReleases = 0;

  for (const release of input.releases) {
    if (seenReleaseIds.has(release.id)) {
      continue;
    }
    seenReleaseIds.add(release.id);

    if (isShippedRelease(release)) {
      shippedReleases += 1;
    }
  }

  const unlockedIds: StudioUnlockId[] = [];
  const lockedIds: StudioUnlockId[] = [];
  const milestones: StudioUnlockMilestone[] = [];

  for (const item of STUDIO_UNLOCK_CATALOG) {
    const { minPassingVerifiedReceipts, minShippedReleases } = item.requirement;
    const isUnlocked =
      passingVerifiedReceipts >= minPassingVerifiedReceipts &&
      shippedReleases >= minShippedReleases;

    if (isUnlocked) {
      unlockedIds.push(item.id);
    } else {
      lockedIds.push(item.id);
      const remainingPassingVerifiedReceipts = Math.max(
        0,
        minPassingVerifiedReceipts - passingVerifiedReceipts,
      );
      const remainingShippedReleases = Math.max(
        0,
        minShippedReleases - shippedReleases,
      );
      milestones.push({
        id: item.id,
        label: item.label,
        propType: item.propType,
        requirement: item.requirement,
        remainingPassingVerifiedReceipts,
        remainingShippedReleases,
        progressRatio: computeProgressRatio(
          item.requirement,
          passingVerifiedReceipts,
          shippedReleases,
        ),
      });
    }
  }

  milestones.sort((a, b) => {
    if (b.progressRatio !== a.progressRatio) {
      return b.progressRatio - a.progressRatio;
    }
    const remainingA =
      a.remainingPassingVerifiedReceipts + a.remainingShippedReleases;
    const remainingB =
      b.remainingPassingVerifiedReceipts + b.remainingShippedReleases;
    return remainingA - remainingB;
  });

  return {
    unlockedIds,
    lockedIds,
    metrics: {
      verifiedReceipts,
      passingVerifiedReceipts,
      shippedReleases,
    },
    nextMilestones: milestones,
  };
}
