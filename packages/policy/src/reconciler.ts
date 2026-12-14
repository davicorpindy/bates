import fs from 'node:fs/promises';
import path from 'node:path';
import type { ActorContext, Store } from '@bureauhaus/core';
import {
  POLICY_FILE_NAMES,
  compilePolicyFiles,
  sha256Hex,
  type PolicyFileName,
} from './compiler.js';

export type PolicyDriftReason = 'modified_on_disk' | 'missing_on_disk' | 'stale_on_disk';

export interface PolicyDriftItem {
  relPath: PolicyFileName;
  reason: PolicyDriftReason;
  expectedSha256: string;
  recordedSha256: string | null;
  actualSha256: string | null;
  decisionId: string | null;
}

export interface ReconcilePolicyOptions {
  mode: 'write' | 'check';
  maxBytes?: number | undefined;
}

export interface ReconcilePolicyResult {
  clean: boolean;
  drifts: PolicyDriftItem[];
  bytesUsed: number;
  budgetBytes: number;
  writtenFiles: PolicyFileName[];
}

interface FileInspection {
  relPath: PolicyFileName;
  expectedSha256: string;
  recordedSha256: string | null;
  actualSha256: string | null;
  handEdited: boolean;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function readDiskSha256(absPath: string): Promise<string | null> {
  try {
    const bytes = await fs.readFile(absPath);
    return sha256Hex(bytes);
  } catch (error) {
    if (isEnoent(error)) {
      return null;
    }
    throw error;
  }
}

async function ensureDriftDecision(
  store: Store,
  actor: ActorContext,
  relPath: PolicyFileName,
  actualSha256: string,
  recordedSha256: string | null,
  expectedSha256: string,
): Promise<string> {
  const ruleKey = `drift:${relPath}`;
  const existing = await store.listDecisions({
    scope: 'global',
    rule_key: ruleKey,
  });

  const openMatch = existing.find(
    (decision) =>
      decision.rule_kind === 'policy_drift' &&
      (decision.status === 'proposed' || decision.status === 'conflict') &&
      decision.rule_value === actualSha256,
  );
  if (openMatch !== undefined) {
    return openMatch.id;
  }

  const proposed = await store.proposeDecision(
    {
      title: `Policy drift detected: ${relPath}`,
      rationale: `On-disk ${relPath} was hand-edited outside Bureauhaus (actual sha256 ${actualSha256}, recorded sha256 ${recordedSha256 ?? 'none'}, compiled sha256 ${expectedSha256}). Preserved disk contents; reconcile via Decisions board.`,
      scope: 'global',
      scope_target: null,
      rule_kind: 'policy_drift',
      rule_key: ruleKey,
      rule_value: actualSha256,
      source_hash: actualSha256,
      idempotency_key: `policy-drift:${relPath}:${actualSha256}`,
    },
    actor,
  );

  return proposed.decision.id;
}

async function inspectPolicyFile(
  store: Store,
  repoDir: string,
  relPath: PolicyFileName,
  expectedSha256: string,
): Promise<FileInspection> {
  const absPath = path.join(repoDir, relPath);
  const [actualSha256, hashRecord] = await Promise.all([
    readDiskSha256(absPath),
    store.getExportHash(relPath),
  ]);
  const recordedSha256 = hashRecord?.sha256 ?? null;

  const handEdited =
    actualSha256 !== null &&
    actualSha256 !== expectedSha256 &&
    (recordedSha256 === null || actualSha256 !== recordedSha256);

  return {
    relPath,
    expectedSha256,
    recordedSha256,
    actualSha256,
    handEdited,
  };
}

function toCheckDriftItem(item: FileInspection): PolicyDriftItem | null {
  if (item.actualSha256 === null) {
    return {
      relPath: item.relPath,
      reason: 'missing_on_disk',
      expectedSha256: item.expectedSha256,
      recordedSha256: item.recordedSha256,
      actualSha256: null,
      decisionId: null,
    };
  }
  if (item.actualSha256 !== item.expectedSha256) {
    return {
      relPath: item.relPath,
      reason: 'stale_on_disk',
      expectedSha256: item.expectedSha256,
      recordedSha256: item.recordedSha256,
      actualSha256: item.actualSha256,
      decisionId: null,
    };
  }
  return null;
}

/**
 * Reconcile compiled `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` against `repoDir`
 * with level-triggered SHA-256 drift protection.
 *
 * Hand-edited files are never overwritten; instead a `policy_drift` Decision is
 * proposed (idempotently while open) and `{ clean: false, writtenFiles: [] }` is returned.
 */
export async function reconcilePolicyFiles(
  store: Store,
  repoDir: string,
  actor: ActorContext,
  options: ReconcilePolicyOptions,
): Promise<ReconcilePolicyResult> {
  const activeDecisions = await store.listDecisions({ status: 'active' });
  const compiled = compilePolicyFiles(
    activeDecisions,
    options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {},
  );

  const inspections = await Promise.all(
    POLICY_FILE_NAMES.map((relPath) =>
      inspectPolicyFile(store, repoDir, relPath, compiled.hashes[relPath]),
    ),
  );

  const handEditedFiles = inspections.filter((item) => item.handEdited);
  if (handEditedFiles.length > 0) {
    const drifts: PolicyDriftItem[] = [];
    for (const item of inspections) {
      if (item.handEdited && item.actualSha256 !== null) {
        const decisionId = await ensureDriftDecision(
          store,
          actor,
          item.relPath,
          item.actualSha256,
          item.recordedSha256,
          item.expectedSha256,
        );
        drifts.push({
          relPath: item.relPath,
          reason: 'modified_on_disk',
          expectedSha256: item.expectedSha256,
          recordedSha256: item.recordedSha256,
          actualSha256: item.actualSha256,
          decisionId,
        });
      } else if (options.mode === 'check') {
        const nonEditDrift = toCheckDriftItem(item);
        if (nonEditDrift !== null) {
          drifts.push(nonEditDrift);
        }
      }
    }

    return {
      clean: false,
      drifts,
      bytesUsed: compiled.bytesUsed,
      budgetBytes: compiled.budgetBytes,
      writtenFiles: [],
    };
  }

  if (options.mode === 'check') {
    const drifts = inspections
      .map(toCheckDriftItem)
      .filter((item): item is PolicyDriftItem => item !== null);

    return {
      clean: drifts.length === 0,
      drifts,
      bytesUsed: compiled.bytesUsed,
      budgetBytes: compiled.budgetBytes,
      writtenFiles: [],
    };
  }

  await fs.mkdir(repoDir, { recursive: true });
  const nowIso = new Date().toISOString();
  const writtenFiles: PolicyFileName[] = [];

  for (const item of inspections) {
    if (item.actualSha256 !== item.expectedSha256) {
      const absPath = path.join(repoDir, item.relPath);
      await fs.writeFile(absPath, Buffer.from(compiled.files[item.relPath], 'utf8'));
      writtenFiles.push(item.relPath);
    }
    if (item.recordedSha256 !== item.expectedSha256 || item.actualSha256 !== item.expectedSha256) {
      await store.setExportHash({
        rel_path: item.relPath,
        sha256: item.expectedSha256,
        entity_type: 'policy',
        entity_id: item.relPath,
        updated_at: nowIso,
      });
    }
  }

  return {
    clean: true,
    drifts: [],
    bytesUsed: compiled.bytesUsed,
    budgetBytes: compiled.budgetBytes,
    writtenFiles,
  };
}
