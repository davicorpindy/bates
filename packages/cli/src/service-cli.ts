import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  readBatesEnv,
  resolveLegacyBureauhausStateDir,
  warnLegacyMigrationOnce,
} from '@bates/core';
import {
  isProcessAlive,
  readServerRuntime,
  resolveServerRuntimePath,
} from './server-runtime.js';
import {
  discoverTailscaleStatus,
  resolveTailscaleServeNetworkOptions,
  type TailscaleStatusInfo,
  type TailscaleStatusProvider,
} from './tailscale.js';

export const MACOS_SERVICE_LABEL = 'com.bates.server';
export const LINUX_SERVICE_UNIT = 'bates.service';
export const WINDOWS_TASK_NAME = 'BatesServer';
export const WINDOWS_TASK_XML = 'bates-task.xml';
export const WINDOWS_LAUNCHER_NAME = 'bates-launch.vbs';

export const LEGACY_MACOS_SERVICE_LABEL = 'com.bureauhaus.server';
export const LEGACY_LINUX_SERVICE_UNIT = 'bureauhaus.service';
export const LEGACY_WINDOWS_TASK_NAME = 'BureauhausServer';
export const LEGACY_WINDOWS_TASK_XML = 'bureauhaus-task.xml';

const DEFAULT_SERVER_HOST = '127.0.0.1';
const DEFAULT_SERVER_PORT = 8767;
const HEALTH_PROBE_TIMEOUT_MS = 300;
const SHUTDOWN_HTTP_TIMEOUT_MS = 1000;
const SHUTDOWN_GRACE_POLL_MS = 1000;
const SIGTERM_POLL_MS = 2000;
const HEALTH_DOWN_POLL_MS = 2500;
const HEALTH_UP_POLL_MS = 5000;
const POLL_INTERVAL_MS = 100;
const DEFAULT_PATH_ENV = '/usr/local/bin:/usr/bin:/bin';

export type SupportedServicePlatform = 'darwin' | 'linux' | 'win32';

export interface ServicePaths {
  unitPath: string;
  launcherPath?: string | undefined;
  logPath: string;
  errLogPath: string;
  stateDir: string;
}

export interface ResolveServicePathsOptions {
  platform?: NodeJS.Platform | string | undefined;
  homeDir?: string | undefined;
}

export interface RenderLaunchdPlistOptions {
  cliEntryPath: string;
  nodeExecPath: string;
  port: number;
  host: string;
  dbPath: string;
  artifactsDir: string;
  staticDir?: string | undefined;
  tailscale?: boolean | undefined;
  logPath: string;
  errLogPath: string;
  pathEnv?: string | undefined;
  workingDirectory?: string | undefined;
}

export interface RenderSystemdUnitOptions {
  cliEntryPath: string;
  nodeExecPath: string;
  port: number;
  host: string;
  dbPath: string;
  artifactsDir: string;
  staticDir?: string | undefined;
  tailscale?: boolean | undefined;
  logPath: string;
  pathEnv?: string | undefined;
  workingDirectory?: string | undefined;
}

export interface RenderWindowsLauncherOptions {
  cliEntryPath: string;
  nodeExecPath: string;
  port: number;
  host: string;
  dbPath: string;
  artifactsDir: string;
  staticDir?: string | undefined;
  tailscale?: boolean | undefined;
  logPath: string;
  errLogPath: string;
  workingDirectory?: string | undefined;
}

export interface RenderWindowsTaskXmlOptions {
  launcherPath: string;
  workingDirectory?: string | undefined;
  description?: string | undefined;
  userId?: string | undefined;
}

export type WindowsUserInfoFn = () => { username: string };

export interface ServiceExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type ServiceExecRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string | undefined; env?: NodeJS.ProcessEnv | undefined },
) => Promise<ServiceExecResult>;

export interface ServerRuntimeRecord {
  pid: number;
  host?: string | undefined;
  port?: number | undefined;
  db_path?: string | undefined;
  artifacts_dir?: string | undefined;
  static_dir?: string | undefined;
  cli_entry_path?: string | undefined;
  version?: string | undefined;
  ui_build_id?: string | undefined;
  started_at?: string | undefined;
}

export interface HealthProbeResult {
  healthy: boolean;
  version?: string | undefined;
  pid?: number | undefined;
  ui_build_id?: string | undefined;
}

export type RestartStrategy = 'service' | 'standalone' | 'none';

export interface RestartRuntimeResult {
  restarted: boolean;
  strategy: RestartStrategy;
  platform: SupportedServicePlatform;
  installed: boolean;
  healthy: boolean;
  healthUrl: string;
  host: string;
  port: number;
  previous_pid?: number | undefined;
  previous_version?: string | undefined;
  pid?: number | undefined;
  version?: string | undefined;
  ui_build_id?: string | undefined;
  error?: string | undefined;
  warnings: string[];
}

export interface SpawnedProcessLike {
  pid?: number | undefined;
  unref?: (() => unknown) | undefined;
  on?: ((event: 'error', listener: (err: Error) => void) => unknown) | undefined;
}

export type RestartSpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => SpawnedProcessLike;

export interface RestartRuntimeOptions {
  execRunner?: ServiceExecRunner | undefined;
  fetchFn?: typeof fetch | undefined;
  spawnFn?: RestartSpawnFn | undefined;
  isPidAliveFn?: ((pid: number) => boolean) | undefined;
  killPidFn?: ((pid: number, signal?: NodeJS.Signals | number) => void) | undefined;
  findListeningPidsFn?: ((port: number) => Promise<number[]> | number[]) | undefined;
  readRuntimeFn?:
    | (() => Promise<ServerRuntimeRecord | null> | ServerRuntimeRecord | null)
    | undefined;
  loadAuthTokenFn?: (() => Promise<string | null> | string | null) | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  platform?: NodeJS.Platform | string | undefined;
  homeDir?: string | undefined;
  uid?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  cliEntryPath?: string | undefined;
  nodeExecPath?: string | undefined;
  staticDir?: string | undefined;
  cwd?: string | undefined;
  port?: number | undefined;
  host?: string | undefined;
  ifRunning?: boolean | undefined;
  expectedVersion?: string | undefined;
}

export interface ServiceCliOptions {
  cwd?: string | undefined;
  stdout?: ((line: string) => void) | undefined;
  stderr?: ((line: string) => void) | undefined;
  platform?: NodeJS.Platform | string | undefined;
  homeDir?: string | undefined;
  uid?: number | undefined;
  userId?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  userInfoFn?: WindowsUserInfoFn | undefined;
  cliEntryPath?: string | undefined;
  nodeExecPath?: string | undefined;
  staticDir?: string | undefined;
  pathEnv?: string | undefined;
  execRunner?: ServiceExecRunner | undefined;
  fetchFn?: typeof fetch | undefined;
  spawnFn?: RestartSpawnFn | undefined;
  isPidAliveFn?: ((pid: number) => boolean) | undefined;
  killPidFn?: ((pid: number, signal?: NodeJS.Signals | number) => void) | undefined;
  findListeningPidsFn?: ((port: number) => Promise<number[]> | number[]) | undefined;
  readRuntimeFn?:
    | (() => Promise<ServerRuntimeRecord | null> | ServerRuntimeRecord | null)
    | undefined;
  loadAuthTokenFn?: (() => Promise<string | null> | string | null) | undefined;
  sleepFn?: ((ms: number) => Promise<void>) | undefined;
  tailscaleDiscover?: TailscaleStatusProvider | undefined;
}

export interface LegacyServiceDetection {
  detected: boolean;
  label?: string | undefined;
  detail?: string | undefined;
  teardownCommand?: string | undefined;
}

export interface ServiceStatusReport {
  platform: SupportedServicePlatform;
  unitPath: string;
  installed: boolean;
  loaded: boolean;
  healthy: boolean;
  healthUrl: string;
  version?: string | undefined;
  pid?: number | undefined;
  logPath: string;
  legacy_service?: LegacyServiceDetection | undefined;
}

const SERVICE_HELP = [
  'Usage: bates (or b8s) service <subcommand> [options]',
  '',
  'Subcommands:',
  '  install    Install and start the Bates background OS service',
  '  uninstall  Stop, disable, and remove the Bates OS service',
  '  status     Check service installation, manager state, and /api/health',
  '  restart    Restart the Bates OS service or running standalone server',
  '',
  'Install options:',
  `  --port <n>          HTTP server port (default: ${String(DEFAULT_SERVER_PORT)})`,
  `  --host <host>       HTTP bind host (default: ${DEFAULT_SERVER_HOST})`,
  '  --db <path>         SQLite DB path (default: ~/.bates/bates.db)',
  '  --artifacts <path>  Artifacts directory (default: ~/.bates/artifacts)',
  '  --static-dir <path> Static web UI directory passed to serve',
  '  --tailscale         Auto-configure Tailscale bind, allowed hosts & auth',
  '  --dry-run           Print target path and rendered service definition only',
  '',
  'Uninstall options:',
  '  --dry-run           Print actions without modifying disk or service manager',
  '',
  'Status options:',
  '  --json              Emit machine-readable status JSON',
  `  --port <n>          Port to probe on 127.0.0.1 (default: ${String(DEFAULT_SERVER_PORT)})`,
  '',
  'Restart options:',
  '  --if-running            Only restart if the service or standalone server is currently running',
  `  --port <n>              HTTP server port (default: runtime port or ${String(DEFAULT_SERVER_PORT)})`,
  `  --host <host>           HTTP bind host (default: runtime host or ${DEFAULT_SERVER_HOST})`,
  '  --expected-version <v>  Fail if restarted server reports a different version',
  '  --json                  Emit machine-readable restart JSON',
].join('\n');

