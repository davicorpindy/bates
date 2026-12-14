import fs from 'node:fs/promises';
import {
  ReleaseBumpSchema,
  ReleaseStatusSchema,
  SemverBumpSchema,
  validationError,
  type ActorContext,
  type CardColumn,
  type ImportResult,
  type Priority,
  type ReleaseStatus,
  type Store,
} from '@bureauhaus/core';
import { z } from 'zod';
import { compareStrings, sortKeysDeep } from './exporter.js';

const PROJECT_KANBAN_COLUMN_MAP = {
  parked: 'backlog',
  todo: 'ready',
  in_progress: 'in_progress',
  blocked: 'blocked',
  in_review: 'review',
  done: 'done',
} as const satisfies Record<string, CardColumn>;

const ProjectKanbanColumnSchema = z.enum([
  'parked',
  'todo',
  'in_progress',
  'blocked',
  'in_review',
  'done',
]);

const ProjectKanbanPrioritySchema = z.enum(['P0', 'P1', 'P2']);

const StringOrStringArraySchema = z.union([z.string(), z.array(z.string())]);

const ProjectKanbanCardSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    column: ProjectKanbanColumnSchema,
    priority: ProjectKanbanPrioritySchema.default('P1'),
    track: z.string().nullable().optional(),
    owner: z.string().nullable().optional(),
    model_tier: z.string().nullable().optional(),
    review_status: z.string().nullable().optional(),
    operator_decision: z.string().nullable().optional(),
    operator_decision_at: z.string().nullable().optional(),
    operator_note: z.string().nullable().optional(),
    worktree: z.string().nullable().optional(),
    commit: z.string().nullable().optional(),
    depends_on: z.array(z.string().min(1)).optional().default([]),
    target_version: z.string().nullable().optional(),
    semver_bump: SemverBumpSchema.optional().default('none'),
    parallel_group: z.string().nullable().optional(),
    deliverables: StringOrStringArraySchema.nullable().optional(),
    summary: z.string().nullable().optional(),
    notes: StringOrStringArraySchema.nullable().optional(),
    acceptance_criteria: StringOrStringArraySchema.nullable().optional(),
    review_comments: z.union([z.array(z.unknown()), z.string()]).nullable().optional(),
  })
  .passthrough();

const ReleaseTrainMilestoneSchema = z
  .object({
    version: z.string().min(1),
    bump: ReleaseBumpSchema.default('patch'),
    theme: z.string().optional().default(''),
    status: ReleaseStatusSchema.optional(),
    cards: z.array(z.string()).optional().default([]),
  })
  .passthrough();

const ProjectKanbanBoardSchema = z
  .object({
    project: z.string().min(1),
    snapshot_date: z.string().optional(),
    updated_at: z.string().optional(),
    decisions: z.array(z.string()).optional().default([]),
    agent_policy: z.record(z.unknown()).optional(),
    versioning: z
      .object({
        current_main_version: z.string().optional(),
        next_active_version: z.string().optional(),
        policy: z.string().optional(),
        release_train: z.array(ReleaseTrainMilestoneSchema).optional().default([]),
      })
      .passthrough()
      .optional(),
    columns: z.array(z.unknown()).optional(),
    cards: z.array(ProjectKanbanCardSchema).default([]),
  })
  .passthrough();

type ProjectKanbanCard = z.infer<typeof ProjectKanbanCardSchema>;
type ProjectKanbanBoard = z.infer<typeof ProjectKanbanBoardSchema>;

const DEPARTMENT_PALETTE = [
  '#2bb3a3',
  '#3b82f6',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#10b981',
  '#06b6d4',
  '#f97316',
  '#ef4444',
  '#6366f1',
] as const;

function deterministicDepartmentHue(track: string): string {
  let hash = 2166136261;
  for (let i = 0; i < track.length; i += 1) {
    hash ^= track.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % DEPARTMENT_PALETTE.length;
  return DEPARTMENT_PALETTE[index] ?? '#2bb3a3';
}

function formatDepartmentName(track: string): string {
  const words = track
    .trim()
    .split(/[-_\s]+/)
    .filter((w) => w.length > 0);
  if (words.length === 0) {
    return track;
  }
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function formatListSection(heading: string, value: string | string[] | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => item.trim()).filter((item) => item.length > 0);
    if (items.length === 0) {
      return null;
    }
    return `## ${heading}\n${items.map((item) => `- ${item}`).join('\n')}`;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return `## ${heading}\n${trimmed}`;
}

function buildCardDescription(card: ProjectKanbanCard): string {
  const sections: string[] = [];
  const summary = card.summary?.trim();
  if (summary && summary.length > 0) {
    sections.push(summary);
  }
  const deliverables = formatListSection('Deliverables', card.deliverables);
  if (deliverables !== null) {
    sections.push(deliverables);
  }
  const criteria = formatListSection('Acceptance Criteria', card.acceptance_criteria);
  if (criteria !== null) {
    sections.push(criteria);
  }
  const notes = formatListSection('Notes', card.notes);
  if (notes !== null) {
    sections.push(notes);
  }
  return sections.join('\n\n');
}

function buildCardTags(card: ProjectKanbanCard): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const addTag = (tag: string | null | undefined) => {
    if (!tag) {
      return;
    }
    const trimmed = tag.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      tags.push(trimmed);
    }
  };

  if (card.model_tier && card.model_tier.trim().length > 0) {
    addTag(`tier:${card.model_tier.trim()}`);
  }
  if (card.parallel_group && card.parallel_group.trim().length > 0) {
    addTag(`wave:${card.parallel_group.trim()}`);
  }
  if (card.operator_decision && card.operator_decision.trim().length > 0) {
    addTag(`gate:${card.operator_decision.trim()}`);
  }
  return tags;
}

