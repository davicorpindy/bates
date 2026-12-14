import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  errors,
  type ActorContext,
  type Artifact,
  type EventRecord,
  type Store,
} from '@bureauhaus/core';

export const DEFAULT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface ArtifactStorageOptions {
  maxBytes?: number | undefined;
}

export interface SaveArtifactInput {
  card_id: string;
  agent_id: string;
  kind: string;
  mime_type: string;
  label?: string | null | undefined;
  data: Buffer | Uint8Array;
  idempotency_key?: string | undefined;
}

export interface SaveArtifactResult {
  artifact: Artifact;
  event: EventRecord;
}

export interface ReadArtifactResult {
  artifact: Artifact;
  data: Buffer;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw errors.validation(`Artifact field "${field}" must be a non-empty string`, {
      field,
    });
  }
  return value;
}

function isWithinRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== '' && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Content-addressed local SHA-256 artifact store rooted in `artifactsDir`.
 */
export class ArtifactStorage {
  readonly artifactsDir: string;
  readonly maxBytes: number;

  constructor(artifactsDir: string, options?: ArtifactStorageOptions) {
    if (!artifactsDir || artifactsDir.trim().length === 0) {
      throw errors.validation('artifactsDir must be a non-empty directory path');
    }
    this.artifactsDir = path.resolve(artifactsDir);
    this.maxBytes = options?.maxBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  }

  async saveArtifact(
    store: Store,
    input: SaveArtifactInput,
    actor: ActorContext,
  ): Promise<SaveArtifactResult> {
    const cardId = assertNonEmptyString(input.card_id, 'card_id');
    const agentId = assertNonEmptyString(input.agent_id, 'agent_id');
    const kind = assertNonEmptyString(input.kind, 'kind');
    const mimeType = assertNonEmptyString(input.mime_type, 'mime_type');

    if (!(input.data instanceof Uint8Array)) {
      throw errors.validation('Artifact data must be a Buffer or Uint8Array', {
        field: 'data',
      });
    }

    const bytes = Buffer.isBuffer(input.data)
      ? input.data
      : Buffer.from(input.data.buffer, input.data.byteOffset, input.data.byteLength);

    if (bytes.byteLength > this.maxBytes) {
      throw errors.validation(
        `Artifact size ${String(bytes.byteLength)} exceeds maximum ${String(this.maxBytes)} bytes`,
        {
          byte_size: bytes.byteLength,
          max_bytes: this.maxBytes,
        },
      );
    }

    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const targetPath = path.join(this.artifactsDir, sha256);

    await fs.mkdir(this.artifactsDir, { recursive: true });

    const tmpPath = path.join(
      this.artifactsDir,
      `.tmp-${sha256}-${crypto.randomUUID()}`,
    );

    try {
      await fs.writeFile(tmpPath, bytes);
      await fs.rename(tmpPath, targetPath);
    } catch (error) {
      await fs.unlink(tmpPath).catch(() => undefined);
      throw error;
    }

    return store.createArtifact(
      {
        card_id: cardId,
        agent_id: agentId,
        kind,
        mime_type: mimeType,
        sha256,
        byte_size: bytes.byteLength,
        storage_path: sha256,
        label: input.label ?? null,
        idempotency_key: input.idempotency_key,
      },
      actor,
    );
  }

  async readArtifact(store: Store, artifactId: string): Promise<ReadArtifactResult> {
    const id = assertNonEmptyString(artifactId, 'artifactId');
    const artifact = await store.getArtifact(id);
    if (!artifact) {
      throw errors.notFound(`Artifact "${id}" not found`, { artifact_id: id });
    }

    if (
      artifact.storage_path.length === 0 ||
      artifact.storage_path.includes('\0')
    ) {
      throw errors.forbiddenOrigin('Invalid artifact storage_path', {
        artifact_id: id,
      });
    }

    const candidatePath = path.resolve(this.artifactsDir, artifact.storage_path);
    if (!isWithinRoot(this.artifactsDir, candidatePath)) {
      throw errors.forbiddenOrigin(
        'Artifact storage_path escapes artifactsDir',
        {
          artifact_id: id,
          storage_path: artifact.storage_path,
        },
      );
    }

    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = await fs.realpath(this.artifactsDir);
      realTarget = await fs.realpath(candidatePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw errors.notFound(`Artifact blob for "${id}" not found on disk`, {
          artifact_id: id,
        });
      }
      throw error;
    }

    if (!isWithinRoot(realRoot, realTarget)) {
      throw errors.forbiddenOrigin(
        'Artifact storage_path resolves outside artifactsDir',
        {
          artifact_id: id,
          storage_path: artifact.storage_path,
        },
      );
    }

    let data: Buffer;
    try {
      data = await fs.readFile(realTarget);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw errors.notFound(`Artifact blob for "${id}" not found on disk`, {
          artifact_id: id,
        });
      }
      throw error;
    }

    return { artifact, data };
  }
}