function assertSupportedPlatform(platform: string): SupportedServicePlatform {
  if (platform === 'darwin' || platform === 'linux' || platform === 'win32') {
    return platform;
  }
  throw new Error(
    `Unsupported platform "${platform}" for Bates OS service (supported: darwin, linux, win32)`,
  );
}

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:(?:[\\/]|$)/.test(value) || value.startsWith('\\\\');
}

function getPathApi(platform: SupportedServicePlatform, pathHint: string): typeof path {
  if (platform === 'win32' && (process.platform === 'win32' || isWindowsPath(pathHint))) {
    return path.win32;
  }
  return path;
}

function assertSingleLine(value: string, fieldName: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid ${fieldName}: control characters or newlines are not permitted`);
  }
  return value;
}

function parseServicePort(rawPort: string): number {
  const trimmed = rawPort.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid port "${rawPort}": must be an integer between 1 and 65535`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}": must be between 1 and 65535`);
  }
  return port;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeSystemdSpecifiers(value: string): string {
  return value.replaceAll('%', '%%');
}

function quoteSystemdArg(value: string): string {
  assertSingleLine(value, 'systemd argument');
  const escapedSpecifiers = escapeSystemdSpecifiers(value);
  if (escapedSpecifiers.length > 0 && /^[A-Za-z0-9_./:@=+-]+$/.test(escapedSpecifiers)) {
    return escapedSpecifiers;
  }
  const escapedQuotes = escapedSpecifiers
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('$', '$$');
  return `"${escapedQuotes}"`;
}

function quoteCmdArg(value: string): string {
  assertSingleLine(value, 'Windows command argument');
  if (value.includes('"')) {
    throw new Error('Invalid Windows command argument: double quotes are not permitted');
  }
  if (value.length > 0 && /^[A-Za-z0-9_./:\\=-]+$/.test(value)) {
    return value;
  }
  return `"${value}"`;
}

function escapeVbsString(value: string): string {
  return assertSingleLine(value, 'VBScript string').replaceAll('"', '""');
}

function buildServeArguments(options: {
  nodeExecPath: string;
  cliEntryPath: string;
  port: number;
  host: string;
  dbPath: string;
  artifactsDir: string;
  staticDir?: string | undefined;
  tailscale?: boolean | undefined;
}): string[] {
  const args = [
    options.nodeExecPath,
    options.cliEntryPath,
    'serve',
    '--port',
    String(options.port),
    '--host',
    options.host,
    '--db',
    options.dbPath,
    '--artifacts',
    options.artifactsDir,
  ];
  if (options.staticDir) {
    args.push('--static-dir', options.staticDir);
  }
  if (options.tailscale) {
    args.push('--tailscale');
  }
  return args;
}

/**
 * Resolves OS-specific service unit, log, and state paths for macOS (`launchd`),
 * Linux (`systemd --user`), and Windows (`Task Scheduler`).
 */
export function resolveServicePaths(options: ResolveServicePathsOptions = {}): ServicePaths {
  const platform = assertSupportedPlatform(options.platform ?? process.platform);
  const rawHomeDir = options.homeDir ?? os.homedir();
  if (!rawHomeDir || rawHomeDir.trim().length === 0) {
    throw new Error('Unable to resolve user home directory for Bates service');
  }
  const pathApi = getPathApi(platform, rawHomeDir);
  const homeDir = pathApi.resolve(rawHomeDir);
  const stateDir = pathApi.join(homeDir, '.bates');
  const logDir = pathApi.join(stateDir, 'logs');
  const logPath = pathApi.join(logDir, 'bates.log');
  const errLogPath = pathApi.join(logDir, 'bates.err.log');

  if (platform === 'darwin') {
    return {
      unitPath: pathApi.join(homeDir, 'Library', 'LaunchAgents', `${MACOS_SERVICE_LABEL}.plist`),
      logPath,
      errLogPath,
      stateDir,
    };
  }

  if (platform === 'win32') {
    const serviceDir = pathApi.join(stateDir, 'service');
    return {
      unitPath: pathApi.join(serviceDir, WINDOWS_TASK_XML),
      launcherPath: pathApi.join(serviceDir, WINDOWS_LAUNCHER_NAME),
      logPath,
      errLogPath,
      stateDir,
    };
  }

  return {
    unitPath: pathApi.join(homeDir, '.config', 'systemd', 'user', LINUX_SERVICE_UNIT),
    logPath,
    errLogPath,
    stateDir,
  };
}

/**
 * Renders a macOS `launchd` property list (`.plist`) running `bates serve`.
 */
export function renderLaunchdPlist(options: RenderLaunchdPlistOptions): string {
  const programArguments = buildServeArguments({
    nodeExecPath: options.nodeExecPath,
    cliEntryPath: options.cliEntryPath,
    port: options.port,
    host: options.host,
    dbPath: options.dbPath,
    artifactsDir: options.artifactsDir,
    staticDir: options.staticDir,
    tailscale: options.tailscale,
  });
  const workingDir = options.workingDirectory ?? path.dirname(options.dbPath);
  const pathEnv = options.pathEnv ?? process.env.PATH ?? DEFAULT_PATH_ENV;

  const argLines = programArguments
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(MACOS_SERVICE_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    argLines,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(workingDir)}</string>`,
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(options.logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(options.errLogPath)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>PATH</key>',
    `    <string>${escapeXml(pathEnv)}</string>`,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/**
 * Renders a Linux `systemd --user` service unit running `bates serve`.
 */
export function renderSystemdUnit(options: RenderSystemdUnitOptions): string {
  const programArguments = buildServeArguments({
    nodeExecPath: options.nodeExecPath,
    cliEntryPath: options.cliEntryPath,
    port: options.port,
    host: options.host,
    dbPath: options.dbPath,
    artifactsDir: options.artifactsDir,
    staticDir: options.staticDir,
    tailscale: options.tailscale,
  });
  const workingDir = assertSingleLine(
    options.workingDirectory ?? path.dirname(options.dbPath),
    'WorkingDirectory',
  );
  const logPath = assertSingleLine(options.logPath, 'logPath');
  const pathEnv = assertSingleLine(
    options.pathEnv ?? process.env.PATH ?? DEFAULT_PATH_ENV,
    'PATH',
  );

  const execStart = programArguments.map(quoteSystemdArg).join(' ');

  return [
    '[Unit]',
    'Description=Bates Local Control Plane Server',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${escapeSystemdSpecifiers(workingDir)}`,
    `ExecStart=${execStart}`,
    'Restart=always',
    'RestartSec=2',
    `StandardOutput=append:${escapeSystemdSpecifiers(logPath)}`,
    `StandardError=append:${escapeSystemdSpecifiers(logPath)}`,
    `Environment=${quoteSystemdArg(`PATH=${pathEnv}`)}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/**
 * Renders a hidden VBScript launcher that starts `bates serve` via `WshShell.Run(..., 0, True)`
 * without flashing a console window and redirects stdout/stderr to the service log files.
 */
export function renderWindowsHiddenLauncher(options: RenderWindowsLauncherOptions): string {
  const pathApi = isWindowsPath(options.dbPath) ? path.win32 : path;
  const workingDir = assertSingleLine(
    options.workingDirectory ?? pathApi.dirname(options.dbPath),
    'WorkingDirectory',
  );
  const logPath = assertSingleLine(options.logPath, 'logPath');
  const errLogPath = assertSingleLine(options.errLogPath, 'errLogPath');
  if (logPath.includes('"') || errLogPath.includes('"')) {
    throw new Error('Invalid Windows log path: double quotes are not permitted');
  }

  const programArguments = buildServeArguments({
    nodeExecPath: options.nodeExecPath,
    cliEntryPath: options.cliEntryPath,
    port: options.port,
    host: options.host,
    dbPath: options.dbPath,
    artifactsDir: options.artifactsDir,
    staticDir: options.staticDir,
    tailscale: options.tailscale,
  });
  const serveCommand = programArguments.map(quoteCmdArg).join(' ');
  const cmdLine = `cmd.exe /d /c "${serveCommand} >> "${logPath}" 2>> "${errLogPath}""`;

  return [
    'Option Explicit',
    'Dim shell',
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = "${escapeVbsString(workingDir)}"`,
    `shell.Run "${escapeVbsString(cmdLine)}", 0, True`,
    '',
  ].join('\r\n');
}

/**
 * Resolves the current Windows `DOMAIN\user` identity for Task Scheduler `<UserId>`.
 */