function buildCardMetadataJson(card: ProjectKanbanCard): string {
  const metadata = sortKeysDeep({
    acceptance_criteria: card.acceptance_criteria ?? null,
    commit: card.commit ?? null,
    deliverables: card.deliverables ?? null,
    model_tier: card.model_tier ?? null,
    notes: card.notes ?? null,
    operator_decision: card.operator_decision ?? null,
    operator_decision_at: card.operator_decision_at ?? null,
    operator_note: card.operator_note ?? null,
    owner: card.owner ?? null,
    parallel_group: card.parallel_group ?? null,
    review_comments: card.review_comments ?? null,
    review_status: card.review_status ?? null,
    source: 'project-kanban',
    worktree: card.worktree ?? null,
  });
  return JSON.stringify(metadata);
}

function deriveDecisionTitle(text: string, index: number): string {
  const firstLine = text
    .split(/\r?\n/)[0]
    ?.trim() ?? '';
  if (firstLine.length === 0) {
    return `Project Decision ${index + 1}`;
  }
  if (firstLine.length <= 80) {
    return firstLine;
  }
  return `${firstLine.slice(0, 77).trimEnd()}...`;
}

function buildDepartmentPolicyJson(board: ProjectKanbanBoard): string {
  if (!board.agent_policy) {
    return '{}';
  }
  return JSON.stringify(sortKeysDeep(board.agent_policy));
}

/**
 * Migrate an in-memory parsed `/project-kanban` `board.json` payload into a Bureauhaus `Store`.
 */
