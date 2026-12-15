const REACT_VENDOR_PATTERNS = [
  '/node_modules/react/',
  '/node_modules/react-dom/',
  '/node_modules/scheduler/',
] as const;

/**
 * Classifies a Rollup module ID into a deterministic long-lived chunk name.
 * Normalizes Windows path separators so chunk assignment is identical across OSes.
 */
export function classifyManualChunk(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/');
  const cleanPath = normalized.split('?', 1)[0] ?? normalized;

  if (cleanPath.includes('/node_modules/')) {
    if (REACT_VENDOR_PATTERNS.some((pattern) => cleanPath.includes(pattern))) {
      return 'vendor-react';
    }
    if (cleanPath.includes('/node_modules/lucide-react/')) {
      return 'vendor-icons';
    }
    return 'vendor';
  }

  if (
    cleanPath.includes('/packages/web/src/studio/') ||
    cleanPath.endsWith('/packages/web/src/components/PixelStudio.tsx')
  ) {
    return 'studio';
  }

  return undefined;
}