export function resolveWindowsTaskUserId(
  env: NodeJS.ProcessEnv = process.env,
  userInfoFn: WindowsUserInfoFn = os.userInfo,
): string {
  if (env.USERDOMAIN !== undefined) {
    assertSingleLine(env.USERDOMAIN, 'Windows USERDOMAIN');
  }
  if (env.COMPUTERNAME !== undefined) {
    assertSingleLine(env.COMPUTERNAME, 'Windows COMPUTERNAME');
  }
  const domain = (env.USERDOMAIN?.trim() ? env.USERDOMAIN : (env.COMPUTERNAME ?? '')).trim();
  if (domain.length === 0) {
    throw new Error(
      'Unable to resolve Windows domain for Task Scheduler (USERDOMAIN and COMPUTERNAME are empty)',
    );
  }

  let osUsername: string | undefined;
  try {
    osUsername = userInfoFn().username;
  } catch {
    osUsername = undefined;
  }
  if (osUsername !== undefined) {
    assertSingleLine(osUsername, 'Windows username');
  }
  if (env.USERNAME !== undefined) {
    assertSingleLine(env.USERNAME, 'Windows USERNAME');
  }
  const user = (osUsername?.trim() ? osUsername : (env.USERNAME ?? '')).trim();
  if (user.length === 0) {
    throw new Error(
      'Unable to resolve Windows username for Task Scheduler (os.userInfo().username and USERNAME are empty)',
    );
  }

  return `${domain}\\${user}`;
}

/**
 * Renders a Windows Task Scheduler XML definition that launches the hidden VBScript runner at logon.
 */
export function renderWindowsTaskXml(options: RenderWindowsTaskXmlOptions): string {
  const launcherPath = assertSingleLine(options.launcherPath, 'launcherPath');
  if (launcherPath.includes('"')) {
    throw new Error('Invalid Windows launcherPath: double quotes are not permitted');
  }
  const pathApi = isWindowsPath(launcherPath) ? path.win32 : path;
  const workingDir = assertSingleLine(
    options.workingDirectory ?? pathApi.dirname(launcherPath),
    'WorkingDirectory',
  );
  const description = assertSingleLine(
    options.description ?? 'Bates Local Control Plane Server',
    'Description',
  );
  const userId = assertSingleLine(options.userId ?? resolveWindowsTaskUserId(), 'userId').trim();
  if (userId.length === 0) {
    throw new Error('Invalid Windows Task Scheduler userId: value cannot be empty');
  }
  const taskArgs = `//B //Nologo "${launcherPath}"`;

  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>${escapeXml(description)}</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${escapeXml(userId)}</UserId>`,
    '    </LogonTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${escapeXml(userId)}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>true</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '    <RestartOnFailure>',
    '      <Interval>PT1M</Interval>',
    '      <Count>3</Count>',
    '    </RestartOnFailure>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    '      <Command>wscript.exe</Command>',
    `      <Arguments>${escapeXml(taskArgs)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(workingDir)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/**
 * Encodes Windows Task Scheduler XML as UTF-16LE with a leading BOM (`0xFF 0xFE`)
 * and normalized CRLF line endings as required by `schtasks.exe /Create /XML`.
 */
export function encodeWindowsTaskXml(xml: string): Buffer {
  const normalized = xml.replace(/\r\n|\r|\n/g, '\r\n');
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(normalized, 'utf16le')]);
}

const defaultExecRunner: ServiceExecRunner = (command, args, options) => {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd: options?.cwd,
        env: options?.env,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' });
          return;
        }
        const errWithCode = error as NodeJS.ErrnoException & { code?: number | string };
        if (typeof errWithCode.code === 'number') {
          resolve({
            exitCode: errWithCode.code,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
          });
          return;
        }
        reject(error);
      },
    );
  });
};

async function resolveDefaultCliEntryPath(): Promise<string> {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const sameDirEntry = path.join(selfDir, 'index.js');
  try {
    await fs.stat(sameDirEntry);
    return sameDirEntry;
  } catch {
    const distEntry = path.resolve(selfDir, '..', 'dist', 'index.js');
    try {
      await fs.stat(distEntry);
      return distEntry;
    } catch {
      return sameDirEntry;
    }
  }
}

