import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LINUX_SERVICE_UNIT,
  MACOS_SERVICE_LABEL,
  renderLaunchdPlist,
  renderSystemdUnit,
  resolveServicePaths,
  runServiceCommand,
  type ServiceExecResult,
  type ServiceExecRunner,
  type ServiceStatusReport,
} from './service-cli.js';

const tempDirs: string[] = [];

async function makeTempHome(prefix = 'bureauhaus-service-cli-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bureauhaus/cli service-cli templates & paths', () => {
  it('resolves macOS and Linux paths and rejects unsupported platforms', () => {
    const darwin = resolveServicePaths({ platform: 'darwin', homeDir: '/Users/alice' });
    expect(darwin.unitPath).toBe(
      `/Users/alice/Library/LaunchAgents/${MACOS_SERVICE_LABEL}.plist`,
    );
    expect(darwin.stateDir).toBe('/Users/alice/.bureauhaus');
    expect(darwin.logPath).toBe('/Users/alice/.bureauhaus/logs/bureauhaus.log');
    expect(darwin.errLogPath).toBe('/Users/alice/.bureauhaus/logs/bureauhaus.err.log');

    const linux = resolveServicePaths({ platform: 'linux', homeDir: '/home/alice' });
    expect(linux.unitPath).toBe(`/home/alice/.config/systemd/user/${LINUX_SERVICE_UNIT}`);
    expect(linux.stateDir).toBe('/home/alice/.bureauhaus');
    expect(linux.logPath).toBe('/home/alice/.bureauhaus/logs/bureauhaus.log');
    expect(linux.errLogPath).toBe('/home/alice/.bureauhaus/logs/bureauhaus.err.log');

    expect(() =>
      resolveServicePaths({ platform: 'win32', homeDir: 'C:\\Users\\alice' }),
    ).toThrow(/Unsupported platform "win32"/);
  });

  it('renders launchd plist with XML escaping, RunAtLoad, KeepAlive, and exact ProgramArguments', () => {
    const plistWithStatic = renderLaunchdPlist({
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/Users/a&b/<db>/"one"/\'two\'/bureauhaus.db',
      artifactsDir: '/Users/a&b/artifacts',
      staticDir: '/opt/bureauhaus/web/dist-web',
      logPath: '/Users/a&b/logs/out.log',
      errLogPath: '/Users/a&b/logs/err.log',
      pathEnv: '/usr/local/bin:/opt/bin&tools',
    });

    expect(plistWithStatic).toContain(`<string>${MACOS_SERVICE_LABEL}</string>`);
    expect(plistWithStatic).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plistWithStatic).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(plistWithStatic).toContain(
      '<string>/Users/a&amp;b/&lt;db&gt;/&quot;one&quot;/&apos;two&apos;/bureauhaus.db</string>',
    );
    expect(plistWithStatic).toContain('<string>/usr/local/bin:/opt/bin&amp;tools</string>');
    expect(plistWithStatic).toContain('<key>WorkingDirectory</key>');
    expect(plistWithStatic).toContain('<key>StandardOutPath</key>');
    expect(plistWithStatic).toContain('<key>StandardErrorPath</key>');
    expect(plistWithStatic).toContain('<key>EnvironmentVariables</key>');

    const programArgsMatch = plistWithStatic.match(
      /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/,
    );
    expect(programArgsMatch).not.toBeNull();
    const extractedArgs = Array.from(
      programArgsMatch![1]!.matchAll(/<string>([\s\S]*?)<\/string>/g),
    ).map((m) => m[1]);
    expect(extractedArgs).toEqual([
      '/usr/local/bin/node',
      '/opt/bureauhaus/dist/index.js',
      'serve',
      '--port',
      '8767',
      '--host',
      '127.0.0.1',
      '--db',
      '/Users/a&amp;b/&lt;db&gt;/&quot;one&quot;/&apos;two&apos;/bureauhaus.db',
      '--artifacts',
      '/Users/a&amp;b/artifacts',
      '--static-dir',
      '/opt/bureauhaus/web/dist-web',
    ]);

    const plistWithoutStatic = renderLaunchdPlist({
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      port: 9001,
      host: '127.0.0.1',
      dbPath: '/Users/alice/.bureauhaus/bureauhaus.db',
      artifactsDir: '/Users/alice/.bureauhaus/artifacts',
      logPath: '/Users/alice/.bureauhaus/logs/bureauhaus.log',
      errLogPath: '/Users/alice/.bureauhaus/logs/bureauhaus.err.log',
      pathEnv: '/usr/bin:/bin',
    });
    expect(plistWithoutStatic).not.toContain('--static-dir');
  });

  it('renders systemd unit with [Unit], [Service], [Install], ExecStart, Restart=always, and WantedBy=default.target', () => {
    const unit = renderSystemdUnit({
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      nodeExecPath: '/usr/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/home/alice/my board/bureauhaus.db',
      artifactsDir: '/home/alice/.bureauhaus/artifacts',
      staticDir: '/opt/bureauhaus/packages/web/dist-web',
      logPath: '/home/alice/.bureauhaus/logs/bureauhaus.log',
      pathEnv: '/usr/local/bin:/usr/bin',
    });

    expect(unit).toContain('[Unit]');
    expect(unit).toContain('[Service]');
    expect(unit).toContain(
      'ExecStart=/usr/bin/node /opt/bureauhaus/dist/index.js serve --port 8767 --host 127.0.0.1 --db "/home/alice/my board/bureauhaus.db" --artifacts /home/alice/.bureauhaus/artifacts --static-dir /opt/bureauhaus/packages/web/dist-web',
    );
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=2');
    expect(unit).toContain('[Install]');
    expect(unit).toContain('WantedBy=default.target');

    const unitNoStatic = renderSystemdUnit({
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      nodeExecPath: '/usr/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/home/alice/.bureauhaus/bureauhaus.db',
      artifactsDir: '/home/alice/.bureauhaus/artifacts',
      logPath: '/home/alice/.bureauhaus/logs/bureauhaus.log',
      pathEnv: '/usr/bin',
    });
    expect(unitNoStatic).not.toContain('--static-dir');
  });
});

