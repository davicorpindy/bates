import { describe, expect, it } from 'vitest';
import { classifyManualChunk } from './vite-chunks.js';

describe('classifyManualChunk', () => {
  it('assigns react, react-dom, and scheduler modules to vendor-react (POSIX and Windows)', () => {
    expect(classifyManualChunk('/app/node_modules/react/index.js')).toBe(
      'vendor-react',
    );
    expect(
      classifyManualChunk(
        'C:\\repo\\node_modules\\react-dom\\cjs\\react-dom-client.production.js',
      ),
    ).toBe('vendor-react');
    expect(
      classifyManualChunk('/app/node_modules/scheduler/cjs/scheduler.production.js'),
    ).toBe('vendor-react');
    expect(
      classifyManualChunk('/app/node_modules/react/jsx-runtime.js?commonjs-es-import'),
    ).toBe('vendor-react');
  });

  it('assigns lucide-react modules to vendor-icons', () => {
    expect(
      classifyManualChunk(
        '/app/node_modules/lucide-react/dist/esm/icons/folder.js',
      ),
    ).toBe('vendor-icons');
    expect(
      classifyManualChunk(
        'C:\\repo\\node_modules\\lucide-react\\dist\\esm\\createLucideIcon.js',
      ),
    ).toBe('vendor-icons');
  });

  it('assigns other node_modules packages to vendor', () => {
    expect(classifyManualChunk('/app/node_modules/zod/lib/index.js')).toBe(
      'vendor',
    );
    expect(
      classifyManualChunk('C:\\repo\\node_modules\\yaml\\dist\\index.js'),
    ).toBe('vendor');
  });

  it('assigns PixelStudio and studio modules to studio', () => {
    expect(
      classifyManualChunk('/app/packages/web/src/studio/renderer.ts'),
    ).toBe('studio');
    expect(
      classifyManualChunk('C:\\repo\\packages\\web\\src\\studio\\iso-props.ts'),
    ).toBe('studio');
    expect(
      classifyManualChunk('/app/packages/web/src/components/PixelStudio.tsx'),
    ).toBe('studio');
    expect(
      classifyManualChunk(
        'C:\\repo\\packages\\web\\src\\components\\PixelStudio.tsx?import',
      ),
    ).toBe('studio');
  });

  it('returns undefined for core and non-studio application modules', () => {
    expect(classifyManualChunk('/app/packages/web/src/App.tsx')).toBeUndefined();
    expect(
      classifyManualChunk('/app/packages/web/src/components/UpdateBanner.tsx'),
    ).toBeUndefined();
    expect(
      classifyManualChunk('/app/packages/core/src/index.ts'),
    ).toBeUndefined();
    expect(classifyManualChunk('\0vite/preload-helper.js')).toBeUndefined();
  });
});