async function writeFileAtomic(targetPath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.tmp-${String(process.pid)}-${crypto.randomUUID()}`);
  await fs.writeFile(
    tmpPath,
    content,
    Buffer.isBuffer(content) ? { mode: 0o644 } : { encoding: 'utf8', mode: 0o644 },
  );
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

function resolveUserUid(explicitUid: number | undefined): number {
  if (explicitUid !== undefined) {
    if (!Number.isInteger(explicitUid) || explicitUid < 0) {
      throw new Error(`Invalid uid "${String(explicitUid)}": must be a non-negative integer`);
    }
    return explicitUid;
  }
  const uid = process.getuid?.();
  if (uid === undefined) {
    throw new Error('Unable to determine numeric user ID (uid) for launchctl');
  }
  return uid;
}

function formatExecError(command: string, args: string[], result: ServiceExecResult): string {
  const detail = result.stderr.trim() || result.stdout.trim() || 'no output';
  return `${command} ${args.join(' ')} failed (exit ${String(result.exitCode)}): ${detail}`;
}

function throwSchtasksError(
  args: string[],
  result: ServiceExecResult,
  stderr: (line: string) => void,
): never {
  if (/access is denied/i.test(`${result.stderr}\n${result.stdout}`)) {
    stderr('Try running PowerShell as Administrator, or report this error.');
  }
  throw new Error(formatExecError('schtasks.exe', args, result));
}

async function probeHealthDetails(
  healthUrl: string,
  fetchFn: typeof fetch,
): Promise<HealthProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, HEALTH_PROBE_TIMEOUT_MS);
  try {
    const response = await fetchFn(healthUrl, { signal: controller.signal });
    if (!response.ok) {
      return { healthy: false };
    }
    try {
      const payload = (await response.json()) as unknown;
      if (payload !== null && typeof payload === 'object') {
        const record = payload as Record<string, unknown>;
        if ('ok' in record && record.ok !== true) {
          return { healthy: false };
        }
        const version =
          typeof record.version === 'string' && record.version.trim().length > 0
            ? record.version.trim()
            : undefined;
        const pid =
          typeof record.pid === 'number' && Number.isInteger(record.pid) && record.pid > 0
            ? record.pid
            : undefined;
        const uiBuildId =
          typeof record.ui_build_id === 'string' && record.ui_build_id.trim().length > 0
            ? record.ui_build_id.trim()
            : undefined;
        return {
          healthy: true,
          ...(version !== undefined ? { version } : {}),
          ...(pid !== undefined ? { pid } : {}),
          ...(uiBuildId !== undefined ? { ui_build_id: uiBuildId } : {}),
        };
      }
    } catch {
      // Allow 200 OK responses without JSON body in tests
    }
    return { healthy: true };
  } catch {
    return { healthy: false };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeVersionTag(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

/**
 * Parses `netstat.exe -ano -p TCP` stdout and returns unique positive integer PIDs
 * listening on `:<port>` (IPv4 or IPv6), excluding PID 0.
 */
export function parseWindowsNetstatListeningPids(stdout: string, port: number): number[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return [];
  }
  const suffix = `:${String(port)}`;
  const pids = new Set<number>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) {
      continue;
    }
    const proto = parts[0]!.toUpperCase();
    if (proto !== 'TCP' && proto !== 'TCPV6') {
      continue;
    }
    const localAddress = parts[1]!;
    const state = parts[3]!.toUpperCase();
    const rawPid = parts[4]!;
    if (state !== 'LISTENING' || !localAddress.endsWith(suffix)) {
      continue;
    }
    const hostPart = localAddress.slice(0, -suffix.length);
    if (hostPart.length === 0) {
      continue;
    }
    if (hostPart.includes(':') && !(hostPart.startsWith('[') && hostPart.endsWith(']'))) {
      continue;
    }
    if (!/^\d+$/.test(rawPid)) {
      continue;
    }
    const pid = Number(rawPid);
    if (Number.isSafeInteger(pid) && pid > 0) {
      pids.add(pid);
    }
  }

  return Array.from(pids);
}

/**
 * Parses newline-separated PIDs from `lsof -nP -iTCP:<port> -sTCP:LISTEN -t`,
 * returning unique positive integer PIDs.
 */
export function parsePosixLsofPids(stdout: string): number[] {
  const pids = new Set<number>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!/^\d+$/.test(trimmed)) {
      continue;
    }
    const pid = Number(trimmed);
    if (Number.isSafeInteger(pid) && pid > 0) {
      pids.add(pid);
    }
  }
  return Array.from(pids);
}

/**
 * Discovers OS PIDs currently listening on `port` (`netstat.exe` on win32, `lsof` on POSIX).
 * Returns `[]` on command execution failure.
 */
export async function findListeningPidsByPort(
  platform: SupportedServicePlatform,
  port: number,
  execRunner: ServiceExecRunner,
  cwd: string,
): Promise<number[]> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return [];
  }
  try {
    if (platform === 'win32') {
      const res = await execRunner('netstat.exe', ['-ano', '-p', 'TCP'], { cwd });
      return res.exitCode === 0 ? parseWindowsNetstatListeningPids(res.stdout, port) : [];
    }
    const res = await execRunner(
      'lsof',
      ['-nP', `-iTCP:${String(port)}`, '-sTCP:LISTEN', '-t'],
      { cwd },
    );
    return res.exitCode === 0 ? parsePosixLsofPids(res.stdout) : [];
  } catch {
    return [];
  }
}

function defaultKillPid(pid: number, signal: NodeJS.Signals | number = 'SIGTERM'): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ESRCH') {
      throw error;
    }
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function defaultLoadAuthToken(
  stateDir: string,
  pathApi: typeof path,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const envToken = readBatesEnv('BATES_TOKEN', 'BUREAUHAUS_TOKEN', { env })?.trim();
  if (envToken && envToken.length > 0) {
    return envToken;
  }
  const envTokenDir = readBatesEnv('BATES_AUTH_TOKEN_DIR', 'BUREAUHAUS_AUTH_TOKEN_DIR', {
    env,
  })?.trim();
  const tokenDir =
    envTokenDir && envTokenDir.length > 0 ? pathApi.resolve(envTokenDir) : stateDir;
  const tokenPath = pathApi.join(tokenDir, 'auth-token');
  try {
    const raw = await fs.readFile(tokenPath, 'utf8');
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  } catch {
    // Fall through to legacy check
  }

  if (!envTokenDir) {
    const legacyDir = pathApi.join(pathApi.dirname(stateDir), '.bureauhaus');
    const legacyTokenPath = pathApi.join(legacyDir, 'auth-token');
    try {
      const legacyRaw = await fs.readFile(legacyTokenPath, 'utf8');
      const legacyTrimmed = legacyRaw.trim();
      if (legacyTrimmed.length > 0) {
        warnLegacyMigrationOnce(
          `auth-token:${legacyTokenPath}`,
          `[bates] Found legacy auth token at "${legacyTokenPath}" while "${tokenPath}" does not exist. Using legacy token. Migrate with: mkdir -p "${tokenDir}" && cp "${legacyTokenPath}" "${tokenPath}" && chmod 600 "${tokenPath}"`,
        );
        return legacyTrimmed;
      }
    } catch {
      // Ignore missing legacy token
    }
  }

  return null;
}

async function resolveDefaultStaticDir(
  cwd: string,
  cliEntryPath: string,
): Promise<string | undefined> {
  const cliDir = path.dirname(cliEntryPath);
  const candidates = [
    path.resolve(cliDir, '..', '..', 'web', 'dist-web'),
    path.resolve(cliDir, '..', 'dist-web'),
    path.resolve(cliDir, 'dist-web'),
    path.resolve(cwd, 'packages', 'web', 'dist-web'),
    path.resolve(cwd, 'packages', 'cli', 'dist-web'),
  ];
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) {
        return candidate;
      }
    } catch {
      // Ignore missing static dir candidate
    }
  }
  return undefined;
}

async function waitForHealthDown(
  healthUrl: string,
  fetchFn: typeof fetch,
  sleepFn: (ms: number) => Promise<void>,
  maxMs = HEALTH_DOWN_POLL_MS,
): Promise<boolean> {
  if (!(await probeHealthDetails(healthUrl, fetchFn)).healthy) {
    return true;
  }
  for (let elapsed = 0; elapsed < maxMs; elapsed += POLL_INTERVAL_MS) {
    await sleepFn(POLL_INTERVAL_MS);
    if (!(await probeHealthDetails(healthUrl, fetchFn)).healthy) {
      return true;
    }
  }
  return false;
}

async function waitForHealthUp(
  healthUrl: string,
  fetchFn: typeof fetch,
  sleepFn: (ms: number) => Promise<void>,
  maxMs = HEALTH_UP_POLL_MS,
): Promise<HealthProbeResult> {
  for (let elapsed = 0; elapsed <= maxMs; elapsed += POLL_INTERVAL_MS) {
    const probe = await probeHealthDetails(healthUrl, fetchFn);
    if (probe.healthy) {
      return probe;
    }
    if (elapsed < maxMs) {
      await sleepFn(POLL_INTERVAL_MS);
    }
  }
  return { healthy: false };
}

async function terminatePid(params: {
  pid: number;
  checkAliveFirst: boolean;
  platform: SupportedServicePlatform;
  cwd: string;
  execRunner: ServiceExecRunner;
  isPidAliveFn: (pid: number) => boolean;
  killPidFn: (pid: number, signal?: NodeJS.Signals | number) => void;
  sleepFn: (ms: number) => Promise<void>;
  warnings: string[];
}): Promise<void> {
  const {
    pid,
    checkAliveFirst,
    platform,
    cwd,
    execRunner,
    isPidAliveFn,
    killPidFn,
    sleepFn,
    warnings,
  } = params;

  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (pid === process.pid) {
    warnings.push(
      `Refused to signal current process PID ${String(pid)} while stopping live server.`,
    );
    return;
  }
  if (checkAliveFirst && !isPidAliveFn(pid)) {
    return;
  }

  if (platform === 'win32') {
    try {
      await execRunner('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { cwd });
    } catch {
      // Fall back to killPidFn below if taskkill fails
    }
    if (isPidAliveFn(pid)) {
      try {
        killPidFn(pid, 'SIGTERM');
      } catch {
        // Ignore ESRCH / termination failures
      }
    }
    return;
  }

  try {
    killPidFn(pid, 'SIGTERM');
  } catch {
    // Ignore ESRCH
  }
  for (let elapsed = 0; elapsed < SIGTERM_POLL_MS; elapsed += POLL_INTERVAL_MS) {
    if (!isPidAliveFn(pid)) {
      break;
    }
    await sleepFn(POLL_INTERVAL_MS);
  }
  if (isPidAliveFn(pid)) {
    try {
      killPidFn(pid, 'SIGKILL');
    } catch {
      // Ignore ESRCH
    }
  }
}

async function stopLiveServerProcess(params: {
  platform: SupportedServicePlatform;
  cwd: string;
  host: string;
  port: number;
  healthUrl: string;
  healthUp: boolean;
  targetPid: number | undefined;
  execRunner: ServiceExecRunner;
  fetchFn: typeof fetch;
  isPidAliveFn: (pid: number) => boolean;
  killPidFn: (pid: number, signal?: NodeJS.Signals | number) => void;
  findListeningPidsFn: (port: number) => Promise<number[]> | number[];
  loadAuthTokenFn: () => Promise<string | null> | string | null;
  sleepFn: (ms: number) => Promise<void>;
  warnings: string[];
}): Promise<boolean> {
  const {
    platform,
    cwd,
    host,
    port,
    healthUrl,
    healthUp,
    targetPid,
    execRunner,
    fetchFn,
    isPidAliveFn,
    killPidFn,
    findListeningPidsFn,
    loadAuthTokenFn,
    sleepFn,
    warnings,
  } = params;

  if (healthUp) {
    let token: string | null = null;
    try {
      token = await loadAuthTokenFn();
    } catch {
      token = null;
    }
    if (token && token.trim().length > 0) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, SHUTDOWN_HTTP_TIMEOUT_MS);
      try {
        await fetchFn(`http://${host}:${String(port)}/api/system/shutdown`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token.trim()}` },
          signal: controller.signal,
        });
      } catch {
        // Ignore connection drop when server closes during shutdown
      } finally {
        clearTimeout(timer);
      }

      for (let elapsed = 0; elapsed < SHUTDOWN_GRACE_POLL_MS; elapsed += POLL_INTERVAL_MS) {
        if (targetPid !== undefined && targetPid !== process.pid) {
          if (!isPidAliveFn(targetPid)) {
            break;
          }
        } else if (!(await probeHealthDetails(healthUrl, fetchFn)).healthy) {
          break;
        }
        await sleepFn(POLL_INTERVAL_MS);
      }
    }
  }

  if (targetPid !== undefined && targetPid > 0) {
    await terminatePid({
      pid: targetPid,
      checkAliveFirst: true,
      platform,
      cwd,
      execRunner,
      isPidAliveFn,
      killPidFn,
      sleepFn,
      warnings,
    });
  }

  let released: boolean;
  if (targetPid !== undefined && targetPid > 0) {
    released = await waitForHealthDown(healthUrl, fetchFn, sleepFn, HEALTH_DOWN_POLL_MS);
  } else {
    released = !healthUp || !(await probeHealthDetails(healthUrl, fetchFn)).healthy;
  }

  if (healthUp && !released && (await probeHealthDetails(healthUrl, fetchFn)).healthy) {
    let listeningPids: number[] = [];
    try {
      listeningPids = await findListeningPidsFn(port);
    } catch {
      listeningPids = [];
    }
    const fallbackPids = listeningPids.filter(
      (pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid && pid !== targetPid,
    );
    for (const pid of fallbackPids) {
      await terminatePid({
        pid,
        checkAliveFirst: false,
        platform,
        cwd,
        execRunner,
        isPidAliveFn,
        killPidFn,
        sleepFn,
        warnings,
      });
    }
    released = await waitForHealthDown(healthUrl, fetchFn, sleepFn, HEALTH_DOWN_POLL_MS);
  }

  if (!released) {
    warnings.push(
      `Previous server at ${healthUrl} did not stop responding within ${String(HEALTH_DOWN_POLL_MS)}ms.`,
    );
  }
  return released;
}