describe('@bureauhaus/cli runServiceCommand', () => {
  it('installs, reports status --json, and uninstalls on darwin with mocked execRunner and fetchFn', async () => {
    const homeDir = await makeTempHome();
    const calls: Array<{ command: string; args: string[] }> = [];
    const execRunner: ServiceExecRunner = async (command, args): Promise<ServiceExecResult> => {
      calls.push({ command, args });
      if (command === 'launchctl' && args[0] === 'bootout') {
        return { exitCode: 3, stdout: '', stderr: 'No such process' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const probedUrls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      probedUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true, version: '0.6.0-dev' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const installOut: string[] = [];
    const installCode = await runServiceCommand(
      [
        'install',
        '--port',
        '8899',
        '--host',
        '127.0.0.1',
        '--static-dir',
        path.join(homeDir, 'dist-web'),
      ],
      {
        platform: 'darwin',
        homeDir,
        cwd: homeDir,
        uid: 501,
        cliEntryPath: '/opt/bureauhaus/dist/index.js',
        nodeExecPath: '/usr/local/bin/node',
        pathEnv: '/usr/local/bin:/usr/bin',
        execRunner,
        stdout: (line) => installOut.push(line),
      },
    );
    expect(installCode).toBe(0);

    const expectedPaths = resolveServicePaths({ platform: 'darwin', homeDir });
    const plistContent = await fs.readFile(expectedPaths.unitPath, 'utf8');
    expect(plistContent).toContain(`<string>${MACOS_SERVICE_LABEL}</string>`);
    expect(plistContent).toContain('<string>8899</string>');
    expect(plistContent).toContain(`<string>${path.join(homeDir, 'dist-web')}</string>`);

    expect(calls).toEqual([
      { command: 'launchctl', args: ['bootout', `gui/501/${MACOS_SERVICE_LABEL}`] },
      { command: 'launchctl', args: ['bootstrap', 'gui/501', expectedPaths.unitPath] },
    ]);
    expect(installOut.join('\n')).toContain('http://127.0.0.1:8899');
    expect(installOut.join('\n')).toContain(expectedPaths.unitPath);
    expect(installOut.join('\n')).toContain(expectedPaths.logPath);

    calls.length = 0;
    const statusOut: string[] = [];
    const statusCode = await runServiceCommand(['status', '--json', '--port', '8899'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      execRunner,
      fetchFn,
      stdout: (line) => statusOut.push(line),
    });
    expect(statusCode).toBe(0);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['print', `gui/501/${MACOS_SERVICE_LABEL}`] },
    ]);
    expect(probedUrls).toEqual(['http://127.0.0.1:8899/api/health']);

    const report = JSON.parse(statusOut.join('\n')) as ServiceStatusReport;
    expect(report).toEqual({
      platform: 'darwin',
      unitPath: expectedPaths.unitPath,
      installed: true,
      loaded: true,
      healthy: true,
      healthUrl: 'http://127.0.0.1:8899/api/health',
      logPath: expectedPaths.logPath,
    });

    calls.length = 0;
    const uninstallOut: string[] = [];
    const uninstallCode = await runServiceCommand(['uninstall'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      execRunner,
      stdout: (line) => uninstallOut.push(line),
    });
    expect(uninstallCode).toBe(0);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['bootout', `gui/501/${MACOS_SERVICE_LABEL}`] },
    ]);
    await expect(fs.stat(expectedPaths.unitPath)).rejects.toThrow();
    expect(uninstallOut.join('\n')).toContain('Uninstalled Bureauhaus service (darwin)');
  });

  it('installs, reports status --json, and uninstalls on linux with mocked execRunner and fetchFn', async () => {
    const homeDir = await makeTempHome();
    const calls: Array<{ command: string; args: string[] }> = [];
    const execRunner: ServiceExecRunner = async (command, args): Promise<ServiceExecResult> => {
      calls.push({ command, args });
      if (command === 'systemctl' && args[1] === 'is-active') {
        return { exitCode: 0, stdout: 'active\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const fetchFn: typeof fetch = async () => {
      throw new Error('ECONNREFUSED');
    };

    const installOut: string[] = [];
    const installCode = await runServiceCommand(
      ['install', '--db', './custom.db', '--artifacts', './custom-artifacts'],
      {
        platform: 'linux',
        homeDir,
        cwd: homeDir,
        cliEntryPath: '/opt/bureauhaus/dist/index.js',
        nodeExecPath: '/usr/bin/node',
        pathEnv: '/usr/bin:/bin',
        execRunner,
        stdout: (line) => installOut.push(line),
      },
    );
    expect(installCode).toBe(0);

    const expectedPaths = resolveServicePaths({ platform: 'linux', homeDir });
    const unitContent = await fs.readFile(expectedPaths.unitPath, 'utf8');
    expect(unitContent).toContain('[Service]');
    expect(unitContent).toContain(`--db ${path.join(homeDir, 'custom.db')}`);
    expect(unitContent).toContain(`--artifacts ${path.join(homeDir, 'custom-artifacts')}`);
    expect(unitContent).toContain('WantedBy=default.target');

    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'daemon-reload'] },
      { command: 'systemctl', args: ['--user', 'enable', '--now', LINUX_SERVICE_UNIT] },
    ]);

    calls.length = 0;
    const statusOut: string[] = [];
    const statusCode = await runServiceCommand(['status', '--json'], {
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      execRunner,
      fetchFn,
      stdout: (line) => statusOut.push(line),
    });
    expect(statusCode).toBe(0);
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'is-active', LINUX_SERVICE_UNIT] },
    ]);

    const report = JSON.parse(statusOut.join('\n')) as ServiceStatusReport;
    expect(report).toEqual({
      platform: 'linux',
      unitPath: expectedPaths.unitPath,
      installed: true,
      loaded: true,
      healthy: false,
      healthUrl: 'http://127.0.0.1:8767/api/health',
      logPath: expectedPaths.logPath,
    });

    calls.length = 0;
    const uninstallCode = await runServiceCommand(['uninstall'], {
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      execRunner,
      stdout: () => undefined,
    });
    expect(uninstallCode).toBe(0);
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'disable', '--now', LINUX_SERVICE_UNIT] },
    ]);
    await expect(fs.stat(expectedPaths.unitPath)).rejects.toThrow();
  });

  it('supports --dry-run on install and uninstall without mutating disk or invoking execRunner', async () => {
    const homeDir = await makeTempHome();
    const execRunner = vi.fn<ServiceExecRunner>();

    const installDryOut: string[] = [];
    const code = await runServiceCommand(['install', '--dry-run'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      pathEnv: '/usr/bin',
      execRunner,
      stdout: (line) => installDryOut.push(line),
    });
    expect(code).toBe(0);
    expect(execRunner).not.toHaveBeenCalled();

    const expectedPaths = resolveServicePaths({ platform: 'darwin', homeDir });
    expect(installDryOut.join('\n')).toContain(expectedPaths.unitPath);
    expect(installDryOut.join('\n')).toContain(`<string>${MACOS_SERVICE_LABEL}</string>`);
    await expect(fs.stat(expectedPaths.unitPath)).rejects.toThrow();

    // Seed unit file and ensure uninstall --dry-run preserves it
    await fs.mkdir(path.dirname(expectedPaths.unitPath), { recursive: true });
    await fs.writeFile(expectedPaths.unitPath, 'keep-me', 'utf8');

    const uninstallDryOut: string[] = [];
    const uninstallDryCode = await runServiceCommand(['uninstall', '--dry-run'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      execRunner,
      stdout: (line) => uninstallDryOut.push(line),
    });
    expect(uninstallDryCode).toBe(0);
    expect(execRunner).not.toHaveBeenCalled();
    expect(await fs.readFile(expectedPaths.unitPath, 'utf8')).toBe('keep-me');
    expect(uninstallDryOut.join('\n')).toContain(expectedPaths.unitPath);
  });

  it('aborts slow health probes after 300ms and outputs readable text status', async () => {
    const homeDir = await makeTempHome();
    const execRunner: ServiceExecRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'not loaded',
    });

    const fetchFn: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });

    const out: string[] = [];
    const code = await runServiceCommand(['status'], {
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      execRunner,
      fetchFn,
      stdout: (line) => out.push(line),
    });
    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('Bureauhaus service (linux)');
    expect(text).toContain('installed: no');
    expect(text).toContain('loaded: no');
    expect(text).toContain('healthy: no');
  });

  it('rejects invalid subcommands, unsupported platforms, invalid ports, and bootstrap failures', async () => {
    const homeDir = await makeTempHome();

    await expect(
      runServiceCommand(['restart'], { platform: 'darwin', homeDir }),
    ).rejects.toThrow(/Unsupported service subcommand "restart"/);

    await expect(
      runServiceCommand([], { platform: 'darwin', homeDir }),
    ).rejects.toThrow(/Usage: bureauhaus service/);

    await expect(
      runServiceCommand(['status'], { platform: 'win32', homeDir }),
    ).rejects.toThrow(/Unsupported platform "win32"/);

    await expect(
      runServiceCommand(['install', '--port', '0'], { platform: 'linux', homeDir }),
    ).rejects.toThrow(/Invalid port "0"/);

    const failingExec: ServiceExecRunner = async (command, args) => {
      if (command === 'launchctl' && args[0] === 'bootstrap') {
        return { exitCode: 5, stdout: '', stderr: 'Input/output error' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    await expect(
      runServiceCommand(['install'], {
        platform: 'darwin',
        homeDir,
        cwd: homeDir,
        uid: 501,
        execRunner: failingExec,
      }),
    ).rejects.toThrow(/launchctl bootstrap .* failed \(exit 5\)/);
  });
});
