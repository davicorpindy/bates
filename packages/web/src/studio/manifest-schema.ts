/**
 * Fail-closed schema validator for custom Bureauhaus Studio decoration &
 * avatar packs. Requires an explicit permissive SPDX license (`CC0-1.0`,
 * `MIT`, `Apache-2.0`, etc.) so non-redistributable assets cannot slip in.
 */

import { DEPARTMENT_PALETTES, STUDIO_PALETTE } from './palette.js';
import { PROP_CATALOG, PROP_TYPES } from './props-catalog.js';

export const ALLOWED_PACK_SPDX_LICENSES = [
  'CC0-1.0',
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Unlicense',
  '0BSD',
  'MPL-2.0',
] as const;

export type AllowedPackSpdxLicense = (typeof ALLOWED_PACK_SPDX_LICENSES)[number];

export const ALLOWED_PACK_TILE_SIZES = [8, 16, 24, 32, 48, 64] as const;

export type ManifestErrorCode =
  | 'INVALID_ROOT'
  | 'INVALID_ID'
  | 'INVALID_NAME'
  | 'INVALID_VERSION'
  | 'MISSING_LICENSE'
  | 'DISALLOWED_LICENSE'
  | 'INVALID_TILE_SIZE'
  | 'INVALID_PROPS'
  | 'INVALID_PALETTES'
  | 'INVALID_FIELD';

export interface ManifestValidationIssue {
  readonly path: string;
  readonly code: ManifestErrorCode;
  readonly message: string;
}

export interface ManifestPropDefinition {
  readonly id: string;
  readonly label: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly footprintWidthTiles: number;
  readonly footprintHeightTiles: number;
  readonly walkable: boolean;
  readonly animated?: boolean | undefined;
  readonly frames?: number | undefined;
  readonly spriteRows?: readonly string[] | undefined;
}

export type DecorationPackPalettes = Readonly<Record<string, readonly string[]>>;

export interface DecorationPackManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly license: AllowedPackSpdxLicense;
  readonly tileSize: number;
  readonly props: readonly ManifestPropDefinition[];
  readonly palettes: DecorationPackPalettes;
  readonly author?: string | undefined;
  readonly description?: string | undefined;
}

export type ManifestValidationResult =
  | {
      readonly ok: true;
      readonly manifest: DecorationPackManifest;
      readonly errors: readonly [];
    }
  | {
      readonly ok: false;
      readonly manifest: null;
      readonly errors: readonly ManifestValidationIssue[];
    };

export class DecorationPackValidationError extends Error {
  readonly issues: readonly ManifestValidationIssue[];

  constructor(issues: readonly ManifestValidationIssue[]) {
    const summary = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    super(`Invalid decoration pack manifest: ${summary}`);
    this.name = 'DecorationPackValidationError';
    this.issues = issues;
  }
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

const CANONICAL_LICENSE_LOOKUP: ReadonlyMap<string, AllowedPackSpdxLicense> = new Map(
  ALLOWED_PACK_SPDX_LICENSES.map((lic) => [lic.toLowerCase(), lic]),
);

function isPlainObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readProp(obj: object, key: string): unknown {
  return Reflect.get(obj, key);
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function resolveAllowedSpdxLicense(
  raw: unknown,
): AllowedPackSpdxLicense | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return CANONICAL_LICENSE_LOOKUP.get(trimmed.toLowerCase()) ?? null;
}

export function validateDecorationPackManifest(
  input: unknown,
): ManifestValidationResult {
  const errors: ManifestValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return {
      ok: false,
      manifest: null,
      errors: [
        {
          path: '$',
          code: 'INVALID_ROOT',
          message: 'Manifest must be a non-null JSON object.',
        },
      ],
    };
  }