function verifyPostRestartHealth(params: {
  strategy: 'service' | 'standalone';
  platform: SupportedServicePlatform;
  installed: boolean;
  healthUrl: string;
  host: string;
  port: number;
  targetPid: number | undefined;
  expectedVersion: string | undefined;
  postHealth: HealthProbeResult;
  fallbackPid?: number | undefined;
  warnings: string[];
}): RestartRuntimeResult {
  const {
    strategy,
    platform,
    installed,
    healthUrl,
    host,
    port,
    targetPid,
    expectedVersion,
    postHealth,
    fallbackPid,
    warnings,
  } = params;

  const serviceUrl = `http://${host}:${String(port)}`;
  const pid = postHealth.pid ?? fallbackPid;
  let error: string | undefined;

  if (!postHealth.healthy) {
    error = `Restarted Bates server did not become healthy at ${healthUrl}.`;
  } else if (
    expectedVersion !== undefined &&
    postHealth.version !== undefined &&
    normalizeVersionTag(postHealth.version) !== normalizeVersionTag(expectedVersion)
  ) {
    const postVer = normalizeVersionTag(postHealth.version);
    const expectedVer = normalizeVersionTag(expectedVersion);
    error = `Server at ${serviceUrl} is still serving v${postVer} instead of expected v${expectedVer}. If an OS service points to a different Bates clone, run \`b8s service install\` from this repo and retry.`;
  } else if (
    targetPid !== undefined &&
    postHealth.pid !== undefined &&
    postHealth.pid === targetPid
  ) {
    error = `Server at ${serviceUrl} is still running old PID ${String(targetPid)}.`;
  }

  return {
    restarted: error === undefined,
    strategy,
    platform,
    installed,
    healthy: postHealth.healthy,
    healthUrl,
    host,
    port,
    ...(targetPid !== undefined ? { previous_pid: targetPid } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(postHealth.version !== undefined ? { version: postHealth.version } : {}),
    ...(postHealth.ui_build_id !== undefined ? { ui_build_id: postHealth.ui_build_id } : {}),
    ...(error !== undefined ? { error } : {}),
    warnings,
  };
}

async function probeWin32TaskRunning(
  execRunner: ServiceExecRunner,
  cwd: string,
): Promise<boolean> {
  const res = await execRunner(
    'schtasks.exe',
    ['/Query', '/TN', WINDOWS_TASK_NAME, '/FO', 'LIST'],
    { cwd },
  );
  if (res.exitCode !== 0) {
    return false;
  }
  const statusMatch = res.stdout.match(/^Status:\s*(.+)$/im);
  if (statusMatch) {
    return statusMatch[1]!.trim().toLowerCase() === 'running';
  }
  return true;
}

/**
 * Restarts the Bates background OS service (when installed) or an active
 * standalone `bates serve` process, ensuring the port is released and
 * waiting for `/api/health` to recover.
 */
export async function restartBatesRuntime(
  options: RestartRuntimeOptions = {},
): Promise<RestartRuntimeResult> {
  const platform = assertSupportedPlatform(options.platform ?? process.platform);
  const env = options.env ?? process.env;
  const envHome =
    options.env !== undefined
      ? options.env.HOME?.trim() || options.env.USERPROFILE?.trim() || undefined
      : undefined;
  const paths = resolveServicePaths({
    platform,
    homeDir: options.homeDir ?? envHome,
  });
  const pathApi = getPathApi(platform, paths.stateDir);
  const cwd = options.cwd ?? process.cwd();
  const execRunner = options.execRunner ?? defaultExecRunner;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const spawnFn: RestartSpawnFn =
    options.spawnFn ??
    ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
  const isPidAliveFn = options.isPidAliveFn ?? isProcessAlive;
  const killPidFn = options.killPidFn ?? defaultKillPid;
  const findListeningPidsFn =
    options.findListeningPidsFn ??
    ((targetPort: number) => findListeningPidsByPort(platform, targetPort, execRunner, cwd));
  const envRuntimeFile = readBatesEnv('BATES_RUNTIME_FILE', 'BUREAUHAUS_RUNTIME_FILE', {
    env,
  })?.trim();
  const fallbackRuntimePath =
    !envRuntimeFile && (options.homeDir !== undefined || envHome !== undefined)
      ? pathApi.join(paths.stateDir, 'server-runtime.json')
      : undefined;
  const runtimePath = resolveServerRuntimePath(fallbackRuntimePath, env);
  const readRuntimeFn =
    options.readRuntimeFn ?? (() => readServerRuntime(runtimePath));
  const loadAuthTokenFn =
    options.loadAuthTokenFn ?? (() => defaultLoadAuthToken(paths.stateDir, pathApi, env));
  const sleepFn = options.sleepFn ?? defaultSleep;
  const ifRunning = options.ifRunning === true;
  const expectedVersion = options.expectedVersion?.trim()
    ? options.expectedVersion.trim()
    : undefined;
  const warnings: string[] = [];

  const installed = await fileExists(paths.unitPath);
  const runtime = await readRuntimeFn();

  const explicitHost = options.host?.trim() ? options.host.trim() : undefined;
  const explicitPort = options.port;
  let effectiveHost = explicitHost ?? runtime?.host ?? DEFAULT_SERVER_HOST;
  let effectivePort = explicitPort ?? runtime?.port ?? DEFAULT_SERVER_PORT;
  let healthUrl = `http://${effectiveHost}:${String(effectivePort)}/api/health`;
  let initialHealth = await probeHealthDetails(healthUrl, fetchFn);

  if (
    !initialHealth.healthy &&
    explicitPort === undefined &&
    runtime?.port !== undefined &&
    runtime.port !== DEFAULT_SERVER_PORT
  ) {
    const fallbackHost = explicitHost ?? DEFAULT_SERVER_HOST;
    const fallbackUrl = `http://${fallbackHost}:${String(DEFAULT_SERVER_PORT)}/api/health`;
    const fallbackProbe = await probeHealthDetails(fallbackUrl, fetchFn);
    if (fallbackProbe.healthy || !isPidAliveFn(runtime.pid)) {
      effectiveHost = fallbackHost;
      effectivePort = DEFAULT_SERVER_PORT;
      healthUrl = fallbackUrl;
      initialHealth = fallbackProbe;
    }
  }

  const healthUp = initialHealth.healthy;
  const targetPid =
    initialHealth.pid ??
    (runtime !== null &&
    (runtime.port === undefined || runtime.port === effectivePort || !healthUp)
      ? runtime.pid
      : undefined);

  const stopLive = (): Promise<boolean> =>
    stopLiveServerProcess({
      platform,
      cwd,
      host: effectiveHost,
      port: effectivePort,
      healthUrl,
      healthUp,
      targetPid,
      execRunner,
      fetchFn,
      isPidAliveFn,
      killPidFn,
      findListeningPidsFn,
      loadAuthTokenFn,
      sleepFn,
      warnings,
    });

  const buildStopFailedResult = (strategy: 'service' | 'standalone'): RestartRuntimeResult => ({
    restarted: false,
    strategy,
    platform,
    installed,
    healthy: true,
    healthUrl,
    host: effectiveHost,
    port: effectivePort,
    ...(targetPid !== undefined ? { previous_pid: targetPid } : {}),
    ...(initialHealth.pid !== undefined ? { pid: initialHealth.pid } : {}),
    ...(initialHealth.version !== undefined
      ? { previous_version: initialHealth.version, version: initialHealth.version }
      : {}),
    ...(initialHealth.ui_build_id !== undefined
      ? { ui_build_id: initialHealth.ui_build_id }
      : {}),
    error: `Previous Bates server at ${healthUrl} did not stop; stop it manually and re-run b8s service restart.`,
    warnings,
  });

  if (installed) {
    let didRestartService = false;

    if (platform === 'darwin') {
      const uid = resolveUserUid(options.uid);
      const domain = `gui/${String(uid)}`;
      const serviceTarget = `${domain}/${MACOS_SERVICE_LABEL}`;
      const printRes = await execRunner('launchctl', ['print', serviceTarget], { cwd });
      const isLoaded = printRes.exitCode === 0;

      if (isLoaded) {
        const kickstartArgs = ['kickstart', '-k', serviceTarget];
        const kickstartRes = await execRunner('launchctl', kickstartArgs, { cwd });
        if (kickstartRes.exitCode !== 0) {
          throw new Error(formatExecError('launchctl', kickstartArgs, kickstartRes));
        }
        didRestartService = true;
      } else if (!ifRunning || healthUp) {
        if (healthUp || (targetPid !== undefined && isPidAliveFn(targetPid))) {
          if (!(await stopLive())) {
            return buildStopFailedResult('service');
          }
        }
        const bootstrapArgs = ['bootstrap', domain, paths.unitPath];
        const bootstrapRes = await execRunner('launchctl', bootstrapArgs, { cwd });
        if (bootstrapRes.exitCode !== 0) {
          throw new Error(formatExecError('launchctl', bootstrapArgs, bootstrapRes));
        }
        didRestartService = true;
      }
    } else if (platform === 'linux') {
      const activeRes = await execRunner(
        'systemctl',
        ['--user', 'is-active', LINUX_SERVICE_UNIT],
        { cwd },
      );
      const isLoaded = activeRes.exitCode === 0;
      if (isLoaded || !ifRunning || healthUp) {
        if (!isLoaded && (healthUp || (targetPid !== undefined && isPidAliveFn(targetPid)))) {
          if (!(await stopLive())) {
            return buildStopFailedResult('service');
          }
        }
        const restartArgs = ['--user', 'restart', LINUX_SERVICE_UNIT];
        const restartRes = await execRunner('systemctl', restartArgs, { cwd });
        if (restartRes.exitCode !== 0) {
          throw new Error(formatExecError('systemctl', restartArgs, restartRes));
        }
        didRestartService = true;
      }
    } else {
      const isLoaded = await probeWin32TaskRunning(execRunner, cwd);
      if (healthUp || !ifRunning || isLoaded) {
        if (!(await stopLive())) {
          return buildStopFailedResult('service');
        }
        await execRunner('schtasks.exe', ['/End', '/TN', WINDOWS_TASK_NAME], { cwd });
        const runArgs = ['/Run', '/TN', WINDOWS_TASK_NAME];
        const runRes = await execRunner('schtasks.exe', runArgs, { cwd });
        if (runRes.exitCode !== 0) {
          throw new Error(formatExecError('schtasks.exe', runArgs, runRes));
        }
        didRestartService = true;
      }
    }

    if (!didRestartService) {
      return {
        restarted: false,
        strategy: 'none',
        platform,
        installed: true,
        healthy: false,
        healthUrl,
        host: effectiveHost,
        port: effectivePort,
        warnings,
      };
    }

    const postHealth = await waitForHealthUp(healthUrl, fetchFn, sleepFn, HEALTH_UP_POLL_MS);
    return verifyPostRestartHealth({
      strategy: 'service',
      platform,
      installed: true,
      healthUrl,
      host: effectiveHost,
      port: effectivePort,
      targetPid,
      expectedVersion,
      postHealth,
      warnings,
    });
  }

  const standaloneRunning =
    healthUp || (runtime !== null && isPidAliveFn(runtime.pid));

  if (!standaloneRunning) {
    return {
      restarted: false,
      strategy: 'none',
      platform,
      installed: false,
      healthy: false,
      healthUrl,
      host: effectiveHost,
      port: effectivePort,
      warnings,
    };
  }

  if (!(await stopLive())) {
    return buildStopFailedResult('standalone');
  }

  const cliEntryPath = options.cliEntryPath ?? (await resolveDefaultCliEntryPath());
  const nodeExecPath = options.nodeExecPath ?? process.execPath;
  const staticDir =
    options.staticDir ??
    (await resolveDefaultStaticDir(cwd, cliEntryPath)) ??
    runtime?.static_dir;
  const dbPath = runtime?.db_path ?? pathApi.join(paths.stateDir, 'bates.db');
  const artifactsDir =
    runtime?.artifacts_dir ?? pathApi.join(paths.stateDir, 'artifacts');

  const spawnArgs = [
    cliEntryPath,
    'serve',
    '--port',
    String(effectivePort),
    '--host',
    effectiveHost,
    '--db',
    dbPath,
    '--artifacts',
    artifactsDir,
    ...(staticDir ? ['--static-dir', staticDir] : []),
  ];

  let outHandle: fs.FileHandle | undefined;
  let errHandle: fs.FileHandle | undefined;
  try {
    try {
      await fs.mkdir(pathApi.dirname(paths.logPath), { recursive: true });
      outHandle = await fs.open(paths.logPath, 'a');
      errHandle = await fs.open(paths.errLogPath, 'a');
    } catch {
      await outHandle?.close().catch(() => undefined);
      await errHandle?.close().catch(() => undefined);
      outHandle = undefined;
      errHandle = undefined;
    }

    const spawnEnv: NodeJS.ProcessEnv = {
      ...env,
      ...(envRuntimeFile ? { BATES_RUNTIME_FILE: envRuntimeFile } : {}),
    };

    const child = spawnFn(nodeExecPath, spawnArgs, {
      cwd,
      env: spawnEnv,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outHandle ? outHandle.fd : 'ignore', errHandle ? errHandle.fd : 'ignore'],
    });
    child.on?.('error', () => undefined);
    child.unref?.();

    const postHealth = await waitForHealthUp(healthUrl, fetchFn, sleepFn, HEALTH_UP_POLL_MS);
    return verifyPostRestartHealth({
      strategy: 'standalone',
      platform,
      installed: false,
      healthUrl,
      host: effectiveHost,
      port: effectivePort,
      targetPid,
      expectedVersion,
      postHealth,
      fallbackPid: child.pid,
      warnings,
    });
  } finally {
    await outHandle?.close().catch(() => undefined);
    await errHandle?.close().catch(() => undefined);
  }
}

