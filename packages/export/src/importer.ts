import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BoardMetaSchema,
  CardSchema,
  DecisionSchema,
  DepartmentSchema,
  NonEmptyStringSchema,
  ReleaseSchema,
  Sha256Schema,
  SqliteStore,
  type ActorContext,
  type Card,
  type Decision,
  type ExportHashRecord,
  type ImportDriftItem,
  type ImportResult,
  type Store,
} from '@bates/core';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { compareStrings, normalizeLf, sha256Hex } from './exporter.js';

const HashManifestSchema = z.record(z.string(), Sha256Schema);

const BoardJsonImportSchema = z.object({
  board_meta: BoardMetaSchema.nullable().optional(),
  departments: z.array(DepartmentSchema).optional(),
  releases: z.array(ReleaseSchema).optional(),
});

const DependsOnSchema = z.array(NonEmptyStringSchema);

interface ParsedMarkdownDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

function parseMarkdownFrontmatter(rawText: string): ParsedMarkdownDocument | null {
  const content = normalizeLf(rawText);
  if (!content.startsWith('---\n')) {
    return null;
  }

  const rest = content.slice(4);
  let yamlSlice: string;
  let bodySlice: string;

  if (rest.startsWith('---\n')) {
    yamlSlice = '';
    bodySlice = rest.slice(4);
  } else if (rest === '---') {
    yamlSlice = '';
    bodySlice = '';
  } else {
    const closeNewlineIdx = rest.indexOf('\n---\n');
    if (closeNewlineIdx !== -1) {
      yamlSlice = rest.slice(0, closeNewlineIdx);
      bodySlice = rest.slice(closeNewlineIdx + 5);
    } else if (rest.endsWith('\n---')) {
      yamlSlice = rest.slice(0, rest.length - 4);
      bodySlice = '';
    } else {
      return null;
    }
  }

  let parsedYaml: unknown;
  try {
    parsedYaml = yamlSlice.length === 0 ? {} : parseYaml(yamlSlice);
  } catch {
    return null;
  }

  if (parsedYaml === null) {
    parsedYaml = {};
  }
  if (typeof parsedYaml !== 'object' || Array.isArray(parsedYaml)) {
    return null;
  }

  let body = bodySlice;
  if (body.startsWith('\n')) {
    body = body.slice(1);
  }
  if (body.endsWith('\n')) {
    body = body.slice(0, -1);
  }

  return {
    frontmatter: parsedYaml as Record<string, unknown>,
    body,
  };
}

async function readManifestHashes(inputDir: string): Promise<Map<string, string>> {
  let raw: string | undefined;
  for (const filename of ['.bates-hashes.json', '.bureauhaus-hashes.json']) {
    try {
      raw = await fs.readFile(path.join(inputDir, filename), 'utf8');
      break;
    } catch {
      // Try next manifest name
    }
  }
  if (raw === undefined) {
    return new Map();
  }

  try {
    const json: unknown = JSON.parse(raw);
    const parsed = HashManifestSchema.safeParse(json);
    if (!parsed.success) {
      return new Map();
    }
    return new Map(Object.entries(parsed.data));
  } catch {
    return new Map();
  }
}

async function listSortedMarkdownFiles(dirPath: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch {
    return [];
  }
  return entries.filter((name) => name.endsWith('.md')).sort(compareStrings);
}

async function recordDriftDecision(
  store: Store,
  actor: ActorContext,
  drift: ImportDriftItem,
): Promise<void> {
  const summaryReason =
    drift.reason === 'modified_on_disk'
      ? `Disk file ${drift.rel_path} was modified outside Bates (expected sha256 ${drift.expected_sha256}, actual sha256 ${drift.actual_sha256}).`
      : `Disk file ${drift.rel_path} failed schema validation (${drift.reason}).`;

  await store.proposeDecision(
    {
      title: `Import drift detected: ${drift.rel_path}`,
      rationale: `${summaryReason} Import aborted for this entity to avoid silently clobbering state.`,
      scope: 'repo',
      scope_target: drift.rel_path,
      rule_kind: 'import_drift',
      rule_key: `import_drift:${drift.rel_path}`,
      rule_value: JSON.stringify({
        rel_path: drift.rel_path,
        entity_type: drift.entity_type,
        entity_id: drift.entity_id,
        expected_sha256: drift.expected_sha256,
        actual_sha256: drift.actual_sha256,
        reason: drift.reason,
      }),
      source_hash: drift.actual_sha256,
    },
    actor,
  );
}

