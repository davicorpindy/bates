import { describe, expect, it } from 'vitest';
import {
  loadPathMappingsFromEnv,
  parsePathMappings,
  translateHostToContainerPath,
} from './path-mapping.js';

describe('@bates/core path-mapping', () => {
  it('parses POSIX and Windows path mappings separated by commas or semicolons', () => {
    const mappings = parsePathMappings(
      ' /Users/alice/Projects/=/workspaces/ ; C:\\Projects\\=/workspaces/win/ ',
    );

    expect(mappings).toEqual([
      { hostPrefix: '/Users/alice/Projects', containerPrefix: '/workspaces' },
      { hostPrefix: 'C:/Projects', containerPrefix: '/workspaces/win' },
    ]);
  });

  it('ignores empty or malformed entries and handles empty input', () => {
    expect(parsePathMappings(undefined)).toEqual([]);
    expect(parsePathMappings('   ')).toEqual([]);
    expect(parsePathMappings('no-equals, =/workspaces, /host=, ;')).toEqual([]);
  });

  it('loads mappings from env.BATES_PATH_MAPPINGS and falls back to BUREAUHAUS_PATH_MAPPINGS', () => {
    const loaded = loadPathMappingsFromEnv({
      BATES_PATH_MAPPINGS: '/host/repos=/workspaces',
      BUREAUHAUS_PATH_MAPPINGS: '/legacy/repos=/workspaces',
    });
    expect(loaded).toEqual([
      { hostPrefix: '/host/repos', containerPrefix: '/workspaces' },
    ]);
  });

  it('translates POSIX host paths and prefers the longest boundary match', () => {
    const mappings = parsePathMappings(
      '/Users/alice=/workspaces/home,/Users/alice/Projects=/workspaces/projects',
    );

    const exact = translateHostToContainerPath('/Users/alice/Projects', mappings);
    expect(exact).toEqual({
      translated: '/workspaces/projects',
      matched: {
        hostPrefix: '/Users/alice/Projects',
        containerPrefix: '/workspaces/projects',
      },
    });

    const nested = translateHostToContainerPath(
      '/Users/alice/Projects/bureauhaus/.worktrees/t_086/',
      mappings,
    );
    expect(nested).toEqual({
      translated: '/workspaces/projects/bureauhaus/.worktrees/t_086',
      matched: {
        hostPrefix: '/Users/alice/Projects',
        containerPrefix: '/workspaces/projects',
      },
    });
  });

  it('enforces path-boundary safety so /Users/al does not match /Users/alice/repo', () => {
    const mappings = parsePathMappings('/Users/al=/workspaces/al');

    expect(translateHostToContainerPath('/Users/alice/repo', mappings)).toBeNull();
    expect(translateHostToContainerPath('/Users/al/repo', mappings)).toEqual({
      translated: '/workspaces/al/repo',
      matched: { hostPrefix: '/Users/al', containerPrefix: '/workspaces/al' },
    });
  });

  it('translates Windows drive paths case-insensitively on drive letter while preserving remainder case', () => {
    const mappings = parsePathMappings('C:\\Projects=/workspaces');

    const upperDrive = translateHostToContainerPath(
      'C:\\Projects\\Clovis\\Core',
      mappings,
    );
    expect(upperDrive).toEqual({
      translated: '/workspaces/Clovis/Core',
      matched: { hostPrefix: 'C:/Projects', containerPrefix: '/workspaces' },
    });

    const lowerDrive = translateHostToContainerPath(
      'c:/Projects/Clovis/Core',
      mappings,
    );
    expect(lowerDrive).toEqual({
      translated: '/workspaces/Clovis/Core',
      matched: { hostPrefix: 'C:/Projects', containerPrefix: '/workspaces' },
    });

    expect(translateHostToContainerPath('D:\\Projects\\Clovis', mappings)).toBeNull();
  });

  it('supports root host prefixes such as / and C:\\', () => {
    const posixRoot = parsePathMappings('/=/hostfs');
    expect(translateHostToContainerPath('/var/repos/app', posixRoot)?.translated).toBe(
      '/hostfs/var/repos/app',
    );

    const winRoot = parsePathMappings('C:\\=/workspaces/c');
    expect(translateHostToContainerPath('c:\\repos\\app', winRoot)?.translated).toBe(
      '/workspaces/c/repos/app',
    );
  });
});