async function detectLegacyBureauhausService(params: {
  platform: SupportedServicePlatform;
  stateDir: string;
  cwd: string;
  uid?: number | undefined;
  execRunner: ServiceExecRunner;
  dryRun?: boolean | undefined;
}): Promise<LegacyServiceDetection> {
  const { platform, stateDir, cwd, execRunner, dryRun = false } = params;
  const pathApi = getPathApi(platform, stateDir);
  const homeDir = pathApi.dirname(stateDir);

  if (platform === 'darwin') {
    const legacyPlist = pathApi.join(
      homeDir,
      'Library',
      'LaunchAgents',
      `${LEGACY_MACOS_SERVICE_LABEL}.plist`,
    );
    const plistExists = await fileExists(legacyPlist);
    let uidStr = '<uid>';
    let isLoaded = false;
    if (!dryRun) {
      try {
        const uid = resolveUserUid(params.uid);
        uidStr = String(uid);
        const res = await execRunner(
          'launchctl',
          ['print', `gui/${uidStr}/${LEGACY_MACOS_SERVICE_LABEL}`],
          { cwd },
        );
        isLoaded = res.exitCode === 0;
      } catch {
        // Ignore missing uid outside darwin
      }
    }
    if (plistExists || isLoaded) {
      return {
        detected: true,
        label: LEGACY_MACOS_SERVICE_LABEL,
        detail: `Legacy Bureauhaus launchd service (${LEGACY_MACOS_SERVICE_LABEL}) detected`,
        teardownCommand: `launchctl bootout gui/${uidStr}/${LEGACY_MACOS_SERVICE_LABEL} ; rm -f "${legacyPlist}"`,
      };
    }
    return { detected: false };
  }

  if (platform === 'win32') {
    const legacyTaskXml = pathApi.join(
      homeDir,
      '.bureauhaus',
      'service',
      LEGACY_WINDOWS_TASK_XML,
    );
    const xmlExists = await fileExists(legacyTaskXml);
    let taskRegistered = false;
    if (!dryRun) {
      try {
        const res = await execRunner(
          'schtasks.exe',
          ['/Query', '/TN', LEGACY_WINDOWS_TASK_NAME, '/FO', 'LIST'],
          { cwd },
        );
        taskRegistered = res.exitCode === 0;
      } catch {
        // Ignore schtasks query failure
      }
    }
    if (xmlExists || taskRegistered) {
      return {
        detected: true,
        label: LEGACY_WINDOWS_TASK_NAME,
        detail: `Legacy Bureauhaus Task Scheduler job (${LEGACY_WINDOWS_TASK_NAME}) detected`,
        teardownCommand: `schtasks.exe /End /TN ${LEGACY_WINDOWS_TASK_NAME} & schtasks.exe /Delete /TN ${LEGACY_WINDOWS_TASK_NAME} /F`,
      };
    }
    return { detected: false };
  }

  const legacyUnit = pathApi.join(
    homeDir,
    '.config',
    'systemd',
    'user',
    LEGACY_LINUX_SERVICE_UNIT,
  );
  const unitExists = await fileExists(legacyUnit);
  let unitActive = false;
  if (!dryRun) {
    try {
      const res = await execRunner(
        'systemctl',
        ['--user', 'is-active', LEGACY_LINUX_SERVICE_UNIT],
        { cwd },
      );
      unitActive = res.exitCode === 0;
    } catch {
      // Ignore systemctl failure
    }
  }
  if (unitExists || unitActive) {
    return {
      detected: true,
      label: LEGACY_LINUX_SERVICE_UNIT,
      detail: `Legacy Bureauhaus systemd user unit (${LEGACY_LINUX_SERVICE_UNIT}) detected`,
      teardownCommand: `systemctl --user disable --now ${LEGACY_LINUX_SERVICE_UNIT} && rm -f "${legacyUnit}" && systemctl --user daemon-reload`,
    };
  }
  return { detected: false };
}