  const rawId = readProp(input, 'id');
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!SLUG_RE.test(id)) {
    errors.push({
      path: 'id',
      code: 'INVALID_ID',
      message:
        'Pack id must match ^[a-z0-9][a-z0-9._-]{1,63}$ (lowercase slug).',
    });
  }

  const rawName = readProp(input, 'name');
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length === 0 || name.length > 80) {
    errors.push({
      path: 'name',
      code: 'INVALID_NAME',
      message: 'Pack name must be a non-empty string up to 80 characters.',
    });
  }

  const rawVersion = readProp(input, 'version');
  const version = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  if (!SEMVER_RE.test(version)) {
    errors.push({
      path: 'version',
      code: 'INVALID_VERSION',
      message: 'Pack version must be a valid SemVer string (e.g. "1.0.0").',
    });
  }

  const rawLicense = readProp(input, 'license');
  let canonicalLicense: AllowedPackSpdxLicense | null = null;
  if (typeof rawLicense !== 'string' || rawLicense.trim().length === 0) {
    errors.push({
      path: 'license',
      code: 'MISSING_LICENSE',
      message:
        'Pack license is required and must be an explicit open SPDX identifier (e.g. CC0-1.0, MIT, Apache-2.0).',
    });
  } else {
    canonicalLicense = resolveAllowedSpdxLicense(rawLicense);
    if (!canonicalLicense) {
      errors.push({
        path: 'license',
        code: 'DISALLOWED_LICENSE',
        message: `License "${rawLicense.trim()}" is not permitted. Allowed SPDX licenses: ${ALLOWED_PACK_SPDX_LICENSES.join(', ')}.`,
      });
    }
  }

  const rawTileSize = readProp(input, 'tileSize');
  const allowedTileSet: ReadonlySet<number> = new Set(ALLOWED_PACK_TILE_SIZES);
  if (typeof rawTileSize !== 'number' || !allowedTileSet.has(rawTileSize)) {
    errors.push({
      path: 'tileSize',
      code: 'INVALID_TILE_SIZE',
      message: `tileSize must be one of: ${ALLOWED_PACK_TILE_SIZES.join(', ')}.`,
    });
  }

  const rawProps = readProp(input, 'props');
  const validatedProps: ManifestPropDefinition[] = [];
  if (!Array.isArray(rawProps)) {
    errors.push({
      path: 'props',
      code: 'INVALID_PROPS',
      message: 'props must be an array of prop definitions.',
    });
  } else {
    const seenPropIds = new Set<string>();
    for (let index = 0; index < rawProps.length; index += 1) {
      const item: unknown = rawProps[index];
      const basePath = `props[${String(index)}]`;
      if (!isPlainObject(item)) {
        errors.push({
          path: basePath,
          code: 'INVALID_PROPS',
          message: 'Each prop entry must be an object.',
        });
        continue;
      }

      const pIdRaw = readProp(item, 'id');
      const pId = typeof pIdRaw === 'string' ? pIdRaw.trim() : '';
      if (!SLUG_RE.test(pId)) {
        errors.push({
          path: `${basePath}.id`,
          code: 'INVALID_PROPS',
          message: 'Prop id must be a valid lowercase slug.',
        });
      } else if (seenPropIds.has(pId)) {
        errors.push({
          path: `${basePath}.id`,
          code: 'INVALID_PROPS',
          message: `Duplicate prop id "${pId}".`,
        });
      } else {
        seenPropIds.add(pId);
      }

      const pLabelRaw = readProp(item, 'label');
      const pLabel = typeof pLabelRaw === 'string' ? pLabelRaw.trim() : '';
      if (pLabel.length === 0 || pLabel.length > 80) {
        errors.push({
          path: `${basePath}.label`,
          code: 'INVALID_PROPS',
          message: 'Prop label must be a non-empty string up to 80 chars.',
        });
      }

      const pixelWidth = readProp(item, 'pixelWidth');
      if (!isIntInRange(pixelWidth, 4, 256)) {
        errors.push({
          path: `${basePath}.pixelWidth`,
          code: 'INVALID_PROPS',
          message: 'pixelWidth must be an integer between 4 and 256.',
        });
      }

      const pixelHeight = readProp(item, 'pixelHeight');
      if (!isIntInRange(pixelHeight, 4, 256)) {
        errors.push({
          path: `${basePath}.pixelHeight`,
          code: 'INVALID_PROPS',
          message: 'pixelHeight must be an integer between 4 and 256.',
        });
      }

      const footprintWidthTiles = readProp(item, 'footprintWidthTiles');
      if (!isIntInRange(footprintWidthTiles, 1, 8)) {
        errors.push({
          path: `${basePath}.footprintWidthTiles`,
          code: 'INVALID_PROPS',
          message: 'footprintWidthTiles must be an integer between 1 and 8.',
        });
      }

      const footprintHeightTiles = readProp(item, 'footprintHeightTiles');
      if (!isIntInRange(footprintHeightTiles, 1, 8)) {
        errors.push({
          path: `${basePath}.footprintHeightTiles`,
          code: 'INVALID_PROPS',
          message: 'footprintHeightTiles must be an integer between 1 and 8.',
        });
      }

      const walkable = readProp(item, 'walkable');
      if (typeof walkable !== 'boolean') {
        errors.push({
          path: `${basePath}.walkable`,
          code: 'INVALID_PROPS',
          message: 'walkable must be a boolean.',
        });
      }

      const animated = readProp(item, 'animated');
      if (animated !== undefined && typeof animated !== 'boolean') {
        errors.push({
          path: `${basePath}.animated`,
          code: 'INVALID_PROPS',
          message: 'animated must be a boolean when provided.',
        });
      }

      const frames = readProp(item, 'frames');
      if (frames !== undefined && !isIntInRange(frames, 1, 64)) {
        errors.push({
          path: `${basePath}.frames`,
          code: 'INVALID_PROPS',
          message: 'frames must be an integer between 1 and 64 when provided.',
        });
      }

      const spriteRowsRaw = readProp(item, 'spriteRows');
      let spriteRows: string[] | undefined;
      if (spriteRowsRaw !== undefined) {
        if (
          !Array.isArray(spriteRowsRaw) ||
          !spriteRowsRaw.every((r): r is string => typeof r === 'string')
        ) {
          errors.push({
            path: `${basePath}.spriteRows`,
            code: 'INVALID_PROPS',
            message: 'spriteRows must be an array of strings when provided.',
          });
        } else {
          spriteRows = spriteRowsRaw;
        }
      }

      if (
        typeof pixelWidth === 'number' &&
        typeof pixelHeight === 'number' &&
        typeof footprintWidthTiles === 'number' &&
        typeof footprintHeightTiles === 'number' &&
        typeof walkable === 'boolean'
      ) {
        validatedProps.push({
          id: pId,
          label: pLabel,
          pixelWidth,
          pixelHeight,
          footprintWidthTiles,
          footprintHeightTiles,
          walkable,
          animated: typeof animated === 'boolean' ? animated : undefined,
          frames: typeof frames === 'number' ? frames : undefined,
          spriteRows,
        });
      }
    }
  }

  const rawPalettes = readProp(input, 'palettes');
  const validatedPalettes: Record<string, readonly string[]> = {};
  if (!isPlainObject(rawPalettes)) {
    errors.push({
      path: 'palettes',
      code: 'INVALID_PALETTES',
      message: 'palettes must be a non-empty record of color arrays.',
    });
  } else {
    const entries = Object.entries(rawPalettes);
    if (entries.length === 0) {
      errors.push({
        path: 'palettes',
        code: 'INVALID_PALETTES',
        message: 'palettes must define at least one named palette.',
      });
    }
    for (const [paletteKey, paletteValues] of entries) {
      if (!SLUG_RE.test(paletteKey)) {
        errors.push({
          path: `palettes.${paletteKey}`,
          code: 'INVALID_PALETTES',
          message: `Palette key "${paletteKey}" must be a valid lowercase slug.`,
        });
        continue;
      }
      if (!Array.isArray(paletteValues) || paletteValues.length === 0) {
        errors.push({
          path: `palettes.${paletteKey}`,
          code: 'INVALID_PALETTES',
          message: `Palette "${paletteKey}" must be a non-empty array of hex colors.`,
        });
        continue;
      }
      const colors: string[] = [];
      let allValid = true;
      for (let cIdx = 0; cIdx < paletteValues.length; cIdx += 1) {
        const colorVal: unknown = paletteValues[cIdx];
        if (typeof colorVal !== 'string' || !HEX_COLOR_RE.test(colorVal.trim())) {
          errors.push({
            path: `palettes.${paletteKey}[${String(cIdx)}]`,
            code: 'INVALID_PALETTES',
            message: 'Every palette color must be a valid #RRGGBB or #RRGGBBAA hex string.',
          });
          allValid = false;
        } else {
          colors.push(colorVal.trim().toLowerCase());
        }
      }
      if (allValid) {
        validatedPalettes[paletteKey] = colors;
      }
    }
  }

  const rawAuthor = readProp(input, 'author');
  let author: string | undefined;
  if (rawAuthor !== undefined) {
    if (typeof rawAuthor !== 'string' || rawAuthor.trim().length === 0) {
      errors.push({
        path: 'author',
        code: 'INVALID_FIELD',
        message: 'author must be a non-empty string when provided.',
      });
    } else {
      author = rawAuthor.trim();
    }
  }

  const rawDescription = readProp(input, 'description');
  let description: string | undefined;
  if (rawDescription !== undefined) {
    if (typeof rawDescription !== 'string') {
      errors.push({
        path: 'description',
        code: 'INVALID_FIELD',
        message: 'description must be a string when provided.',
      });
    } else {
      description = rawDescription.trim();
    }
  }

  if (errors.length > 0 || !canonicalLicense || typeof rawTileSize !== 'number') {
    return {
      ok: false,
      manifest: null,
      errors,
    };
  }

  return {
    ok: true,
    manifest: {
      id,
      name,
      version,
      license: canonicalLicense,
      tileSize: rawTileSize,
      props: validatedProps,
      palettes: validatedPalettes,
      author,
      description,
    },
    errors: [],
  };
}

