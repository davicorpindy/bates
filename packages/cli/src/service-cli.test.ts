import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProcessAlive, readServerRuntime } from './server-runtime.js';
import {
  LEGACY_LINUX_SERVICE_UNIT,
  LEGACY_MACOS_SERVICE_LABEL,
  LEGACY_WINDOWS_TASK_NAME,
  LINUX_SERVICE_UNIT,
  MACOS_SERVICE_LABEL,
  WINDOWS_LAUNCHER_NAME,
  WINDOWS_TASK_NAME,
  WINDOWS_TASK_XML,
  encodeWindowsTaskXml,
  findListeningPidsByPort,
  parsePosixLsofPids,
  parseWindowsNetstatListeningPids,
  renderLaunchdPlist,
  renderSystemdUnit,
  renderWindowsHiddenLauncher,
  renderWindowsTaskXml,
  resolveServicePaths,
  resolveWindowsTaskUserId,
  restartBatesRuntime,
  runServiceCommand,
  type RestartRuntimeResult,
  type ServerRuntimeRecord,
  type ServiceExecResult,
  type ServiceExecRunner,
  type ServiceStatusReport,
} from './service-cli.js';

const tempDirs: string[] = [];

async function makeTempHome(prefix = 'bates-service-cli-'): Promise<string> {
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

describe('@bates/cli service-cli templates & paths', () => {
  it('resolves macOS, Linux, and Windows paths and rejects unsupported platforms', () => {
    const darwin = resolveServicePaths({ platform: 'darwin', homeDir: '/Users/alice' });
    expect(darwin.unitPath).toBe(
      `/Users/alice/Library/LaunchAgents/${MACOS_SERVICE_LABEL}.plist`,
    );
    expect(darwin.stateDir).toBe('/Users/alice/.bates');
    expect(darwin.logPath).toBe('/Users/alice/.bates/logs/bates.log');
    expect(darwin.errLogPath).toBe('/Users/alice/.bates/logs/bates.err.log');

    const linux = resolveServicePaths({ platform: 'linux', homeDir: '/home/alice' });
    expect(linux.unitPath).toBe(`/home/alice/.config/systemd/user/${LINUX_SERVICE_UNIT}`);
    expect(linux.stateDir).toBe('/home/alice/.bates');
    expect(linux.logPath).toBe('/home/alice/.bates/logs/bates.log');
    expect(linux.errLogPath).toBe('/home/alice/.bates/logs/bates.err.log');

    const win = resolveServicePaths({ platform: 'win32', homeDir: 'C:\\Users\\alice' });
    expect(win.unitPath).toBe(`C:\\Users\\alice\\.bates\\service\\${WINDOWS_TASK_XML}`);
    expect(win.launcherPath).toBe(
      `C:\\Users\\alice\\.bates\\service\\${WINDOWS_LAUNCHER_NAME}`,
    );
    expect(win.stateDir).toBe('C:\\Users\\alice\\.bates');
    expect(win.logPath).toBe('C:\\Users\\alice\\.bates\\logs\\bates.log');
    expect(win.errLogPath).toBe('C:\\Users\\alice\\.bates\\logs\\bates.err.log');

    expect(() =>
      resolveServicePaths({ platform: 'freebsd', homeDir: '/home/alice' }),
    ).toThrow(/Unsupported platform "freebsd"/);
  });

  it('renders launchd plist with XML escaping, RunAtLoad, KeepAlive, and exact ProgramArguments', () => {
    const plistWithStatic = renderLaunchdPlist({
      cliEntryPath: '/opt/bates/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/Users/a&b/<db>/"one"/\'two\'/bates.db',
      artifactsDir: '/Users/a&b/artifacts',
      staticDir: '/opt/bates/web/dist-web',
      logPath: '/Users/a&b/logs/out.log',
      errLogPath: '/Users/a&b/logs/err.log',
      pathEnv: '/usr/local/bin:/opt/bin&tools',
    });

    expect(plistWithStatic).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(plistWithStatic).toContain(`<string>${MACOS_SERVICE_LABEL}</string>`);
    expect(plistWithStatic).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plistWithStatic).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(plistWithStatic).toContain(
      '<string>/Users/a&amp;b/&lt;db&gt;/&quot;one&quot;/&apos;two&apos;/bates.db</string>',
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
      '/opt/bates/dist/index.js',
      'serve',
      '--port',
      '8767',
      '--host',
      '127.0.0.1',
      '--db',
      '/Users/a&amp;b/&lt;db&gt;/&quot;one&quot;/&apos;two&apos;/bates.db',
      '--artifacts',
      '/Users/a&amp;b/artifacts',
      '--static-dir',
      '/opt/bates/web/dist-web',
    ]);

    const plistWithoutStatic = renderLaunchdPlist({
      cliEntryPath: '/opt/bates/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      port: 9001,
      host: '127.0.0.1',
      dbPath: '/Users/alice/.bates/bates.db',
      artifactsDir: '/Users/alice/.bates/artifacts',
      logPath: '/Users/alice/.bates/logs/bates.log',
      errLogPath: '/Users/alice/.bates/logs/bates.err.log',
      pathEnv: '/usr/bin:/bin',
    });
    expect(plistWithoutStatic).not.toContain('--static-dir');
  });

  it('renders systemd unit with [Unit], [Service], [Install], ExecStart, Restart=always, and WantedBy=default.target', () => {
    const unit = renderSystemdUnit({
      cliEntryPath: '/opt/bates/dist/index.js',
      nodeExecPath: '/usr/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/home/alice/my board/bates.db',
      artifactsDir: '/home/alice/.bates/artifacts',
      staticDir: '/opt/bates/packages/web/dist-web',
      logPath: '/home/alice/.bates/logs/bates.log',
      pathEnv: '/usr/local/bin:/usr/bin',
    });

    expect(unit).toContain('[Unit]');
    expect(unit).toContain('[Service]');
    expect(unit).toContain(
      'ExecStart=/usr/bin/node /opt/bates/dist/index.js serve --port 8767 --host 127.0.0.1 --db "/home/alice/my board/bates.db" --artifacts /home/alice/.bates/artifacts --static-dir /opt/bates/packages/web/dist-web',
    );
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('RestartSec=2');
    expect(unit).toContain('[Install]');
    expect(unit).toContain('WantedBy=default.target');

    const unitNoStatic = renderSystemdUnit({
      cliEntryPath: '/opt/bates/dist/index.js',
      nodeExecPath: '/usr/bin/node',
      port: 8767,
      host: '127.0.0.1',
      dbPath: '/home/alice/.bates/bates.db',
      artifactsDir: '/home/alice/.bates/artifacts',
      logPath: '/home/alice/.bates/logs/bates.log',
      pathEnv: '/usr/bin',
    });
    expect(unitNoStatic).not.toContain('--static-dir');
  });

  it('resolves Windows Task Scheduler DOMAIN\\user with fallbacks and fails closed on missing or multiline values', () => {
    expect(
      resolveWindowsTaskUserId(
        { USERDOMAIN: 'CORP', COMPUTERNAME: 'DEVBOX', USERNAME: 'fallback' },
        () => ({ username: 'alice' }),
      ),
    ).toBe('CORP\\alice');

    expect(
      resolveWindowsTaskUserId(
        { COMPUTERNAME: 'DEVBOX', USERNAME: 'fallback' },
        () => ({ username: 'alice' }),
      ),
    ).toBe('DEVBOX\\alice');

    expect(
      resolveWindowsTaskUserId(
        { USERDOMAIN: '  ', COMPUTERNAME: 'DEVBOX', USERNAME: 'alice' },
        () => ({ username: '' }),
      ),
    ).toBe('DEVBOX\\alice');

    expect(
      resolveWindowsTaskUserId(
        { USERDOMAIN: 'WORKGROUP', USERNAME: 'bob' },
        () => {
          throw new Error('passwd lookup failed');
        },
      ),
    ).toBe('WORKGROUP\\bob');

    expect(() =>
      resolveWindowsTaskUserId({}, () => ({ username: 'alice' })),
    ).toThrow(/Unable to resolve Windows domain/);

    expect(() =>
      resolveWindowsTaskUserId({ USERDOMAIN: 'CORP' }, () => ({ username: '' })),
    ).toThrow(/Unable to resolve Windows username/);

    expect(() =>
      resolveWindowsTaskUserId({ USERDOMAIN: 'CORP\nEVIL' }, () => ({ username: 'alice' })),
    ).toThrow(/control characters or newlines/);

    expect(() =>
      resolveWindowsTaskUserId({ USERDOMAIN: 'CORP' }, () => ({ username: 'alice\r\nbob' })),
    ).toThrow(/control characters or newlines/);
  });

  it('renders Windows Task Scheduler XML with XML escaping, LogonTrigger, PT0S limit, and wscript.exe hidden invocation', () => {
    const xml = renderWindowsTaskXml({
      launcherPath: 'C:\\Users\\a&b\\<svc>\'s\\bates-launch.vbs',
      workingDirectory: 'C:\\Users\\a&b\\<db>',
      description: 'Bates <Dev> & "Test"',
      userId: 'R&D\\alice&bob',
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-16"?>');
    expect(xml).toContain('<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">');
    expect(xml).toContain('<Description>Bates &lt;Dev&gt; &amp; &quot;Test&quot;</Description>');
    expect(xml).toContain(
      '    <LogonTrigger>\r\n      <Enabled>true</Enabled>\r\n      <UserId>R&amp;D\\alice&amp;bob</UserId>\r\n    </LogonTrigger>',
    );
    expect(xml).toContain(
      '    <Principal id="Author">\r\n      <UserId>R&amp;D\\alice&amp;bob</UserId>\r\n      <LogonType>InteractiveToken</LogonType>\r\n      <RunLevel>LeastPrivilege</RunLevel>\r\n    </Principal>',
    );
    expect(xml.match(/<UserId>R&amp;D\\alice&amp;bob<\/UserId>/g)).toHaveLength(2);
    expect(xml).toContain('<Hidden>true</Hidden>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(xml).toContain('<Command>wscript.exe</Command>');
    expect(xml).toContain(
      '<Arguments>//B //Nologo &quot;C:\\Users\\a&amp;b\\&lt;svc&gt;&apos;s\\bates-launch.vbs&quot;</Arguments>',
    );
    expect(xml).toContain('<WorkingDirectory>C:\\Users\\a&amp;b\\&lt;db&gt;</WorkingDirectory>');

    expect(() =>
      renderWindowsTaskXml({
        launcherPath: 'C:\\bad"path\\launch.vbs',
        userId: 'CORP\\alice',
      }),
    ).toThrow(/double quotes are not permitted/);

    expect(() =>
      renderWindowsTaskXml({
        launcherPath: 'C:\\Users\\alice\\launch.vbs',
        userId: '   ',
      }),
    ).toThrow(/cannot be empty/);
  });

  it('encodes Windows Task Scheduler XML as UTF-16LE with BOM and CRLF-only line endings', () => {
    const raw = '<?xml version="1.0" encoding="UTF-16"?>\n<Task>\r<Body/>\r\n</Task>\n';
    const encoded = encodeWindowsTaskXml(raw);

    expect(encoded[0]).toBe(0xff);
    expect(encoded[1]).toBe(0xfe);

    const decoded = encoded.subarray(2).toString('utf16le');
    expect(decoded).toBe('<?xml version="1.0" encoding="UTF-16"?>\r\n<Task>\r\n<Body/>\r\n</Task>\r\n');
    expect(decoded.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
  });

  it('renders Windows hidden VBScript launcher with window style 0, quoted paths, and log redirection', () => {
    const vbs = renderWindowsHiddenLauncher({
      cliEntryPath: 'C:\\Program Files\\Bates\\packages\\cli\\dist\\index.js',
      nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
      port: 8767,
      host: '127.0.0.1',
      dbPath: 'C:\\Users\\alice\\.bates\\bates.db',
      artifactsDir: 'C:\\Users\\alice\\.bates\\artifacts',
      staticDir: 'C:\\Program Files\\Bates\\web\\dist-web',
      logPath: 'C:\\Users\\alice\\.bates\\logs\\bates.log',
      errLogPath: 'C:\\Users\\alice\\.bates\\logs\\bates.err.log',
    });

    expect(vbs).toContain('Option Explicit');
    expect(vbs).toContain('CreateObject("WScript.Shell")');
    expect(vbs).toContain('shell.CurrentDirectory = "C:\\Users\\alice\\.bates"');
    expect(vbs).toContain(', 0, True');
    expect(vbs).toContain('""C:\\Program Files\\nodejs\\node.exe""');
    expect(vbs).toContain('""C:\\Program Files\\Bates\\packages\\cli\\dist\\index.js""');
    expect(vbs).toContain('--static-dir ""C:\\Program Files\\Bates\\web\\dist-web""');
    expect(vbs).toContain('>> ""C:\\Users\\alice\\.bates\\logs\\bates.log""');
    expect(vbs).toContain('2>> ""C:\\Users\\alice\\.bates\\logs\\bates.err.log""');

    const vbsNoStatic = renderWindowsHiddenLauncher({
      cliEntryPath: 'C:\\repo\\index.js',
      nodeExecPath: 'C:\\nodejs\\node.exe',
      port: 8767,
      host: '127.0.0.1',
      dbPath: 'C:\\Users\\alice\\.bates\\bates.db',
      artifactsDir: 'C:\\Users\\alice\\.bates\\artifacts',
      logPath: 'C:\\Users\\alice\\.bates\\logs\\bates.log',
      errLogPath: 'C:\\Users\\alice\\.bates\\logs\\bates.err.log',
    });
    expect(vbsNoStatic).not.toContain('--static-dir');
  });
});

describe('@bates/cli runServiceCommand', () => {
  it('installs, reports status --json, and uninstalls on darwin with mocked execRunner and fetchFn', async () => {
    const homeDir = await makeTempHome();
    const calls: Array<{ command: string; args: string[] }> = [];
    const execRunner: ServiceExecRunner = async (command, args): Promise<ServiceExecResult> => {
      calls.push({ command, args });
      if (command === 'launchctl' && args[0] === 'bootout') {
        return { exitCode: 3, stdout: '', stderr: 'No such process' };
      }
      if (command === 'launchctl' && args[0] === 'print' && args[1]?.includes(LEGACY_MACOS_SERVICE_LABEL)) {
        return { exitCode: 113, stdout: '', stderr: 'Could not find service' };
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
        cliEntryPath: '/opt/bates/dist/index.js',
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
      { command: 'launchctl', args: ['print', `gui/501/${LEGACY_MACOS_SERVICE_LABEL}`] },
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
      { command: 'launchctl', args: ['print', `gui/501/${LEGACY_MACOS_SERVICE_LABEL}`] },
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
      version: '0.6.0-dev',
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
    expect(uninstallOut.join('\n')).toContain('Uninstalled Bates service (darwin)');
  });

  it('installs, reports status --json, and uninstalls on linux with mocked execRunner and fetchFn', async () => {
    const homeDir = await makeTempHome();
    const calls: Array<{ command: string; args: string[] }> = [];
    const execRunner: ServiceExecRunner = async (command, args): Promise<ServiceExecResult> => {
      calls.push({ command, args });
      if (command === 'systemctl' && args[1] === 'is-active') {
        if (args[2] === LEGACY_LINUX_SERVICE_UNIT) {
          return { exitCode: 3, stdout: 'inactive\n', stderr: '' };
        }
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
        cliEntryPath: '/opt/bates/dist/index.js',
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
      { command: 'systemctl', args: ['--user', 'is-active', LEGACY_LINUX_SERVICE_UNIT] },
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
      { command: 'systemctl', args: ['--user', 'is-active', LEGACY_LINUX_SERVICE_UNIT] },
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

  it('installs, reports status --json, and uninstalls on win32 with mocked execRunner and fetchFn', async () => {
    const homeDir = await makeTempHome();
    const calls: Array<{ command: string; args: string[] }> = [];
    let taskStatus = 'Running';
    const execRunner: ServiceExecRunner = async (command, args): Promise<ServiceExecResult> => {
      calls.push({ command, args });
      if (command === 'schtasks.exe' && args[0] === '/Query') {
        if (args[2] === LEGACY_WINDOWS_TASK_NAME) {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
        }
        return {
          exitCode: 0,
          stdout: `TaskName: \\${WINDOWS_TASK_NAME}\r\nStatus: ${taskStatus}\r\n`,
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: 'SUCCESS\r\n', stderr: '' };
    };

    const probedUrls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      probedUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true, version: '0.9.0-dev' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const installOut: string[] = [];
    const installCode = await runServiceCommand(
      ['install', '--port', '8877', '--static-dir', path.join(homeDir, 'dist-web')],
      {
        platform: 'win32',
        homeDir,
        cwd: homeDir,
        env: { USERDOMAIN: 'CORP&WORK', USERNAME: 'alice' },
        userInfoFn: () => ({ username: 'alice' }),
        cliEntryPath: 'C:\\Bates\\packages\\cli\\dist\\index.js',
        nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
        execRunner,
        stdout: (line) => installOut.push(line),
      },
    );
    expect(installCode).toBe(0);

    const expectedPaths = resolveServicePaths({ platform: 'win32', homeDir });
    const xmlBuffer = await fs.readFile(expectedPaths.unitPath);
    expect(xmlBuffer[0]).toBe(0xff);
    expect(xmlBuffer[1]).toBe(0xfe);
    const xmlContent = xmlBuffer.subarray(2).toString('utf16le');
    expect(xmlContent.startsWith('<?xml version="1.0" encoding="UTF-16"?>\r\n')).toBe(true);
    expect(xmlContent).toContain('\r\n');
    expect(xmlContent.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(xmlContent.match(/<UserId>CORP&amp;WORK\\alice<\/UserId>/g)).toHaveLength(2);
    expect(xmlContent).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xmlContent).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(xmlContent).toContain('<Command>wscript.exe</Command>');
    expect(xmlContent).toContain(expectedPaths.launcherPath!);

    const vbsBuffer = await fs.readFile(expectedPaths.launcherPath!);
    expect(vbsBuffer.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))).toBe(false);
    const vbsContent = vbsBuffer.toString('utf8');
    expect(vbsContent).toContain(', 0, True');
    expect(vbsContent).toContain('--port 8877');

    expect(calls).toEqual([
      {
        command: 'schtasks.exe',
        args: ['/Query', '/TN', LEGACY_WINDOWS_TASK_NAME, '/FO', 'LIST'],
      },
      {
        command: 'schtasks.exe',
        args: ['/Create', '/TN', WINDOWS_TASK_NAME, '/XML', expectedPaths.unitPath, '/F'],
      },
      {
        command: 'schtasks.exe',
        args: ['/Run', '/TN', WINDOWS_TASK_NAME],
      },
    ]);

    calls.length = 0;
    const statusOut: string[] = [];
    const statusCode = await runServiceCommand(['status', '--json', '--port', '8877'], {
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      execRunner,
      fetchFn,
      stdout: (line) => statusOut.push(line),
    });
    expect(statusCode).toBe(0);
    expect(calls).toEqual([
      {
        command: 'schtasks.exe',
        args: ['/Query', '/TN', WINDOWS_TASK_NAME, '/FO', 'LIST'],
      },
      {
        command: 'schtasks.exe',
        args: ['/Query', '/TN', LEGACY_WINDOWS_TASK_NAME, '/FO', 'LIST'],
      },
    ]);
    expect(probedUrls).toEqual(['http://127.0.0.1:8877/api/health']);
    const report = JSON.parse(statusOut.join('\n')) as ServiceStatusReport;
    expect(report).toEqual({
      platform: 'win32',
      unitPath: expectedPaths.unitPath,
      installed: true,
      loaded: true,
      healthy: true,
      healthUrl: 'http://127.0.0.1:8877/api/health',
      version: '0.9.0-dev',
      logPath: expectedPaths.logPath,
    });

    taskStatus = 'Disabled';
    const disabledOut: string[] = [];
    await runServiceCommand(['status', '--json', '--port', '8877'], {
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      execRunner,
      fetchFn,
      stdout: (line) => disabledOut.push(line),
    });
    expect((JSON.parse(disabledOut.join('\n')) as ServiceStatusReport).loaded).toBe(false);

    calls.length = 0;
    const uninstallOut: string[] = [];
    const uninstallCode = await runServiceCommand(['uninstall'], {
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      execRunner,
      stdout: (line) => uninstallOut.push(line),
    });
    expect(uninstallCode).toBe(0);
    expect(calls).toEqual([
      { command: 'schtasks.exe', args: ['/End', '/TN', WINDOWS_TASK_NAME] },
      { command: 'schtasks.exe', args: ['/Delete', '/TN', WINDOWS_TASK_NAME, '/F'] },
    ]);
    await expect(fs.stat(expectedPaths.unitPath)).rejects.toThrow();
    await expect(fs.stat(expectedPaths.launcherPath!)).rejects.toThrow();
    expect(uninstallOut.join('\n')).toContain('Uninstalled Bates service (win32)');
  });

  it('warns and surfaces legacy_service on service install & status when legacy Bureauhaus service exists', async () => {
    // 1. darwin legacy plist + launchctl detection
    const darwinHome = await makeTempHome();
    const legacyPlist = path.join(
      darwinHome,
      'Library',
      'LaunchAgents',
      `${LEGACY_MACOS_SERVICE_LABEL}.plist`,
    );
    await fs.mkdir(path.dirname(legacyPlist), { recursive: true });
    await fs.writeFile(legacyPlist, '<plist/>', 'utf8');

    const darwinInstallErr: string[] = [];
    const darwinInstallCode = await runServiceCommand(['install'], {
      platform: 'darwin',
      homeDir: darwinHome,
      cwd: darwinHome,
      uid: 501,
      cliEntryPath: '/opt/bates/dist/index.js',
      nodeExecPath: '/usr/local/bin/node',
      execRunner: async (_cmd, args) => {
        if (args[0] === 'bootout') return { exitCode: 3, stdout: '', stderr: '' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      stdout: () => undefined,
      stderr: (line) => darwinInstallErr.push(line),
    });
    expect(darwinInstallCode).toBe(0);
    expect(darwinInstallErr.join('\n')).toContain(LEGACY_MACOS_SERVICE_LABEL);
    expect(darwinInstallErr.join('\n')).toContain('launchctl bootout gui/501/com.bureauhaus.server');

    const darwinStatusJsonOut: string[] = [];
    await runServiceCommand(['status', '--json'], {
      platform: 'darwin',
      homeDir: darwinHome,
      cwd: darwinHome,
      uid: 501,
      execRunner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      stdout: (line) => darwinStatusJsonOut.push(line),
    });
    const darwinReport = JSON.parse(darwinStatusJsonOut.join('\n')) as ServiceStatusReport;
    expect(darwinReport.legacy_service).toMatchObject({
      detected: true,
      label: LEGACY_MACOS_SERVICE_LABEL,
    });

    // 2. linux legacy systemd unit detection on status text
    const linuxHome = await makeTempHome();
    const legacyUnit = path.join(
      linuxHome,
      '.config',
      'systemd',
      'user',
      LEGACY_LINUX_SERVICE_UNIT,
    );
    await fs.mkdir(path.dirname(legacyUnit), { recursive: true });
    await fs.writeFile(legacyUnit, '[Service]\n', 'utf8');
    const linuxStatusErr: string[] = [];
    await runServiceCommand(['status'], {
      platform: 'linux',
      homeDir: linuxHome,
      cwd: linuxHome,
      execRunner: async () => ({ exitCode: 3, stdout: 'inactive\n', stderr: '' }),
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      stdout: () => undefined,
      stderr: (line) => linuxStatusErr.push(line),
    });
    expect(linuxStatusErr.join('\n')).toContain(LEGACY_LINUX_SERVICE_UNIT);
    expect(linuxStatusErr.join('\n')).toContain(`systemctl --user disable --now ${LEGACY_LINUX_SERVICE_UNIT}`);

    // 3. win32 legacy BureauhausServer detection
    const winHome = await makeTempHome();
    const winStatusJson: string[] = [];
    await runServiceCommand(['status', '--json'], {
      platform: 'win32',
      homeDir: winHome,
      cwd: winHome,
      execRunner: async (_cmd, args) => {
        if (args[2] === LEGACY_WINDOWS_TASK_NAME) {
          return { exitCode: 0, stdout: `TaskName: \\${LEGACY_WINDOWS_TASK_NAME}\r\n`, stderr: '' };
        }
        return { exitCode: 1, stdout: '', stderr: 'not found' };
      },
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      stdout: (line) => winStatusJson.push(line),
    });
    const winReport = JSON.parse(winStatusJson.join('\n')) as ServiceStatusReport;
    expect(winReport.legacy_service).toMatchObject({
      detected: true,
      label: LEGACY_WINDOWS_TASK_NAME,
    });
  });

  it('supports --dry-run on win32 install and uninstall without writing XML/VBS or running schtasks.exe', async () => {
    const homeDir = await makeTempHome();
    const execRunner = vi.fn<ServiceExecRunner>();

    const installDryOut: string[] = [];
    const installDryCode = await runServiceCommand(['install', '--dry-run'], {
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      env: { COMPUTERNAME: 'WORKSTATION' },
      userInfoFn: () => ({ username: 'bob' }),
      cliEntryPath: 'C:\\Bates\\packages\\cli\\dist\\index.js',
      nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
      execRunner,
      stdout: (line) => installDryOut.push(line),
    });
    expect(installDryCode).toBe(0);
    expect(execRunner).not.toHaveBeenCalled();

    const expectedPaths = resolveServicePaths({ platform: 'win32', homeDir });
    const dryText = installDryOut.join('\n');
    expect(dryText).toContain(expectedPaths.unitPath);
    expect(dryText).toContain(expectedPaths.launcherPath!);
    expect(dryText).toContain('<?xml version="1.0" encoding="UTF-16"?>');
    expect(dryText.match(/<UserId>WORKSTATION\\bob<\/UserId>/g)).toHaveLength(2);
    expect(dryText).toContain('<Command>wscript.exe</Command>');
    expect(dryText).toContain('CreateObject("WScript.Shell")');
    await expect(fs.stat(expectedPaths.unitPath)).rejects.toThrow();
    await expect(fs.stat(expectedPaths.launcherPath!)).rejects.toThrow();

    await fs.mkdir(path.dirname(expectedPaths.unitPath), { recursive: true });
    await fs.writeFile(expectedPaths.unitPath, 'keep-xml', 'utf8');
    await fs.writeFile(expectedPaths.launcherPath!, 'keep-vbs', 'utf8');

    const uninstallDryOut: string[] = [];
    const uninstallDryCode = await runServiceCommand(['uninstall', '--dry-run'], {
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      execRunner,
      stdout: (line) => uninstallDryOut.push(line),
    });
    expect(uninstallDryCode).toBe(0);
    expect(execRunner).not.toHaveBeenCalled();
    expect(await fs.readFile(expectedPaths.unitPath, 'utf8')).toBe('keep-xml');
    expect(await fs.readFile(expectedPaths.launcherPath!, 'utf8')).toBe('keep-vbs');
  });

  it('supports --dry-run on install and uninstall without mutating disk or invoking execRunner', async () => {
    const homeDir = await makeTempHome();
    const execRunner = vi.fn<ServiceExecRunner>();

    const installDryOut: string[] = [];
    const code = await runServiceCommand(['install', '--dry-run'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      cliEntryPath: '/opt/bates/dist/index.js',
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
    expect(text).toContain('Bates service (linux)');
    expect(text).toContain('installed: no');
    expect(text).toContain('loaded: no');
    expect(text).toContain('healthy: no');
  });

  it('rejects invalid subcommands, unsupported platforms, invalid ports, and bootstrap failures', async () => {
    const homeDir = await makeTempHome();

    await expect(
      runServiceCommand(['bogus'], { platform: 'darwin', homeDir }),
    ).rejects.toThrow(/Unsupported service subcommand "bogus"/);

    await expect(
      runServiceCommand([], { platform: 'darwin', homeDir }),
    ).rejects.toThrow(/Usage: bates service/);

    await expect(
      runServiceCommand(['status'], { platform: 'freebsd', homeDir }),
    ).rejects.toThrow(/Unsupported platform "freebsd"/);

    const failingWinExec: ServiceExecRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'ERROR: Access is denied.',
    });
    const winErrLines: string[] = [];
    await expect(
      runServiceCommand(['install'], {
        platform: 'win32',
        homeDir,
        cwd: homeDir,
        env: { USERDOMAIN: 'WORKGROUP' },
        userInfoFn: () => ({ username: 'alice' }),
        cliEntryPath: 'C:\\Bates\\index.js',
        nodeExecPath: 'C:\\nodejs\\node.exe',
        execRunner: failingWinExec,
        stderr: (line) => winErrLines.push(line),
      }),
    ).rejects.toThrow(/schtasks\.exe \/Create .* failed \(exit 1\)/);
    expect(winErrLines).toEqual(['Try running PowerShell as Administrator, or report this error.']);

    await expect(
      runServiceCommand(['install'], {
        platform: 'win32',
        homeDir,
        cwd: homeDir,
        env: {},
        userInfoFn: () => ({ username: 'alice' }),
        cliEntryPath: 'C:\\Bates\\index.js',
        nodeExecPath: 'C:\\nodejs\\node.exe',
        execRunner: failingWinExec,
      }),
    ).rejects.toThrow(/Unable to resolve Windows domain/);

    await expect(
      runServiceCommand(['install', '--port', '0'], { platform: 'linux', homeDir }),
    ).rejects.toThrow(/Invalid port "0"/);

    const failingExec: ServiceExecRunner = async (command, args) => {
      if (command === 'launchctl' && args[0] === 'bootstrap') {
        return { exitCode: 5, stdout: '', stderr: 'Input/output error' };
      }
      if (command === 'launchctl' && args[0] === 'print' && args[1]?.includes(LEGACY_MACOS_SERVICE_LABEL)) {
        return { exitCode: 113, stdout: '', stderr: '' };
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

describe('@bates/cli restartBatesRuntime & service restart', () => {
  it('restarts loaded and unloaded darwin OS services and honors --if-running', async () => {
    const homeDir = await makeTempHome();
    const paths = resolveServicePaths({ platform: 'darwin', homeDir });
    await fs.mkdir(path.dirname(paths.unitPath), { recursive: true });
    await fs.writeFile(paths.unitPath, '<plist/>', 'utf8');

    const calls: Array<{ command: string; args: string[] }> = [];
    let printExitCode = 0;
    const execRunner: ServiceExecRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === 'launchctl' && args[0] === 'print') {
        return { exitCode: printExitCode, stdout: '', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    let healthCalls = 0;
    const fetchFn: typeof fetch = async () => {
      healthCalls += 1;
      if (healthCalls === 1) {
        return new Response(
          JSON.stringify({ ok: true, version: '0.9.0', pid: 1111, ui_build_id: 'old-ui' }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, version: '0.10.0', pid: 2222, ui_build_id: 'new-ui' }),
        { status: 200 },
      );
    };

    // 1. Loaded darwin service -> launchctl kickstart -k
    const kickstartRes = await restartBatesRuntime({
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      ifRunning: true,
      execRunner,
      fetchFn,
      sleepFn: async () => undefined,
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
    });
    expect(kickstartRes).toEqual({
      restarted: true,
      strategy: 'service',
      platform: 'darwin',
      installed: true,
      healthy: true,
      healthUrl: 'http://127.0.0.1:8767/api/health',
      host: '127.0.0.1',
      port: 8767,
      previous_pid: 1111,
      pid: 2222,
      version: '0.10.0',
      ui_build_id: 'new-ui',
      warnings: [],
    });
    expect(calls).toEqual([
      { command: 'launchctl', args: ['print', `gui/501/${MACOS_SERVICE_LABEL}`] },
      { command: 'launchctl', args: ['kickstart', '-k', `gui/501/${MACOS_SERVICE_LABEL}`] },
    ]);

    // 2. Unloaded darwin service + ifRunning + down health -> no-op
    calls.length = 0;
    printExitCode = 1;
    const noopRes = await restartBatesRuntime({
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      ifRunning: true,
      execRunner,
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      sleepFn: async () => undefined,
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
    });
    expect(noopRes.restarted).toBe(false);
    expect(noopRes.strategy).toBe('none');
    expect(noopRes.installed).toBe(true);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['print', `gui/501/${MACOS_SERVICE_LABEL}`] },
    ]);

    // 3. Unloaded darwin service + !ifRunning -> launchctl bootstrap
    calls.length = 0;
    let postBoot = false;
    const bootRes = await restartBatesRuntime({
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      ifRunning: false,
      execRunner: async (command, args) => {
        calls.push({ command, args });
        if (command === 'launchctl' && args[0] === 'print') {
          return { exitCode: 1, stdout: '', stderr: '' };
        }
        if (command === 'launchctl' && args[0] === 'bootstrap') {
          postBoot = true;
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      fetchFn: async () => {
        if (!postBoot) {
          throw new Error('ECONNREFUSED');
        }
        return new Response(JSON.stringify({ ok: true, version: '0.10.0', pid: 3333 }), {
          status: 200,
        });
      },
      sleepFn: async () => undefined,
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
    });
    expect(bootRes.restarted).toBe(true);
    expect(bootRes.strategy).toBe('service');
    expect(bootRes.pid).toBe(3333);
    expect(calls).toEqual([
      { command: 'launchctl', args: ['print', `gui/501/${MACOS_SERVICE_LABEL}`] },
      { command: 'launchctl', args: ['bootstrap', 'gui/501', paths.unitPath] },
    ]);
  });

  it('restarts active linux systemd --user service and skips inactive when --if-running', async () => {
    const homeDir = await makeTempHome();
    const paths = resolveServicePaths({ platform: 'linux', homeDir });
    await fs.mkdir(path.dirname(paths.unitPath), { recursive: true });
    await fs.writeFile(paths.unitPath, '[Service]\n', 'utf8');

    const calls: Array<{ command: string; args: string[] }> = [];
    let isActiveExit = 0;
    let restarted = false;
    const execRunner: ServiceExecRunner = async (command, args) => {
      calls.push({ command, args });
      if (command === 'systemctl' && args[1] === 'is-active') {
        return {
          exitCode: isActiveExit,
          stdout: isActiveExit === 0 ? 'active\n' : 'inactive\n',
          stderr: '',
        };
      }
      if (command === 'systemctl' && args[1] === 'restart') {
        restarted = true;
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const activeRes = await restartBatesRuntime({
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      ifRunning: true,
      execRunner,
      fetchFn: async () =>
        new Response(JSON.stringify({ ok: true, version: '0.10.0', pid: restarted ? 4445 : 4444 }), { status: 200 }),
      sleepFn: async () => undefined,
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
    });
    expect(activeRes.restarted).toBe(true);
    expect(activeRes.strategy).toBe('service');
    expect(activeRes.healthy).toBe(true);
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'is-active', LINUX_SERVICE_UNIT] },
      { command: 'systemctl', args: ['--user', 'restart', LINUX_SERVICE_UNIT] },
    ]);

    calls.length = 0;
    isActiveExit = 3;
    const inactiveNoop = await restartBatesRuntime({
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      ifRunning: true,
      execRunner,
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      sleepFn: async () => undefined,
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
    });
    expect(inactiveNoop.restarted).toBe(false);
    expect(inactiveNoop.strategy).toBe('none');
    expect(calls).toEqual([
      { command: 'systemctl', args: ['--user', 'is-active', LINUX_SERVICE_UNIT] },
    ]);
  });

  it('on win32 service restart kills live node.exe with taskkill before schtasks /End and /Run', async () => {
    const homeDir = await makeTempHome();
    const paths = resolveServicePaths({ platform: 'win32', homeDir });
    await fs.mkdir(path.dirname(paths.unitPath), { recursive: true });
    await fs.writeFile(paths.unitPath, '<Task/>', 'utf8');

    const sequence: string[] = [];
    let pidAlive = true;
    let healthUp = true;

    const execRunner: ServiceExecRunner = async (command, args) => {
      sequence.push(`exec:${command} ${args.join(' ')}`);
      if (command === 'schtasks.exe' && args[0] === '/Query') {
        return {
          exitCode: 0,
          stdout: `TaskName: \\${WINDOWS_TASK_NAME}\r\nStatus: Running\r\n`,
          stderr: '',
        };
      }
      if (command === 'taskkill.exe') {
        pidAlive = false;
        healthUp = false;
        return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
      }
      if (command === 'schtasks.exe' && args[0] === '/End') {
        // /End often returns non-zero when task already exited after taskkill
        return { exitCode: 1, stdout: '', stderr: 'not running' };
      }
      if (command === 'schtasks.exe' && args[0] === '/Run') {
        healthUp = true;
        return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      sequence.push(`fetch:${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/system/shutdown')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (!healthUp) {
        throw new Error('ECONNREFUSED');
      }
      return new Response(
        JSON.stringify({ ok: true, version: '0.10.0', pid: pidAlive ? 4321 : 5432 }),
        { status: 200 },
      );
    };

    const res = await restartBatesRuntime({
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      ifRunning: true,
      execRunner,
      fetchFn,
      isPidAliveFn: () => pidAlive,
      loadAuthTokenFn: async () => 'secret-token',
      readRuntimeFn: async () => null,
      sleepFn: async () => undefined,
    });

    expect(res.restarted).toBe(true);
    expect(res.strategy).toBe('service');
    expect(res.healthy).toBe(true);
    expect(res.pid).toBe(5432);

    const taskkillIdx = sequence.findIndex((s) =>
      s.startsWith('exec:taskkill.exe /PID 4321 /T /F'),
    );
    const endIdx = sequence.findIndex((s) =>
      s.startsWith(`exec:schtasks.exe /End /TN ${WINDOWS_TASK_NAME}`),
    );
    const runIdx = sequence.findIndex((s) =>
      s.startsWith(`exec:schtasks.exe /Run /TN ${WINDOWS_TASK_NAME}`),
    );
    expect(taskkillIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(taskkillIdx);
    expect(runIdx).toBeGreaterThan(endIdx);
  });

  it('restarts standalone server: reads runtime JSON, sends graceful shutdown or SIGTERM->SIGKILL, and spawns with new staticDir', async () => {
    const homeDir = await makeTempHome();
    const repoDir = await makeTempHome('bates-repo-');
    const freshCliEntry = path.join(repoDir, 'packages', 'cli', 'dist', 'index.js');
    const freshStaticDir = path.join(repoDir, 'packages', 'web', 'dist-web');
    await fs.mkdir(path.dirname(freshCliEntry), { recursive: true });
    await fs.mkdir(freshStaticDir, { recursive: true });
    await fs.writeFile(freshCliEntry, '// cli entry', 'utf8');

    const runtimePath = path.join(homeDir, '.bates', 'server-runtime.json');
    await fs.mkdir(path.dirname(runtimePath), { recursive: true });
    const runtimeRecord: ServerRuntimeRecord = {
      pid: 7777,
      host: '127.0.0.1',
      port: 8890,
      db_path: path.join(repoDir, '.bates', 'bates.db'),
      artifacts_dir: path.join(repoDir, '.bates', 'artifacts'),
      static_dir: '/old/stale/dist-web',
      cli_entry_path: freshCliEntry,
      version: '0.9.0',
      ui_build_id: 'old-build',
      started_at: '2026-12-15T00:00:00.000Z',
    };
    await fs.writeFile(runtimePath, JSON.stringify(runtimeRecord), 'utf8');

    const tokenPath = path.join(homeDir, '.bates', 'auth-token');
    await fs.writeFile(tokenPath, 'abc123token\n', 'utf8');

    let serverPhase: 'old' | 'down' | 'new' = 'old';
    let oldPidAlive = true;
    const shutdownHeaders: Array<string | null> = [];
    const killSignals: Array<{ pid: number; signal: NodeJS.Signals | number | undefined }> = [];

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/system/shutdown')) {
        const headers = new Headers(init?.headers);
        shutdownHeaders.push(headers.get('authorization'));
        // Simulate stubborn process that ignores HTTP shutdown and SIGTERM until SIGKILL
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (serverPhase === 'down') {
        throw new Error('ECONNREFUSED');
      }
      if (serverPhase === 'old') {
        return new Response(
          JSON.stringify({ ok: true, version: '0.9.0', pid: 7777, ui_build_id: 'old-build' }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, version: '0.10.0', pid: 8888, ui_build_id: 'new-build' }),
        { status: 200 },
      );
    };

    const killPidFn = (pid: number, signal?: NodeJS.Signals | number): void => {
      killSignals.push({ pid, signal });
      if (signal === 'SIGKILL') {
        oldPidAlive = false;
        serverPhase = 'down';
      }
    };

    const spawnCalls: Array<{
      cmd: string;
      args: string[];
      detached: boolean | undefined;
      windowsHide: boolean | undefined;
      unrefCalled: boolean;
    }> = [];
    const spawnFn = (
      cmd: string,
      args: string[],
      spawnOptions: { detached?: boolean | undefined; windowsHide?: boolean | undefined },
    ) => {
      const record = {
        cmd,
        args,
        detached: spawnOptions.detached,
        windowsHide: spawnOptions.windowsHide,
        unrefCalled: false,
      };
      spawnCalls.push(record);
      serverPhase = 'new';
      return {
        pid: 8888,
        unref: () => {
          record.unrefCalled = true;
        },
        on: () => undefined,
      };
    };

    const res = await restartBatesRuntime({
      platform: 'linux',
      homeDir,
      cwd: repoDir,
      cliEntryPath: freshCliEntry,
      nodeExecPath: '/usr/local/bin/node',
      ifRunning: true,
      fetchFn,
      isPidAliveFn: (pid) => (pid === 7777 ? oldPidAlive : false),
      killPidFn,
      spawnFn,
      sleepFn: async () => undefined,
    });

    expect(shutdownHeaders).toEqual(['Bearer abc123token']);
    expect(killSignals).toEqual([
      { pid: 7777, signal: 'SIGTERM' },
      { pid: 7777, signal: 'SIGKILL' },
    ]);
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toEqual({
      cmd: '/usr/local/bin/node',
      args: [
        freshCliEntry,
        'serve',
        '--port',
        '8890',
        '--host',
        '127.0.0.1',
        '--db',
        runtimeRecord.db_path!,
        '--artifacts',
        runtimeRecord.artifacts_dir!,
        '--static-dir',
        freshStaticDir,
      ],
      detached: true,
      windowsHide: true,
      unrefCalled: true,
    });
    expect(res).toEqual({
      restarted: true,
      strategy: 'standalone',
      platform: 'linux',
      installed: false,
      healthy: true,
      healthUrl: 'http://127.0.0.1:8890/api/health',
      host: '127.0.0.1',
      port: 8890,
      previous_pid: 7777,
      pid: 8888,
      version: '0.10.0',
      ui_build_id: 'new-build',
      warnings: [],
    });
  });

  it('supports runServiceCommand restart --if-running --json as a clean no-op when nothing is running', async () => {
    const homeDir = await makeTempHome();
    const out: string[] = [];
    const err: string[] = [];

    const code = await runServiceCommand(['restart', '--if-running', '--json'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      readRuntimeFn: async () => null,
      sleepFn: async () => undefined,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });

    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out.join('\n')) as RestartRuntimeResult;
    expect(parsed).toEqual({
      restarted: false,
      strategy: 'none',
      platform: 'darwin',
      installed: false,
      healthy: false,
      healthUrl: 'http://127.0.0.1:8767/api/health',
      host: '127.0.0.1',
      port: 8767,
      warnings: [],
    });

    const helpOut: string[] = [];
    const helpCode = await runServiceCommand(['--help'], {
      stdout: (line) => helpOut.push(line),
    });
    expect(helpCode).toBe(0);
    expect(helpOut.join('\n')).toContain('restart');
    expect(helpOut.join('\n')).toContain('--if-running');

    // Text mode output when not running
    const textNoopOut: string[] = [];
    const textNoopCode = await runServiceCommand(['restart', '--if-running'], {
      platform: 'darwin',
      homeDir,
      cwd: homeDir,
      uid: 501,
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
      readRuntimeFn: async () => null,
      sleepFn: async () => undefined,
      stdout: (line) => textNoopOut.push(line),
    });
    expect(textNoopCode).toBe(0);
    expect(textNoopOut.join('\n')).toContain('Bates server is not running (darwin); no restart needed.');
  });

  it('reads BATES_RUNTIME_FILE, uses BATES_TOKEN for shutdown, falls back to runtime.static_dir, and prints text mode summary', async () => {
    const homeDir = await makeTempHome();
    const customRuntimeFile = path.join(homeDir, 'custom-runtime.json');
    await fs.writeFile(
      customRuntimeFile,
      JSON.stringify({
        pid: 6161,
        host: '127.0.0.1',
        port: 8911,
        db_path: path.join(homeDir, 'proj.db'),
        artifacts_dir: path.join(homeDir, 'artifacts'),
        static_dir: path.join(homeDir, 'fallback-dist-web'),
        cli_entry_path: path.join(homeDir, 'dist', 'index.js'),
        version: '0.9.0',
        started_at: '2026-12-15T00:00:00.000Z',
      }),
      'utf8',
    );

    let phase: 'old' | 'down' | 'new' = 'old';
    let alive = true;
    const authHeaders: Array<string | null> = [];
    const spawnArgsSeen: string[][] = [];

    const out: string[] = [];
    const code = await runServiceCommand(['restart'], {
      platform: 'linux',
      homeDir,
      cwd: homeDir,
      env: {
        BATES_RUNTIME_FILE: customRuntimeFile,
        BATES_TOKEN: 'env-bearer-token',
      },
      cliEntryPath: path.join(homeDir, 'nonexistent-dir', 'index.js'),
      nodeExecPath: '/usr/bin/node',
      fetchFn: async (input, init) => {
        const url = String(input);
        if (url === 'http://127.0.0.1:8911/api/system/shutdown') {
          authHeaders.push(new Headers(init?.headers).get('authorization'));
          alive = false;
          phase = 'down';
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (phase === 'down') {
          throw new Error('ECONNREFUSED');
        }
        if (phase === 'old') {
          return new Response(JSON.stringify({ ok: true, pid: 6161, version: '0.9.0' }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ ok: true, pid: 6262, version: '0.10.0' }), {
          status: 200,
        });
      },
      isPidAliveFn: (pid) => (pid === 6161 ? alive : false),
      killPidFn: () => {
        throw new Error('should not kill when graceful /api/system/shutdown exited PID');
      },
      spawnFn: (_cmd, args) => {
        spawnArgsSeen.push(args);
        phase = 'new';
        return { pid: 6262, unref: () => undefined, on: () => undefined };
      },
      sleepFn: async () => undefined,
      stdout: (line) => out.push(line),
    });

    expect(code).toBe(0);
    expect(authHeaders).toEqual(['Bearer env-bearer-token']);
    expect(spawnArgsSeen[0]).toContain(path.join(homeDir, 'fallback-dist-web'));
    const text = out.join('\n');
    expect(text).toContain('Restarted Bates standalone server (linux)');
    expect(text).toContain('url: http://127.0.0.1:8911');
    expect(text).toContain('healthy: yes');
    expect(text).toContain('pid: 6262');
    expect(text).toContain('version: v0.10.0');
  });

  it('performs real subprocess live restart: writes runtime file, shuts down cleanly, spawns replacement with new ui_build_id, and cleans up on shutdown', async () => {
    const cliEntryPath = path.resolve(import.meta.dirname, '..', 'dist', 'index.js');
    expect(fsSync.existsSync(cliEntryPath)).toBe(true);

    const getFreePort = async (): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (!addr || typeof addr === 'string') {
            srv.close(() => reject(new Error('Expected TCP AddressInfo')));
            return;
          }
          const freePort = addr.port;
          srv.close((err) => {
            if (err) reject(err);
            else resolve(freePort);
          });
        });
      });

    const tmpHome = await makeTempHome('bates-live-restart-');
    const workDir = path.join(tmpHome, 'repo');
    const dbPath = path.join(workDir, '.bates', 'bates.db');
    const artifactsDir = path.join(workDir, '.bates', 'artifacts');
    const staticDir = path.join(workDir, 'dist-web');
    const runtimeFile = path.join(tmpHome, 'server-runtime.json');
    const projectsFile = path.join(tmpHome, 'projects.json');
    const authTokenDir = path.join(tmpHome, '.bates');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>Bates Live Restart v1</body></html>',
      'utf8',
    );

    const port = await getFreePort();
    const healthUrl = `http://127.0.0.1:${String(port)}/api/health`;
    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      BATES_RUNTIME_FILE: runtimeFile,
      BATES_PROJECTS_FILE: projectsFile,
      BATES_AUTH_TOKEN_DIR: authTokenDir,
      BATES_NO_UPDATE_CHECK: '1',
      BATES_NO_AUTO_UI: '1',
      BATES_TOKEN: 'test-restart-token',
    };

    const child = spawn(
      process.execPath,
      [
        cliEntryPath,
        'serve',
        '--port',
        String(port),
        '--host',
        '127.0.0.1',
        '--db',
        dbPath,
        '--artifacts',
        artifactsDir,
        '--static-dir',
        staticDir,
        '--quiet',
      ],
      {
        cwd: workDir,
        env: isolatedEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let childStderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      childStderr += chunk.toString('utf8');
    });

    const firstPid = child.pid;
    expect(typeof firstPid).toBe('number');

    let replacementPid: number | undefined;
    try {
      let health1: { ok?: boolean; pid?: number; ui_build_id?: string } | null = null;
      let runtime1: Awaited<ReturnType<typeof readServerRuntime>> = null;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(
            `Initial serve process exited early (${String(child.exitCode)}): ${childStderr}`,
          );
        }
        try {
          const res = await fetch(healthUrl);
          if (res.status === 200) {
            health1 = (await res.json()) as { ok?: boolean; pid?: number; ui_build_id?: string };
            runtime1 = await readServerRuntime(runtimeFile);
            if (runtime1 !== null) {
              break;
            }
          }
        } catch {
          // Server still starting
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(health1).not.toBeNull();
      expect(health1?.ok).toBe(true);
      expect(health1?.pid).toBe(firstPid);
      expect(typeof health1?.ui_build_id).toBe('string');
      expect(health1?.ui_build_id?.length).toBeGreaterThan(0);

      expect(runtime1).toMatchObject({
        pid: firstPid,
        host: '127.0.0.1',
        port,
        db_path: dbPath,
        artifacts_dir: artifactsDir,
        static_dir: staticDir,
        cli_entry_path: cliEntryPath,
        ui_build_id: health1?.ui_build_id,
      });

      // Mutate static bundle to force a new ui_build_id on restart
      await fs.writeFile(
        path.join(staticDir, 'index.html'),
        '<!doctype html><html><body>Bates Live Restart v2</body></html>',
        'utf8',
      );

      const restartRes = await restartBatesRuntime({
        ifRunning: true,
        host: '127.0.0.1',
        port,
        cliEntryPath,
        staticDir,
        env: isolatedEnv,
        homeDir: tmpHome,
        cwd: workDir,
        platform: process.platform,
      });

      replacementPid = restartRes.pid;
      expect(restartRes.restarted).toBe(true);
      expect(restartRes.strategy).toBe('standalone');
      expect(restartRes.healthy).toBe(true);
      expect(restartRes.previous_pid).toBe(firstPid);
      expect(typeof restartRes.pid).toBe('number');
      expect(restartRes.pid).not.toBe(firstPid);

      const health2Res = await fetch(healthUrl);
      expect(health2Res.status).toBe(200);
      const health2 = (await health2Res.json()) as {
        ok?: boolean;
        pid?: number;
        ui_build_id?: string;
      };
      expect(health2.ok).toBe(true);
      expect(health2.pid).toBe(restartRes.pid);
      expect(typeof health2.ui_build_id).toBe('string');
      expect(health2.ui_build_id).not.toBe(health1?.ui_build_id);

      const runtime2 = await readServerRuntime(runtimeFile);
      expect(runtime2?.pid).toBe(restartRes.pid);
      expect(runtime2?.ui_build_id).toBe(health2.ui_build_id);

      const indexRes = await fetch(`http://127.0.0.1:${String(port)}/`);
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toContain('Bates Live Restart v2');
    } finally {
      if (replacementPid !== undefined) {
        try {
          await fetch(`http://127.0.0.1:${String(port)}/api/system/shutdown`, {
            method: 'POST',
            headers: { Authorization: 'Bearer test-restart-token' },
          });
        } catch {
          // Ignore if already stopped
        }
        const exitDeadline = Date.now() + 4000;
        while (Date.now() < exitDeadline && isProcessAlive(replacementPid)) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (isProcessAlive(replacementPid)) {
          try {
            process.kill(replacementPid, 'SIGKILL');
          } catch {
            // Ignore ESRCH
          }
        }
        expect(await readServerRuntime(runtimeFile)).toBeNull();
      }
      if (firstPid !== undefined && isProcessAlive(firstPid)) {
        try {
          process.kill(firstPid, 'SIGKILL');
        } catch {
          // Ignore ESRCH
        }
      }
    }
  }, 15_000);

  it('parses netstat and lsof listening PIDs and handles command errors cleanly', async () => {
    const netstatOut = [
      'Active Connections',
      '',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:8767           0.0.0.0:0              LISTENING       0',
      '  TCP    127.0.0.1:8767         0.0.0.0:0              LISTENING       4120',
      '  TCP    [::1]:8767             [::]:0                 listening       4120',
      '  TCP    [::]:8767              [::]:0                 LISTENING       5508',
      '  TCP    127.0.0.1:87670        0.0.0.0:0              LISTENING       9999',
      '  TCP    127.0.0.1:8767         127.0.0.1:50123        ESTABLISHED     6111',
      '  TCP    fe80::8767             [::]:0                 LISTENING       7222',
      '  UDP    127.0.0.1:8767         *:*                                    8333',
      '',
    ].join('\r\n');
    expect(parseWindowsNetstatListeningPids(netstatOut, 8767)).toEqual([4120, 5508]);
    expect(parseWindowsNetstatListeningPids(netstatOut, 0)).toEqual([]);

    expect(parsePosixLsofPids('  1234 \n0\n-5\nabc\n1234\n5678\n')).toEqual([1234, 5678]);

    const winCalls: Array<{ cmd: string; args: string[] }> = [];
    expect(
      await findListeningPidsByPort(
        'win32',
        8767,
        async (cmd, args) => {
          winCalls.push({ cmd, args });
          return { exitCode: 0, stdout: netstatOut, stderr: '' };
        },
        '.',
      ),
    ).toEqual([4120, 5508]);
    expect(winCalls).toEqual([{ cmd: 'netstat.exe', args: ['-ano', '-p', 'TCP'] }]);

    const posixCalls: Array<{ cmd: string; args: string[] }> = [];
    expect(
      await findListeningPidsByPort(
        'darwin',
        8767,
        async (cmd, args) => {
          posixCalls.push({ cmd, args });
          return { exitCode: 0, stdout: '2345\n', stderr: '' };
        },
        '.',
      ),
    ).toEqual([2345]);
    expect(posixCalls).toEqual([
      { cmd: 'lsof', args: ['-nP', '-iTCP:8767', '-sTCP:LISTEN', '-t'] },
    ]);

    expect(
      await findListeningPidsByPort(
        'linux',
        8767,
        async () => {
          throw new Error('ENOENT');
        },
        '.',
      ),
    ).toEqual([]);
  });

  it('discovers legacy win32 pre-v0.10.1 server PID via netstat when health has no pid and restarts via schtasks', async () => {
    const homeDir = await makeTempHome();
    const paths = resolveServicePaths({ platform: 'win32', homeDir });
    await fs.mkdir(path.dirname(paths.unitPath), { recursive: true });
    await fs.writeFile(paths.unitPath, '<Task/>', 'utf8');

    const sequence: string[] = [];
    let phase: 'legacy-old' | 'down' | 'new' = 'legacy-old';

    const execRunner: ServiceExecRunner = async (command, args) => {
      sequence.push(`${command} ${args.join(' ')}`);
      if (command === 'schtasks.exe' && args[0] === '/Query') {
        return {
          exitCode: 0,
          stdout: `TaskName: \\${WINDOWS_TASK_NAME}\r\nStatus: Ready\r\n`,
          stderr: '',
        };
      }
      if (command === 'netstat.exe') {
        return {
          exitCode: 0,
          stdout: '  TCP    127.0.0.1:8767         0.0.0.0:0              LISTENING       9876\r\n',
          stderr: '',
        };
      }
      if (command === 'taskkill.exe' && args[1] === '9876') {
        phase = 'down';
        return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
      }
      if (command === 'schtasks.exe' && args[0] === '/End') {
        return { exitCode: 1, stdout: '', stderr: 'not running' };
      }
      if (command === 'schtasks.exe' && args[0] === '/Run') {
        phase = 'new';
        return { exitCode: 0, stdout: 'SUCCESS', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/system/shutdown')) {
        return new Response('Not Found', { status: 404 });
      }
      if (phase === 'down') {
        throw new Error('ECONNREFUSED');
      }
      if (phase === 'legacy-old') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, version: '0.10.2-dev', pid: 12345 }), {
        status: 200,
      });
    };

    const res = await restartBatesRuntime({
      platform: 'win32',
      homeDir,
      cwd: homeDir,
      ifRunning: true,
      expectedVersion: '0.10.2-dev',
      execRunner,
      fetchFn,
      loadAuthTokenFn: async () => 'secret-token',
      readRuntimeFn: async () => null,
      sleepFn: async () => undefined,
    });

    expect(res.restarted).toBe(true);
    expect(res.strategy).toBe('service');
    expect(res.healthy).toBe(true);
    expect(res.version).toBe('0.10.2-dev');
    expect(res.pid).toBe(12345);
    expect(res.error).toBeUndefined();
    expect(sequence).toContain('netstat.exe -ano -p TCP');
    expect(sequence).toContain('taskkill.exe /PID 9876 /T /F');
    const taskkillIdx = sequence.indexOf('taskkill.exe /PID 9876 /T /F');
    const runIdx = sequence.indexOf(`schtasks.exe /Run /TN ${WINDOWS_TASK_NAME}`);
    expect(taskkillIdx).toBeGreaterThan(-1);
    expect(runIdx).toBeGreaterThan(taskkillIdx);
  });

  it('fails closed when previous server does not stop, when expected version mismatches, or when PID stays identical', async () => {
    // 1. Old win32 server refuses to stop -> does NOT invoke schtasks /Run and exits 1 with JSON
    const winHome = await makeTempHome();
    const winPaths = resolveServicePaths({ platform: 'win32', homeDir: winHome });
    await fs.mkdir(path.dirname(winPaths.unitPath), { recursive: true });
    await fs.writeFile(winPaths.unitPath, '<Task/>', 'utf8');

    const winCalls: string[] = [];
    const stuckOut: string[] = [];
    const stuckErr: string[] = [];
    const stuckCode = await runServiceCommand(['restart', '--if-running', '--json'], {
      platform: 'win32',
      homeDir: winHome,
      cwd: winHome,
      execRunner: async (cmd, args) => {
        winCalls.push(`${cmd} ${args.join(' ')}`);
        if (cmd === 'schtasks.exe' && args[0] === '/Query') {
          return { exitCode: 0, stdout: 'Status: Running\r\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      fetchFn: async () =>
        new Response(JSON.stringify({ ok: true, version: '0.10.0', pid: 4444 }), { status: 200 }),
      isPidAliveFn: () => true,
      killPidFn: () => undefined,
      findListeningPidsFn: () => [4444],
      loadAuthTokenFn: async () => null,
      readRuntimeFn: async () => null,
      sleepFn: async () => undefined,
      stdout: (line) => stuckOut.push(line),
      stderr: (line) => stuckErr.push(line),
    });

    expect(stuckCode).toBe(1);
    expect(stuckErr).toEqual([]);
    expect(winCalls.some((c) => c.includes('/Run'))).toBe(false);
    const stuckParsed = JSON.parse(stuckOut.join('\n')) as RestartRuntimeResult;
    expect(stuckParsed.restarted).toBe(false);
    expect(stuckParsed.healthy).toBe(true);
    expect(stuckParsed.previous_version).toBe('0.10.0');
    expect(stuckParsed.previous_pid).toBe(4444);
    expect(stuckParsed.error).toContain('did not stop');

    // 2. Standalone fails closed before spawning when old server refuses to stop
    const standaloneHome = await makeTempHome();
    const spawnFn = vi.fn();
    const standaloneStuck = await restartBatesRuntime({
      platform: 'linux',
      homeDir: standaloneHome,
      cwd: standaloneHome,
      fetchFn: async () =>
        new Response(JSON.stringify({ ok: true, version: '0.9.0' }), { status: 200 }),
      findListeningPidsFn: () => [],
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
      spawnFn,
      sleepFn: async () => undefined,
    });
    expect(standaloneStuck.restarted).toBe(false);
    expect(standaloneStuck.error).toContain('did not stop');
    expect(spawnFn).not.toHaveBeenCalled();

    // 3. Version mismatch after restart fails closed and suggests b8s service install
    const mismatchHome = await makeTempHome();
    const mismatchPaths = resolveServicePaths({ platform: 'darwin', homeDir: mismatchHome });
    await fs.mkdir(path.dirname(mismatchPaths.unitPath), { recursive: true });
    await fs.writeFile(mismatchPaths.unitPath, '<plist/>', 'utf8');

    let mismatchPhase = 'old';
    const mismatchOut: string[] = [];
    const mismatchCode = await runServiceCommand(
      ['restart', '--expected-version', 'v0.10.2', '--json'],
      {
        platform: 'darwin',
        homeDir: mismatchHome,
        cwd: mismatchHome,
        uid: 501,
        execRunner: async (_cmd, args) => {
          if (args[0] === 'kickstart') {
            mismatchPhase = 'new';
          }
          return { exitCode: 0, stdout: '', stderr: '' };
        },
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              ok: true,
              version: '0.10.0',
              pid: mismatchPhase === 'old' ? 1001 : 1002,
            }),
            { status: 200 },
          ),
        readRuntimeFn: async () => null,
        loadAuthTokenFn: async () => null,
        sleepFn: async () => undefined,
        stdout: (line) => mismatchOut.push(line),
      },
    );
    expect(mismatchCode).toBe(1);
    const mismatchParsed = JSON.parse(mismatchOut.join('\n')) as RestartRuntimeResult;
    expect(mismatchParsed.restarted).toBe(false);
    expect(mismatchParsed.error).toContain('is still serving v0.10.0 instead of expected v0.10.2');
    expect(mismatchParsed.error).toContain('b8s service install');

    // 4. Same PID after restart fails closed
    const samePidRes = await restartBatesRuntime({
      platform: 'darwin',
      homeDir: mismatchHome,
      cwd: mismatchHome,
      uid: 501,
      expectedVersion: 'v0.10.2',
      execRunner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      fetchFn: async () =>
        new Response(JSON.stringify({ ok: true, version: '0.10.2', pid: 7007 }), { status: 200 }),
      readRuntimeFn: async () => null,
      loadAuthTokenFn: async () => null,
      sleepFn: async () => undefined,
    });
    expect(samePidRes.restarted).toBe(false);
    expect(samePidRes.error).toContain('still running old PID 7007');
  });

  it('includes version and pid in service status text and JSON output when healthy', async () => {
    const homeDir = await makeTempHome();
    const statusTextOut: string[] = [];
    const statusJsonOut: string[] = [];

    const execRunner: ServiceExecRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: '',
    });
    const fetchFn: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true, version: '0.10.2-dev', pid: 12345 }), {
        status: 200,
      });

    expect(
      await runServiceCommand(['status'], {
        platform: 'linux',
        homeDir,
        cwd: homeDir,
        execRunner,
        fetchFn,
        stdout: (line) => statusTextOut.push(line),
      }),
    ).toBe(0);
    expect(statusTextOut.join('\n')).toContain(
      'healthy: yes (http://127.0.0.1:8767/api/health, v0.10.2-dev, pid 12345)',
    );

    expect(
      await runServiceCommand(['status', '--json'], {
        platform: 'linux',
        homeDir,
        cwd: homeDir,
        execRunner,
        fetchFn,
        stdout: (line) => statusJsonOut.push(line),
      }),
    ).toBe(0);
    const parsed = JSON.parse(statusJsonOut.join('\n')) as ServiceStatusReport;
    expect(parsed.version).toBe('0.10.2-dev');
    expect(parsed.pid).toBe(12345);
  });
});