async function runServiceInstall(
  args: string[],
  context: {
    cwd: string;
    platform: SupportedServicePlatform;
    paths: ServicePaths;
    uid?: number | undefined;
    userId?: string | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    userInfoFn?: WindowsUserInfoFn | undefined;
    cliEntryPath: string;
    nodeExecPath: string;
    staticDir?: string | undefined;
    pathEnv: string;
    execRunner: ServiceExecRunner;
    tailscaleDiscover?: TailscaleStatusProvider | undefined;
    stdout: (line: string) => void;
    stderr: (line: string) => void;
  },
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      port: { type: 'string', default: String(DEFAULT_SERVER_PORT) },
      host: { type: 'string' },
      db: { type: 'string' },
      artifacts: { type: 'string' },
      'static-dir': { type: 'string' },
      tailscale: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for service install: ${positionals.join(' ')}`,
    );
  }

  const port = parseServicePort(values.port);
  const rawHost = values.host !== undefined ? values.host.trim() : undefined;
  if (rawHost !== undefined && rawHost.length === 0) {
    throw new Error('Invalid --host: value cannot be empty');
  }
  let tailscaleInfo: TailscaleStatusInfo | undefined;
  let host = rawHost ?? DEFAULT_SERVER_HOST;
  if (values.tailscale) {
    tailscaleInfo = await (context.tailscaleDiscover ?? discoverTailscaleStatus)();
    const resolvedNet = resolveTailscaleServeNetworkOptions({
      explicitHost: rawHost,
      tailscale: tailscaleInfo,
    });
    host = resolvedNet.host;
  }

  const pathApi = getPathApi(context.platform, context.paths.stateDir);
  const dbPath = values.db
    ? pathApi.resolve(context.cwd, values.db)
    : pathApi.join(context.paths.stateDir, 'bates.db');
  const artifactsDir = values.artifacts
    ? pathApi.resolve(context.cwd, values.artifacts)
    : pathApi.join(context.paths.stateDir, 'artifacts');

  const legacyCheck = await detectLegacyBureauhausService({
    platform: context.platform,
    stateDir: context.paths.stateDir,
    cwd: context.cwd,
    uid: context.uid,
    execRunner: context.execRunner,
    dryRun: values['dry-run'],
  });
  if (legacyCheck.detected) {
    context.stderr(
      `Warning: ${legacyCheck.detail}. Stop and remove it to avoid port ${String(port)} collisions: ${legacyCheck.teardownCommand}`,
    );
  }
  const rawStaticDir = values['static-dir'];
  const staticDir =
    rawStaticDir !== undefined
      ? rawStaticDir.trim().length > 0
        ? pathApi.resolve(context.cwd, rawStaticDir)
        : undefined
      : context.staticDir;

  let launcherContent: string | undefined;
  let rendered: string;

  if (context.platform === 'darwin') {
    rendered = renderLaunchdPlist({
      cliEntryPath: context.cliEntryPath,
      nodeExecPath: context.nodeExecPath,
      port,
      host,
      dbPath,
      artifactsDir,
      staticDir,
      tailscale: values.tailscale,
      logPath: context.paths.logPath,
      errLogPath: context.paths.errLogPath,
      pathEnv: context.pathEnv,
    });
  } else if (context.platform === 'win32') {
    if (!context.paths.launcherPath) {
      throw new Error('Windows service paths missing hidden launcher path');
    }
    const workingDirectory = pathApi.dirname(dbPath);
    const userId = context.userId ?? resolveWindowsTaskUserId(context.env, context.userInfoFn);
    launcherContent = renderWindowsHiddenLauncher({
      cliEntryPath: context.cliEntryPath,
      nodeExecPath: context.nodeExecPath,
      port,
      host,
      dbPath,
      artifactsDir,
      staticDir,
      tailscale: values.tailscale,
      logPath: context.paths.logPath,
      errLogPath: context.paths.errLogPath,
      workingDirectory,
    });
    rendered = renderWindowsTaskXml({
      launcherPath: context.paths.launcherPath,
      workingDirectory,
      userId,
    });
  } else {
    rendered = renderSystemdUnit({
      cliEntryPath: context.cliEntryPath,
      nodeExecPath: context.nodeExecPath,
      port,
      host,
      dbPath,
      artifactsDir,
      staticDir,
      tailscale: values.tailscale,
      logPath: context.paths.logPath,
      pathEnv: context.pathEnv,
    });
  }

  if (values['dry-run']) {
    context.stdout(`Dry run: would write ${context.paths.unitPath}`);
    if (context.paths.launcherPath && launcherContent !== undefined) {
      context.stdout(`Dry run: would write ${context.paths.launcherPath}`);
    }
    context.stdout('---');
    context.stdout(rendered.trimEnd());
    if (launcherContent !== undefined) {
      context.stdout('---');
      context.stdout(launcherContent.trimEnd());
    }
    return 0;
  }

  await fs.mkdir(pathApi.dirname(context.paths.unitPath), { recursive: true });
  if (context.paths.launcherPath) {
    await fs.mkdir(pathApi.dirname(context.paths.launcherPath), { recursive: true });
  }
  await fs.mkdir(context.paths.stateDir, { recursive: true });
  await fs.mkdir(pathApi.dirname(context.paths.logPath), { recursive: true });
  await fs.mkdir(pathApi.dirname(context.paths.errLogPath), { recursive: true });
  await fs.mkdir(pathApi.dirname(dbPath), { recursive: true });
  await fs.mkdir(artifactsDir, { recursive: true });

  if (context.paths.launcherPath && launcherContent !== undefined) {
    await writeFileAtomic(context.paths.launcherPath, launcherContent);
  }
  await writeFileAtomic(
    context.paths.unitPath,
    context.platform === 'win32' ? encodeWindowsTaskXml(rendered) : rendered,
  );

  if (context.platform === 'darwin') {
    const uid = resolveUserUid(context.uid);
    const domain = `gui/${String(uid)}`;
    const serviceTarget = `${domain}/${MACOS_SERVICE_LABEL}`;
    // Ignore non-zero when no prior service instance is loaded.
    await context.execRunner('launchctl', ['bootout', serviceTarget], { cwd: context.cwd });
    const bootstrapArgs = ['bootstrap', domain, context.paths.unitPath];
    const bootstrapResult = await context.execRunner('launchctl', bootstrapArgs, {
      cwd: context.cwd,
    });
    if (bootstrapResult.exitCode !== 0) {
      throw new Error(formatExecError('launchctl', bootstrapArgs, bootstrapResult));
    }
  } else if (context.platform === 'win32') {
    const createArgs = ['/Create', '/TN', WINDOWS_TASK_NAME, '/XML', context.paths.unitPath, '/F'];
    const createResult = await context.execRunner('schtasks.exe', createArgs, { cwd: context.cwd });
    if (createResult.exitCode !== 0) {
      throwSchtasksError(createArgs, createResult, context.stderr);
    }
    const runArgs = ['/Run', '/TN', WINDOWS_TASK_NAME];
    const runResult = await context.execRunner('schtasks.exe', runArgs, { cwd: context.cwd });
    if (runResult.exitCode !== 0) {
      throwSchtasksError(runArgs, runResult, context.stderr);
    }
  } else {
    const reloadArgs = ['--user', 'daemon-reload'];
    const reloadResult = await context.execRunner('systemctl', reloadArgs, {
      cwd: context.cwd,
    });
    if (reloadResult.exitCode !== 0) {
      throw new Error(formatExecError('systemctl', reloadArgs, reloadResult));
    }

    const enableArgs = ['--user', 'enable', '--now', LINUX_SERVICE_UNIT];
    const enableResult = await context.execRunner('systemctl', enableArgs, {
      cwd: context.cwd,
    });
    if (enableResult.exitCode !== 0) {
      throw new Error(formatExecError('systemctl', enableArgs, enableResult));
    }
  }

  const serviceUrl = `http://${host}:${String(port)}`;
  context.stdout(`Installed Bates service (${context.platform})`);
  context.stdout(`  url: ${serviceUrl}`);
  if (tailscaleInfo) {
    context.stdout(`  tailscale: http://${tailscaleInfo.primaryHost}:${String(port)}/`);
    context.stdout(`  allowed_hosts: ${tailscaleInfo.allowedHosts.join(',')}`);
  }
  context.stdout(`  unit: ${context.paths.unitPath}`);
  context.stdout(`  log: ${context.paths.logPath}`);
  return 0;
}

async function runServiceUninstall(
  args: string[],
  context: {
    cwd: string;
    platform: SupportedServicePlatform;
    paths: ServicePaths;
    uid?: number | undefined;
    execRunner: ServiceExecRunner;
    stdout: (line: string) => void;
  },
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for service uninstall: ${positionals.join(' ')}`,
    );
  }

  if (values['dry-run']) {
    const extraPath = context.paths.launcherPath ? ` and ${context.paths.launcherPath}` : '';
    context.stdout(
      `Dry run: would unload Bates service (${context.platform}) and remove ${context.paths.unitPath}${extraPath}`,
    );
    return 0;
  }

  if (context.platform === 'darwin') {
    const uid = resolveUserUid(context.uid);
    const serviceTarget = `gui/${String(uid)}/${MACOS_SERVICE_LABEL}`;
    await context.execRunner('launchctl', ['bootout', serviceTarget], { cwd: context.cwd });
  } else if (context.platform === 'win32') {
    await context.execRunner('schtasks.exe', ['/End', '/TN', WINDOWS_TASK_NAME], {
      cwd: context.cwd,
    });
    await context.execRunner('schtasks.exe', ['/Delete', '/TN', WINDOWS_TASK_NAME, '/F'], {
      cwd: context.cwd,
    });
  } else {
    await context.execRunner(
      'systemctl',
      ['--user', 'disable', '--now', LINUX_SERVICE_UNIT],
      { cwd: context.cwd },
    );
  }

  const existed = await fileExists(context.paths.unitPath);
  if (existed) {
    await fs.rm(context.paths.unitPath, { force: true });
  }
  if (context.paths.launcherPath && (await fileExists(context.paths.launcherPath))) {
    await fs.rm(context.paths.launcherPath, { force: true });
  }

  context.stdout(
    existed
      ? `Uninstalled Bates service (${context.platform}) and removed ${context.paths.unitPath}`
      : `Bates service (${context.platform}) unloaded (unit file not present: ${context.paths.unitPath})`,
  );
  return 0;
}

async function runServiceStatus(
  args: string[],
  context: {
    cwd: string;
    platform: SupportedServicePlatform;
    paths: ServicePaths;
    uid?: number | undefined;
    execRunner: ServiceExecRunner;
    fetchFn: typeof fetch;
    stdout: (line: string) => void;
    stderr: (line: string) => void;
  },
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: 'boolean', default: false },
      port: { type: 'string', default: String(DEFAULT_SERVER_PORT) },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for service status: ${positionals.join(' ')}`,
    );
  }

  const port = parseServicePort(values.port);
  const healthUrl = `http://${DEFAULT_SERVER_HOST}:${String(port)}/api/health`;

  const [installed, loaded, healthProbe, legacyCheck] = await Promise.all([
    fileExists(context.paths.unitPath),
    (async () => {
      if (context.platform === 'darwin') {
        const uid = resolveUserUid(context.uid);
        const res = await context.execRunner(
          'launchctl',
          ['print', `gui/${String(uid)}/${MACOS_SERVICE_LABEL}`],
          { cwd: context.cwd },
        );
        return res.exitCode === 0;
      }
      if (context.platform === 'win32') {
        const res = await context.execRunner(
          'schtasks.exe',
          ['/Query', '/TN', WINDOWS_TASK_NAME, '/FO', 'LIST'],
          { cwd: context.cwd },
        );
        if (res.exitCode !== 0) {
          return false;
        }
        const statusMatch = res.stdout.match(/^Status:\s*(.+)$/im);
        if (statusMatch) {
          return statusMatch[1]!.trim().toLowerCase() !== 'disabled';
        }
        return true;
      }
      const res = await context.execRunner(
        'systemctl',
        ['--user', 'is-active', LINUX_SERVICE_UNIT],
        { cwd: context.cwd },
      );
      const state = res.stdout.trim();
      return res.exitCode === 0 && state !== 'inactive' && state !== 'failed';
    })(),
    probeHealthDetails(healthUrl, context.fetchFn),
    detectLegacyBureauhausService({
      platform: context.platform,
      stateDir: context.paths.stateDir,
      cwd: context.cwd,
      uid: context.uid,
      execRunner: context.execRunner,
    }),
  ]);

  const report: ServiceStatusReport = {
    platform: context.platform,
    unitPath: context.paths.unitPath,
    installed,
    loaded,
    healthy: healthProbe.healthy,
    healthUrl,
    ...(healthProbe.healthy && healthProbe.version !== undefined
      ? { version: healthProbe.version }
      : {}),
    ...(healthProbe.healthy && healthProbe.pid !== undefined ? { pid: healthProbe.pid } : {}),
    logPath: context.paths.logPath,
    ...(legacyCheck.detected ? { legacy_service: legacyCheck } : {}),
  };

  if (values.json) {
    context.stdout(JSON.stringify(report, null, 2));
    return 0;
  }

  const healthDetails = [report.healthUrl];
  if (report.healthy) {
    if (report.version !== undefined) {
      healthDetails.push(`v${normalizeVersionTag(report.version)}`);
    }
    if (report.pid !== undefined) {
      healthDetails.push(`pid ${String(report.pid)}`);
    }
  }

  context.stdout(`Bates service (${report.platform})`);
  context.stdout(`  installed: ${report.installed ? 'yes' : 'no'} (${report.unitPath})`);
  context.stdout(`  loaded: ${report.loaded ? 'yes' : 'no'}`);
  context.stdout(`  healthy: ${report.healthy ? 'yes' : 'no'} (${healthDetails.join(', ')})`);
  context.stdout(`  log: ${report.logPath}`);
  if (legacyCheck.detected) {
    context.stderr(
      `Warning: ${legacyCheck.detail}. Stop and remove it to avoid port ${String(port)} collisions: ${legacyCheck.teardownCommand}`,
    );
  }
  return 0;
}