export function assertValidDecorationPackManifest(
  input: unknown,
): DecorationPackManifest {
  const result = validateDecorationPackManifest(input);
  if (!result.ok) {
    throw new DecorationPackValidationError(result.errors);
  }
  return result.manifest;
}

export function createBuiltInStudioManifest(): DecorationPackManifest {
  const props: ManifestPropDefinition[] = PROP_TYPES.map((propType) => {
    const def = PROP_CATALOG[propType];
    return {
      id: def.type.replaceAll('_', '-'),
      label: def.label,
      pixelWidth: def.pixelWidth,
      pixelHeight: def.pixelHeight,
      footprintWidthTiles: def.footprintWidthTiles,
      footprintHeightTiles: def.footprintHeightTiles,
      walkable: def.walkable,
      animated: def.animated,
      frames: def.animated ? 4 : 1,
    };
  });

  return {
    id: 'bureauhaus-hi-bit-core',
    name: 'Bureauhaus Modern Hi-Bit Pixel Studio',
    version: '0.4.0',
    license: 'Apache-2.0',
    tileSize: 16,
    author: 'Bureauhaus Contributors',
    description:
      'Original procedural hi-bit architectural studio rooms, lighting, office props, and modular animated avatars.',
    props,
    palettes: {
      core: [
        DEPARTMENT_PALETTES.core.deep,
        DEPARTMENT_PALETTES.core.shadow,
        DEPARTMENT_PALETTES.core.base,
        DEPARTMENT_PALETTES.core.light,
        DEPARTMENT_PALETTES.core.highlight,
      ],
      qa: [
        DEPARTMENT_PALETTES.qa.deep,
        DEPARTMENT_PALETTES.qa.shadow,
        DEPARTMENT_PALETTES.qa.base,
        DEPARTMENT_PALETTES.qa.light,
        DEPARTMENT_PALETTES.qa.highlight,
      ],
      art: [
        DEPARTMENT_PALETTES.art.deep,
        DEPARTMENT_PALETTES.art.shadow,
        DEPARTMENT_PALETTES.art.base,
        DEPARTMENT_PALETTES.art.light,
        DEPARTMENT_PALETTES.art.highlight,
      ],
      sound: [
        DEPARTMENT_PALETTES.sound.deep,
        DEPARTMENT_PALETTES.sound.shadow,
        DEPARTMENT_PALETTES.sound.base,
        DEPARTMENT_PALETTES.sound.light,
        DEPARTMENT_PALETTES.sound.highlight,
      ],
      walnut: [
        STUDIO_PALETTE.walnut.deep,
        STUDIO_PALETTE.walnut.shadow,
        STUDIO_PALETTE.walnut.mid,
        STUDIO_PALETTE.walnut.warm,
        STUDIO_PALETTE.walnut.highlight,
      ],
    },
  };
}
