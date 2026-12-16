import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const COMPRESSION_SKILLS = ['caveman', 'ponytail'] as const;
export type CompressionSkillName = (typeof COMPRESSION_SKILLS)[number];

const ManifestFileSchema = z.object({
  source_path: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const CompressionSkillManifestSchema = z.object({
  name: z.enum(COMPRESSION_SKILLS),
  upstream_repo: z.string().url(),
  commit_sha: z.string().regex(/^[a-f0-9]{40}$/),
  license: z.string().min(1),
  files: z.record(z.string().min(1), ManifestFileSchema),
});

export type CompressionSkillManifest = z.infer<typeof CompressionSkillManifestSchema>;

const COMPRESSION_VENDOR_BASE = new URL('../../../vendor/compression/', import.meta.url);

function skillDirUrl(name: CompressionSkillName): URL {
  return new URL(`${name}/`, COMPRESSION_VENDOR_BASE);
}

/**
 * Type guard checking whether `name` is one of the vendored compression skills.
 */
export function isCompressionSkill(name: string): name is CompressionSkillName {
  return (COMPRESSION_SKILLS as readonly string[]).includes(name);
}

/**
 * Loads and schema-validates the pinned `MANIFEST.json` for a compression skill.
 */
export function getCompressionSkillManifest(name: CompressionSkillName): CompressionSkillManifest {
  const manifestUrl = new URL('MANIFEST.json', skillDirUrl(name));
  const raw = JSON.parse(readFileSync(manifestUrl, 'utf8')) as unknown;
  const parsed = CompressionSkillManifestSchema.parse(raw);
  if (parsed.name !== name) {
    throw new Error(`Compression skill manifest name mismatch: expected ${name}, got ${parsed.name}`);
  }
  if (!('SKILL.md' in parsed.files)) {
    throw new Error(`Compression skill manifest for ${name} is missing SKILL.md`);
  }
  return parsed;
}

function readPinnedCompressionFile(
  name: CompressionSkillName,
  relativePath: string,
  expected: { bytes: number; sha256: string },
): string {
  if (relativePath.includes('..') || relativePath.startsWith('/')) {
    throw new Error(`Invalid vendored compression skill path: ${relativePath}`);
  }
  const content = readFileSync(new URL(relativePath, skillDirUrl(name)));
  if (content.byteLength !== expected.bytes) {
    throw new Error(
      `Compression skill integrity check failed for ${name}/${relativePath}: expected ${expected.bytes} bytes, got ${content.byteLength}`,
    );
  }
  const actualSha = createHash('sha256').update(content).digest('hex');
  if (actualSha !== expected.sha256) {
    throw new Error(`Compression skill sha256 mismatch for ${name}/${relativePath}`);
  }
  return content.toString('utf8');
}

/**
 * Loads all manifest-pinned files (SKILL.md, LICENSE, NOTICE, README.md) for a compression skill
 * offline after verifying byte length and SHA-256 digests against `MANIFEST.json`.
 */
export function loadCompressionSkillFiles(name: CompressionSkillName): Record<string, string> {
  const manifest = getCompressionSkillManifest(name);
  const files: Record<string, string> = {};
  for (const [relativePath, meta] of Object.entries(manifest.files)) {
    files[relativePath] = readPinnedCompressionFile(name, relativePath, meta);
  }
  return files;
}

/**
 * Loads and verifies only the primary `SKILL.md` markdown for a vendored compression skill.
 */
export function loadCompressionSkillMarkdown(name: CompressionSkillName): string {
  const manifest = getCompressionSkillManifest(name);
  const skillMeta = manifest.files['SKILL.md'];
  if (!skillMeta) {
    throw new Error(`Compression skill manifest for ${name} is missing SKILL.md`);
  }
  return readPinnedCompressionFile(name, 'SKILL.md', skillMeta);
}