async function runServiceRestart(
  args: string[],
  context: {
    cwd: string;
    platform: SupportedServicePlatform;
    homeDir?: string | undefined;
    uid?: number | undefined;
    env?: NodeJS.ProcessEnv | undefined;
    cliEntryPath: string;
    nodeExecPath: string;
    staticDir?: string | undefined;
    execRunner: ServiceExecRunner;
    fetchFn: typeof fetch;
    spawnFn?: RestartSpawnFn | undefined;
    isPidAliveFn?: ((pid: number) => boolean) | undefined;
    killPidFn?: ((pid: number, signal?: NodeJS.Signals | number) => void) | undefined;
    findListeningPidsFn?: ((port: number) => Promise<number[]> | number[]) | undefined;
    readRuntimeFn?:
      | (() => Promise<ServerRuntimeRecord | null> | ServerRuntimeRecord | null)
      | undefined;
    loadAuthTokenFn?: (() => Promise<string | null> | string | null) | undefined;
    sleepFn?: ((ms: number) => Promise<void>) | undefined;
    stdout: (line: string) => void;
    stderr: (line: string) => void;
  },
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      'if-running': { type: 'boolean', default: false },
      port: { type: 'string' },
      host: { type: 'string' },
      'expected-version': { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional arguments for service restart: ${positionals.join(' ')}`,
    );
  }

  const port = values.port !== undefined ? parseServicePort(values.port) : undefined;
  const host = values.host !== undefined ? values.host.trim() : undefined;
  if (values.host !== undefined && (!host || host.length === 0)) {
    throw new Error('Invalid --host: value cannot be empty');
  }
  const expectedVersion =
    values['expected-version'] !== undefined ? values['expected-version'].trim() : undefined;
  if (values['expected-version'] !== undefined && (!expectedVersion || expectedVersion.length === 0)) {
    throw new Error('Invalid --expected-version: value cannot be empty');
  }

  const result = await restartBatesRuntime({
    cwd: context.cwd,
    platform: context.platform,
    homeDir: context.homeDir,
    uid: context.uid,
    env: context.env,
    cliEntryPath: context.cliEntryPath,
    nodeExecPath: context.nodeExecPath,
    staticDir: context.staticDir,
    execRunner: context.execRunner,
    fetchFn: context.fetchFn,
    spawnFn: context.spawnFn,
    isPidAliveFn: context.isPidAliveFn,
    killPidFn: context.killPidFn,
    findListeningPidsFn: context.findListeningPidsFn,
    readRuntimeFn: context.readRuntimeFn,
    loadAuthTokenFn: context.loadAuthTokenFn,
    sleepFn: context.sleepFn,
    port,
    host,
    ifRunning: values['if-running'],
    expectedVersion,
  });

  if (values.json) {
    context.stdout(JSON.stringify(result, null, 2));
    return result.error ? 1 : 0;
  }

  for (const warning of result.warnings) {
    context.stderr(`Warning: ${warning}`);
  }

  if (result.error) {
    context.stderr(`Error: ${result.error}`);
    return 1;
  }

  if (result.restarted) {
    const label = result.strategy === 'service' ? 'service' : 'standalone server';
    context.stdout(`Restarted Bates ${label} (${result.platform})`);
    context.stdout(`  url: http://${result.host}:${String(result.port)}`);
    context.stdout(`  healthy: ${result.healthy ? 'yes' : 'no'} (${result.healthUrl})`);
    if (result.pid !== undefined) {
      context.stdout(`  pid: ${String(result.pid)}`);
    }
    if (result.version !== undefined) {
      context.stdout(`  version: v${result.version}`);
    }
  } else {
    context.stdout(`Bates server is not running (${result.platform}); no restart needed.`);
  }

  return 0;
}

/**
 * Handles `bates service <install|uninstall|status|restart>`.
 */
export async function runServiceCommand(
  args: string[],
  options: ServiceCliOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = options.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const [subcommand, ...rest] = args;

  if (subcommand === '--help' || subcommand === '-h') {
    stdout(SERVICE_HELP);
    return 0;
  }

  if (
    subcommand !== 'install' &&
    subcommand !== 'uninstall' &&
    subcommand !== 'status' &&
    subcommand !== 'restart'
  ) {
    throw new Error(
      subcommand
        ? `Unsupported service subcommand "${subcommand}". Usage: bates service <install|uninstall|status|restart> [options]`
        : 'Usage: bates service <install|uninstall|status|restart> [options]',
    );
  }

  const platform = assertSupportedPlatform(options.platform ?? process.platform);
  const paths = resolveServicePaths({
    platform,
    homeDir: options.homeDir,
  });
  const cwd = options.cwd ?? process.cwd();
  const execRunner = options.execRunner ?? defaultExecRunner;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const pathEnv = options.pathEnv ?? process.env.PATH ?? DEFAULT_PATH_ENV;

  switch (subcommand) {
    case 'install': {
      const cliEntryPath = options.cliEntryPath ?? (await resolveDefaultCliEntryPath());
      const nodeExecPath = options.nodeExecPath ?? process.execPath;
      return runServiceInstall(rest, {
        cwd,
        platform,
        paths,
        uid: options.uid,
        userId: options.userId,
        env: options.env,
        userInfoFn: options.userInfoFn,
        cliEntryPath,
        nodeExecPath,
        staticDir: options.staticDir,
        pathEnv,
        execRunner,
        tailscaleDiscover: options.tailscaleDiscover,
        stdout,
        stderr,
      });
    }
    case 'uninstall':
      return runServiceUninstall(rest, {
        cwd,
        platform,
        paths,
        uid: options.uid,
        execRunner,
        stdout,
      });
    case 'status':
      return runServiceStatus(rest, {
        cwd,
        platform,
        paths,
        uid: options.uid,
        execRunner,
        fetchFn,
        stdout,
        stderr,
      });
    case 'restart': {
      const cliEntryPath = options.cliEntryPath ?? (await resolveDefaultCliEntryPath());
      const nodeExecPath = options.nodeExecPath ?? process.execPath;
      return runServiceRestart(rest, {
        cwd,
        platform,
        homeDir: options.homeDir,
        uid: options.uid,
        env: options.env,
        cliEntryPath,
        nodeExecPath,
        staticDir: options.staticDir,
        execRunner,
        fetchFn,
        spawnFn: options.spawnFn,
        isPidAliveFn: options.isPidAliveFn,
        killPidFn: options.killPidFn,
        findListeningPidsFn: options.findListeningPidsFn,
        readRuntimeFn: options.readRuntimeFn,
        loadAuthTokenFn: options.loadAuthTokenFn,
        sleepFn: options.sleepFn,
        stdout,
        stderr,
      });
    }
  }
}
