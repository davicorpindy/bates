import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BatesError,
  errors,
  type ActorContext,
  type Artifact,
  type EventRecord,
  type Store,
} from '@bates/core';

export const DEFAULT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024; // 10 MiB

export type RasterImageMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp';

export type RasterImageExt = 'png' | 'jpg' | 'gif' | 'webp';

export const ALLOWED_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

export const IMAGE_EXT_TO_MIME: Readonly<Record<string, RasterImageMime>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * Inspects leading binary magic bytes for PNG, JPEG, GIF87a/89a, and RIFF/WEBP.
 * Returns null for unrecognized or non-raster formats (including SVG).
 */
export function detectRasterImageType(
  data: Uint8Array | Buffer,
): { ext: RasterImageExt; mime: RasterImageMime } | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (data.length >= 6) {
    const header6 = Buffer.from(data.subarray(0, 6)).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { ext: 'gif', mime: 'image/gif' };
    }
  }
  if (
    data.length >= 12 &&
    Buffer.from(data.subarray(0, 4)).toString('ascii') === 'RIFF' &&
    Buffer.from(data.subarray(8, 12)).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/**
 * Returns true when leading bytes resemble an SVG or XML-wrapped SVG document.
 */
export function looksLikeSvg(data: Uint8Array | Buffer): boolean {
  const head = Buffer.from(data.subarray(0, 512))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<svg')) {
    return true;
  }
  if (head.startsWith('<?xml') && head.includes('<svg')) {
    return true;
  }
  return false;
}

function unsupportedMediaType(
  message: string,
  details?: Record<string, unknown>,
): BatesError {
  return new BatesError('VALIDATION_ERROR', message, {
    statusCode: 415,
    details,
  });
}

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

    const normalizedMime = (mimeType.trim().toLowerCase().split(';')[0] ?? '').trim();
    const trimmedLabel = input.label?.trim() ?? '';
    const labelExt = trimmedLabel.length > 0 ? path.extname(trimmedLabel).toLowerCase() : '';
    const kindLower = kind.trim().toLowerCase();

    if (
      normalizedMime === 'image/svg+xml' ||
      labelExt === '.svg' ||
      labelExt === '.svgz' ||
      looksLikeSvg(bytes)
    ) {
      throw unsupportedMediaType(
        'SVG artifacts are rejected for security; upload PNG, JPEG, GIF, or WebP images',
        {
          mime_type: normalizedMime,
          label: input.label ?? null,
        },
      );
    }

    const isImageUpload =
      normalizedMime.startsWith('image/') ||
      kindLower === 'image' ||
      kindLower === 'screenshot' ||
      labelExt in IMAGE_EXT_TO_MIME;

    let effectiveMime = mimeType;
    if (isImageUpload) {
      if (bytes.byteLength === 0) {
        throw errors.validation('Image artifact payload must not be empty', {
          byte_size: 0,
        });
      }
      if (bytes.byteLength > DEFAULT_MAX_ARTIFACT_BYTES) {
        throw errors.validation(
          `Image size ${String(bytes.byteLength)} exceeds maximum ${String(DEFAULT_MAX_ARTIFACT_BYTES)} bytes`,
          {
            byte_size: bytes.byteLength,
            max_bytes: DEFAULT_MAX_ARTIFACT_BYTES,
          },
        );
      }

      const detected = detectRasterImageType(bytes);
      if (detected === null) {
        throw unsupportedMediaType(
          'Unsupported or invalid image magic bytes; only PNG, JPEG, GIF, and WebP are allowed',
          {
            mime_type: normalizedMime,
            label: input.label ?? null,
          },
        );
      }

      if (normalizedMime.startsWith('image/') && normalizedMime !== detected.mime) {
        throw unsupportedMediaType(
          `Declared image MIME type "${normalizedMime}" does not match binary magic bytes (${detected.mime})`,
          {
            declared_mime: normalizedMime,
            detected_mime: detected.mime,
          },
        );
      }

      if (labelExt.length > 0) {
        const expectedExtMime = IMAGE_EXT_TO_MIME[labelExt];
        if (!expectedExtMime || expectedExtMime !== detected.mime) {
          throw unsupportedMediaType(
            `Image filename extension "${labelExt}" does not match detected image type (${detected.mime})`,
            {
              extension: labelExt,
              detected_mime: detected.mime,
            },
          );
        }
      }

      effectiveMime = detected.mime;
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
        mime_type: effectiveMime,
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