export async function migrateProjectKanbanData(
  store: Store,
  boardData: unknown,
  actor: ActorContext,
): Promise<ImportResult> {
  const parsed = ProjectKanbanBoardSchema.safeParse(boardData);
  if (!parsed.success) {
    throw validationError('Invalid /project-kanban board.json payload', {
      issues: parsed.error.issues,
    });
  }

  const board = parsed.data;
  let importedCards = 0;
  let importedDecisions = 0;
  let importedReleases = 0;
  let importedDepartments = 0;

  // 1. Upsert BoardMeta
  await store.upsertBoardMeta(
    {
      id: 'default',
      name: board.project,
      description: `Migrated from /project-kanban (${board.project})`,
      config_json: JSON.stringify(
        sortKeysDeep({
          agent_policy: board.agent_policy ?? {},
          snapshot_date: board.snapshot_date ?? null,
          source: 'project-kanban',
          updated_at: board.updated_at ?? null,
          versioning: board.versioning ?? {},
        }),
      ),
    },
    actor,
  );

  // 2. Create Departments from distinct `track` values (sorted deterministically)
  const trackSet = new Set<string>();
  for (const card of board.cards) {
    const track = card.track?.trim();
    if (track && track.length > 0) {
      trackSet.add(track);
    }
  }
  const distinctTracks = [...trackSet].sort(compareStrings);
  const deptPolicyJson = buildDepartmentPolicyJson(board);
  const defaultWipLimit =
    typeof board.agent_policy?.wip_limit === 'number' &&
    Number.isInteger(board.agent_policy.wip_limit) &&
    board.agent_policy.wip_limit >= 0
      ? board.agent_policy.wip_limit
      : 4;

  for (let idx = 0; idx < distinctTracks.length; idx += 1) {
    const track = distinctTracks[idx];
    if (!track) {
      continue;
    }
    const roomZone = sortKeysDeep({
      floor_style: 'studio_concrete',
      height: 8,
      sign_label: track.toUpperCase(),
      width: 10,
      x: (idx % 4) * 10,
      y: Math.floor(idx / 4) * 8,
    });

    await store.upsertDepartment(
      {
        id: track,
        name: formatDepartmentName(track),
        hue: deterministicDepartmentHue(track),
        wip_limit: defaultWipLimit,
        model_policy_json: deptPolicyJson,
        budget_cap_usd: null,
        room_zone_json: JSON.stringify(roomZone),
      },
      actor,
    );
    importedDepartments += 1;
  }

  // 3. Import versioning.release_train milestones as Release records
  const releaseTrain = board.versioning?.release_train ?? [];
  for (const milestone of releaseTrain) {
    const releaseId = `rel_${milestone.version}`;
    const status: ReleaseStatus = milestone.status ?? 'planned';
    const changelogMd =
      milestone.cards.length > 0
        ? milestone.cards.map((cardId) => `- ${cardId}`).join('\n')
        : '';

    const existingRelease = await store.getRelease(releaseId);
    if (existingRelease === null) {
      await store.createRelease(
        {
          id: releaseId,
          version: milestone.version,
          bump: milestone.bump,
          theme: milestone.theme,
          status,
          changelog_md: changelogMd,
          confirmed_by: status === 'shipped' ? actor.actor_id : null,
          confirmed_at: null,
          tag_name: status === 'shipped' ? `v${milestone.version}` : null,
        },
        actor,
      );
    } else {
      await store.updateRelease(
        {
          id: releaseId,
          version: milestone.version,
          bump: milestone.bump,
          theme: milestone.theme,
          status,
          changelog_md: changelogMd,
        },
        actor,
      );
    }
    importedReleases += 1;
  }

  // 4. Import top-level decisions[] strings as active Decision records
  for (let idx = 0; idx < board.decisions.length; idx += 1) {
    const rawDecision = board.decisions[idx];
    if (rawDecision === undefined) {
      continue;
    }
    const text = rawDecision.trim();
    if (text.length === 0) {
      continue;
    }

    const seqLabel = String(idx + 1).padStart(3, '0');
    const decisionId = `pk_dec_${seqLabel}`;
    const existingDecision = await store.getDecision(decisionId);
    if (existingDecision === null) {
      const proposed = await store.proposeDecision(
        {
          id: decisionId,
          title: deriveDecisionTitle(text, idx),
          rationale: text,
          scope: 'global',
          scope_target: null,
          rule_kind: 'project_decision',
          rule_key: `project-kanban:decision:${seqLabel}`,
          rule_value: text,
        },
        actor,
      );
      await store.updateDecision(
        {
          id: proposed.decision.id,
          expected_version: proposed.decision.version,
          status: 'active',
          approved_by: actor.actor_id,
          approved_at: proposed.decision.created_at,
        },
        actor,
      );
      importedDecisions += 1;
    }
  }

  // 5. Pass 1: Create all cards without dependencies
  const pendingDependencies: Array<{ card_id: string; depends_on_id: string }> = [];

  for (let idx = 0; idx < board.cards.length; idx += 1) {
    const pkCard = board.cards[idx];
    if (!pkCard) {
      continue;
    }
    const column: CardColumn = PROJECT_KANBAN_COLUMN_MAP[pkCard.column];
    const priority: Priority = pkCard.priority;
    const rank = `a${String(idx).padStart(4, '0')}`;
    const department =
      pkCard.track && pkCard.track.trim().length > 0 ? pkCard.track.trim() : null;
    const targetRelease =
      pkCard.target_version && pkCard.target_version.trim().length > 0
        ? pkCard.target_version.trim()
        : null;
    const description = buildCardDescription(pkCard);
    const tags = buildCardTags(pkCard);
    const metadataJson = buildCardMetadataJson(pkCard);

    const existingCard = await store.getCard(pkCard.id);
    if (existingCard === null) {
      await store.createCard(
        {
          id: pkCard.id,
          title: pkCard.title,
          description,
          column,
          priority,
          rank,
          department,
          repo: null,
          branch: null,
          worktree_path: pkCard.worktree ?? null,
          pr_url: null,
          target_release: targetRelease,
          semver_bump: pkCard.semver_bump,
          tags,
          metadata_json: metadataJson,
        },
        actor,
      );
      importedCards += 1;
    }

    for (const depId of pkCard.depends_on) {
      pendingDependencies.push({ card_id: pkCard.id, depends_on_id: depId });
    }
  }

  // 6. Pass 2: Preserve depends_on DAG edges deterministically
  pendingDependencies.sort(
    (a, b) =>
      compareStrings(a.card_id, b.card_id) ||
      compareStrings(a.depends_on_id, b.depends_on_id),
  );
  const existingDeps = await store.listDependencies();
  const existingDepKeys = new Set(
    existingDeps.map((dep) => `${dep.card_id}\0${dep.depends_on_id}`),
  );
  for (const edge of pendingDependencies) {
    const key = `${edge.card_id}\0${edge.depends_on_id}`;
    if (!existingDepKeys.has(key)) {
      await store.addDependency(edge, actor);
      existingDepKeys.add(key);
    }
  }

  return {
    imported_cards: importedCards,
    imported_decisions: importedDecisions,
    imported_releases: importedReleases,
    imported_departments: importedDepartments,
    drifts: [],
  };
}

/**
 * Read a `/project-kanban` `board.json` file from disk and migrate it into a Bureauhaus `Store`.
 */
export async function migrateProjectKanban(
  store: Store,
  boardJsonPath: string,
  actor: ActorContext,
): Promise<ImportResult> {
  const raw = await fs.readFile(boardJsonPath, 'utf8');
  let boardData: unknown;
  try {
    boardData = JSON.parse(raw);
  } catch (error) {
    throw validationError(`Failed to parse JSON from ${boardJsonPath}`, {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  return migrateProjectKanbanData(store, boardData, actor);
}