function stemFromMarkdownFilename(fileName: string): string {
  return fileName.endsWith('.md') ? fileName.slice(0, -3) : fileName;
}

function extractEntityId(parsed: ParsedMarkdownDocument | null, fallbackId: string): string {
  const idVal = parsed?.frontmatter.id;
  if (typeof idVal === 'string' && idVal.length > 0) {
    return idVal;
  }
  return fallbackId;
}

async function resolveExpectedHash(
  store: Store,
  manifestHashes: ReadonlyMap<string, string>,
  relPath: string,
): Promise<string | null> {
  const dbHash = await store.getExportHash(relPath);
  if (dbHash !== null) {
    return dbHash.sha256;
  }
  return manifestHashes.get(relPath) ?? null;
}

function preserveSqliteCardSummaryAndTiming(
  store: SqliteStore,
  card: Card,
  isNewCard: boolean,
  actor: ActorContext,
): void {
  store.runInWriteTx(() => {
    if (isNewCard) {
      store.db
        .prepare(
          `UPDATE cards
           SET metadata_json = CASE WHEN "column" = 'done' THEN ? ELSE metadata_json END,
               completion_summary = ?,
               started_at = ?,
               completed_at = ?,
               version = ?,
               reclaim_count = ?,
               created_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          card.metadata_json,
          card.completion_summary ?? '',
          card.started_at ?? null,
          card.completed_at ?? null,
          card.version,
          card.reclaim_count,
          card.created_at,
          card.updated_at,
          card.id,
        );
    } else {
      const updates: string[] = [];
      const params: Array<string | null> = [];
      if (card.completion_summary !== undefined) {
        updates.push('completion_summary = ?');
        params.push(card.completion_summary);
      }
      if (card.started_at !== undefined) {
        updates.push('started_at = ?');
        params.push(card.started_at);
      }
      if (card.completed_at !== undefined) {
        updates.push('completed_at = ?');
        params.push(card.completed_at);
      }
      if (updates.length > 0) {
        params.push(card.id);
        store.db
          .prepare(`UPDATE cards SET ${updates.join(', ')} WHERE id = ?`)
          .run(...params);
      }
    }

    const activeWorkMs =
      typeof card.active_work_ms === 'number' && Number.isFinite(card.active_work_ms)
        ? Math.max(0, Math.round(card.active_work_ms))
        : 0;
    const waitingMs =
      typeof card.waiting_ms === 'number' && Number.isFinite(card.waiting_ms)
        ? Math.max(0, Math.round(card.waiting_ms))
        : 0;

    if (activeWorkMs === 0 && waitingMs === 0) {
      return;
    }

    const nonImportRow = store.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM card_work_segments WHERE card_id = ? AND id NOT LIKE 'seg_import_%'",
      )
      .get(card.id) as { cnt: number } | undefined;

    if ((nonImportRow?.cnt ?? 0) > 0) {
      return;
    }

    store.db
      .prepare("DELETE FROM card_work_segments WHERE card_id = ? AND id LIKE 'seg_import_%'")
      .run(card.id);

    const parsedAnchor = Date.parse(card.started_at ?? card.created_at);
    const anchorMs = Number.isFinite(parsedAnchor) ? parsedAnchor : Date.now();
    const sessionId = actor.session_id ?? 'import';
    const insertStmt = store.db.prepare(
      `INSERT INTO card_work_segments (
         id, card_id, agent_id, session_id, lease_token, kind, started_at, ended_at, note
       ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    );

    if (activeWorkMs > 0) {
      insertStmt.run(
        `seg_import_work_${card.id}`,
        card.id,
        actor.actor_id,
        sessionId,
        'working',
        new Date(anchorMs).toISOString(),
        new Date(anchorMs + activeWorkMs).toISOString(),
        'imported active work metric',
      );
    }

    if (waitingMs > 0) {
      const waitStartMs = anchorMs + activeWorkMs;
      insertStmt.run(
        `seg_import_wait_${card.id}`,
        card.id,
        actor.actor_id,
        sessionId,
        'waiting_input',
        new Date(waitStartMs).toISOString(),
        new Date(waitStartMs + waitingMs).toISOString(),
        'imported waiting metric',
      );
    }
  });
}

/**
 * Import exported board artifacts (`board.json`, `cards/*.md`, `decisions/*.md`)
 * with 3-way SHA-256 drift detection against `store.getExportHash(...)` and
 * `.bates-hashes.json` (with `.bureauhaus-hashes.json` fallback).
 */
export async function importBoard(
  store: Store,
  inputDir: string,
  actor: ActorContext,
): Promise<ImportResult> {
  const manifestHashes = await readManifestHashes(inputDir);
  const drifts: ImportDriftItem[] = [];
  let importedCards = 0;
  let importedDecisions = 0;
  let importedReleases = 0;
  let importedDepartments = 0;

  // 1. Optional board.json for board_meta, departments, and releases
  const boardJsonRelPath = 'board.json';
  const boardJsonAbsPath = path.join(inputDir, boardJsonRelPath);
  let boardJsonBytes: Buffer | null = null;
  try {
    boardJsonBytes = await fs.readFile(boardJsonAbsPath);
  } catch {
    boardJsonBytes = null;
  }

  if (boardJsonBytes !== null) {
    const actualSha256 = sha256Hex(boardJsonBytes);
    const expectedSha256 = await resolveExpectedHash(store, manifestHashes, boardJsonRelPath);

    if (expectedSha256 !== null && actualSha256 !== expectedSha256) {
      const drift: ImportDriftItem = {
        rel_path: boardJsonRelPath,
        entity_type: 'board',
        entity_id: null,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'modified_on_disk',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
    } else {
      let parsedJson: unknown = null;
      let validBoardJson = false;
      try {
        parsedJson = JSON.parse(boardJsonBytes.toString('utf8'));
        validBoardJson = true;
      } catch {
        validBoardJson = false;
      }

      const validated = validBoardJson
        ? BoardJsonImportSchema.safeParse(parsedJson)
        : null;

      if (validated === null || !validated.success) {
        const drift: ImportDriftItem = {
          rel_path: boardJsonRelPath,
          entity_type: 'board',
          entity_id: null,
          expected_sha256: expectedSha256,
          actual_sha256: actualSha256,
          reason: 'schema_error',
        };
        drifts.push(drift);
        await recordDriftDecision(store, actor, drift);
      } else {
        const data = validated.data;
        if (data.board_meta !== undefined && data.board_meta !== null) {
          const existingMeta = await store.getBoardMeta();
          if (existingMeta === null || expectedSha256 === null) {
            await store.upsertBoardMeta(
              {
                id: data.board_meta.id,
                name: data.board_meta.name,
                description: data.board_meta.description,
                config_json: data.board_meta.config_json,
              },
              actor,
            );
          }
        }

        const departments = [...(data.departments ?? [])].sort((a, b) =>
          compareStrings(a.id, b.id),
        );
        for (const dept of departments) {
          const existingDept = await store.getDepartment(dept.id);
          if (existingDept === null || expectedSha256 === null) {
            await store.upsertDepartment(
              {
                id: dept.id,
                name: dept.name,
                hue: dept.hue,
                wip_limit: dept.wip_limit,
                model_policy_json: dept.model_policy_json,
                budget_cap_usd: dept.budget_cap_usd,
                room_zone_json: dept.room_zone_json,
              },
              actor,
            );
            importedDepartments += 1;
          }
        }

        const releases = [...(data.releases ?? [])].sort(
          (a, b) => compareStrings(a.version, b.version) || compareStrings(a.id, b.id),
        );
        for (const release of releases) {
          const existingRelease = await store.getRelease(release.id);
          if (existingRelease === null) {
            await store.createRelease(
              {
                id: release.id,
                version: release.version,
                bump: release.bump,
                theme: release.theme,
                status: release.status,
                changelog_md: release.changelog_md,
                confirmed_by: release.confirmed_by,
                confirmed_at: release.confirmed_at,
                tag_name: release.tag_name,
              },
              actor,
            );
            importedReleases += 1;
          } else if (expectedSha256 === null) {
            await store.updateRelease(
              {
                id: release.id,
                version: release.version,
                bump: release.bump,
                theme: release.theme,
                status: release.status,
                changelog_md: release.changelog_md,
                confirmed_by: release.confirmed_by,
                confirmed_at: release.confirmed_at,
                tag_name: release.tag_name,
              },
              actor,
            );
            importedReleases += 1;
          }
        }

        const hashRecord: ExportHashRecord = {
          rel_path: boardJsonRelPath,
          sha256: actualSha256,
          entity_type: 'board',
          entity_id: data.board_meta?.id ?? null,
          updated_at: data.board_meta?.updated_at ?? new Date().toISOString(),
        };
        await store.setExportHash(hashRecord);
      }
    }
  }

  // 2. Pass 1 for cards/*.md (sorted deterministically)
  const cardsDir = path.join(inputDir, 'cards');
  const cardFiles = await listSortedMarkdownFiles(cardsDir);
  const pendingDependencies: Array<{ card_id: string; depends_on_id: string }> = [];

  for (const fileName of cardFiles) {
    const relPath = `cards/${fileName}`;
    const absPath = path.join(cardsDir, fileName);
    const rawBytes = await fs.readFile(absPath);
    const actualSha256 = sha256Hex(rawBytes);
    const expectedSha256 = await resolveExpectedHash(store, manifestHashes, relPath);
    const parsedDoc = parseMarkdownFrontmatter(rawBytes.toString('utf8'));
    const fallbackId = stemFromMarkdownFilename(fileName);
    const entityId = extractEntityId(parsedDoc, fallbackId);

    if (expectedSha256 !== null && actualSha256 !== expectedSha256) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'card',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'modified_on_disk',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    if (parsedDoc === null) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'card',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'schema_error',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    const { depends_on: rawDependsOn, ...cardFields } = parsedDoc.frontmatter;
    const depsParsed =
      rawDependsOn === undefined
        ? { success: true as const, data: [] as string[] }
        : DependsOnSchema.safeParse(rawDependsOn);
    const cardParsed = CardSchema.safeParse({
      ...cardFields,
      description: parsedDoc.body,
    });

    if (!depsParsed.success || !cardParsed.success) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'card',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'schema_error',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    const card: Card = cardParsed.data;
    const dependsOn = [...depsParsed.data].sort(compareStrings);
    const existingCard = await store.getCard(card.id);

    if (existingCard === null) {
      await store.createCard(
        {
          id: card.id,
          title: card.title,
          description: card.description,
          column: card.column,
          priority: card.priority,
          rank: card.rank,
          department: card.department,
          repo: card.repo,
          branch: card.branch,
          worktree_path: card.worktree_path,
          pr_url: card.pr_url,
          target_release: card.target_release,
          semver_bump: card.semver_bump,
          max_reclaims: card.max_reclaims,
          tags: card.tags,
          metadata_json: card.metadata_json,
          ...(card.requires_approval && card.column !== 'done' ? { requires_approval: true } : {}),
        },
        actor,
      );
      if (store instanceof SqliteStore) {
        preserveSqliteCardSummaryAndTiming(store, card, true, actor);
      }
      importedCards += 1;
    } else if (expectedSha256 === null) {
      await store.updateCard(
        {
          id: card.id,
          expected_version: existingCard.version,
          title: card.title,
          description: card.description,
          column: card.column,
          priority: card.priority,
          rank: card.rank,
          department: card.department,
          repo: card.repo,
          branch: card.branch,
          worktree_path: card.worktree_path,
          pr_url: card.pr_url,
          target_release: card.target_release,
          semver_bump: card.semver_bump,
          max_reclaims: card.max_reclaims,
          tags: card.tags,
          metadata_json: card.metadata_json,
          ...(card.requires_approval ? { requires_approval: true } : {}),
        },
        actor,
      );
      if (store instanceof SqliteStore) {
        preserveSqliteCardSummaryAndTiming(store, card, false, actor);
      }
      importedCards += 1;
    }

    for (const depId of dependsOn) {
      pendingDependencies.push({ card_id: card.id, depends_on_id: depId });
    }

    await store.setExportHash({
      rel_path: relPath,
      sha256: actualSha256,
      entity_type: 'card',
      entity_id: card.id,
      updated_at: card.updated_at,
    });
  }

  // 3. Pass 2: Wire card dependencies deterministically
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

  // 4. Walk decisions/*.md (sorted deterministically)
  const decisionsDir = path.join(inputDir, 'decisions');
  const decisionFiles = await listSortedMarkdownFiles(decisionsDir);

  for (const fileName of decisionFiles) {
    const relPath = `decisions/${fileName}`;
    const absPath = path.join(decisionsDir, fileName);
    const rawBytes = await fs.readFile(absPath);
    const actualSha256 = sha256Hex(rawBytes);
    const expectedSha256 = await resolveExpectedHash(store, manifestHashes, relPath);
    const parsedDoc = parseMarkdownFrontmatter(rawBytes.toString('utf8'));
    const fallbackId = stemFromMarkdownFilename(fileName);
    const entityId = extractEntityId(parsedDoc, fallbackId);

    if (expectedSha256 !== null && actualSha256 !== expectedSha256) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'decision',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'modified_on_disk',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    if (parsedDoc === null) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'decision',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'schema_error',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    const decisionParsed = DecisionSchema.safeParse({
      ...parsedDoc.frontmatter,
      rationale: parsedDoc.body,
    });

    if (!decisionParsed.success) {
      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'decision',
        entity_id: entityId,
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256,
        reason: 'schema_error',
      };
      drifts.push(drift);
      await recordDriftDecision(store, actor, drift);
      continue;
    }

    const decision: Decision = decisionParsed.data;
    const existingDecision = await store.getDecision(decision.id);

    if (existingDecision === null) {
      const proposeActor: ActorContext = {
        actor_type: decision.proposed_by_actor_type,
        actor_id: decision.proposed_by_actor_id,
      };
      const proposed = await store.proposeDecision(
        {
          id: decision.id,
          title: decision.title,
          rationale: decision.rationale,
          scope: decision.scope,
          scope_target: decision.scope_target,
          rule_kind: decision.rule_kind,
          rule_key: decision.rule_key,
          rule_value: decision.rule_value,
          review_after: decision.review_after,
          source_hash: decision.source_hash,
        },
        proposeActor,
      );

      if (
        decision.status !== proposed.decision.status ||
        decision.approved_by !== proposed.decision.approved_by ||
        decision.approved_at !== proposed.decision.approved_at ||
        decision.conflicts_with_id !== proposed.decision.conflicts_with_id
      ) {
        await store.updateDecision(
          {
            id: decision.id,
            expected_version: proposed.decision.version,
            status: decision.status,
            conflicts_with_id: decision.conflicts_with_id,
            review_after: decision.review_after,
            source_hash: decision.source_hash,
            approved_by: decision.approved_by,
            approved_at: decision.approved_at,
          },
          actor,
        );
      }
      importedDecisions += 1;
    } else if (expectedSha256 === null) {
      await store.updateDecision(
        {
          id: decision.id,
          expected_version: existingDecision.version,
          title: decision.title,
          rationale: decision.rationale,
          status: decision.status,
          conflicts_with_id: decision.conflicts_with_id,
          review_after: decision.review_after,
          source_hash: decision.source_hash,
          approved_by: decision.approved_by,
          approved_at: decision.approved_at,
        },
        actor,
      );
      importedDecisions += 1;
    }

    await store.setExportHash({
      rel_path: relPath,
      sha256: actualSha256,
      entity_type: 'decision',
      entity_id: decision.id,
      updated_at: decision.updated_at,
    });
  }

  return {
    imported_cards: importedCards,
    imported_decisions: importedDecisions,
    imported_releases: importedReleases,
    imported_departments: importedDepartments,
    drifts,
  };
}
