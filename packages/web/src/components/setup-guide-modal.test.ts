import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  SETUP_CLIENTS,
  SETUP_CLIENT_META,
  STABLE_ROLE_NAMES,
  SetupGuideModal,
  buildSetupCommands,
} from './SetupGuideModal.js';

describe('SetupGuideModal and buildSetupCommands', () => {
  it('builds deterministic setup commands across all supported clients', () => {
    for (const client of SETUP_CLIENTS) {
      const result = buildSetupCommands(client, {
        serverUrl: 'http://127.0.0.1:8767/',
        activeProjectPath: '/repos/example app',
        cliEntryHint: 'npx bureauhaus',
      });

      expect(result.client).toBe(client);
      expect(result.clientLabel).toBe(SETUP_CLIENT_META[client].label);
      expect(result.configPath).toBe(SETUP_CLIENT_META[client].configPath);
      expect(result.mcpConfigCommand).toBe(`npx bureauhaus config ${client} --write`);
      expect(result.serviceInstallCommand).toBe('npx bureauhaus service install');
      expect(result.serviceStatusCommand).toBe('npx bureauhaus service status');
      expect(result.serviceCombinedCommand).toBe(
        'npx bureauhaus service install\nnpx bureauhaus service status',
      );
      expect(result.addProjectCommand).toBe(
        'npx bureauhaus projects add /path/to/repo --use',
      );
      expect(result.tokenCommand).toBe('npx bureauhaus token');
      expect(result.windowsInstallCommand).toBe(
        `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\install.ps1 -RepoPath C:\\Projects\\my-app -Client ${client} -InstallService`,
      );
      expect(result.updateCommand).toBe('npx bureauhaus update');
    }
  });

  it('falls back to default bureauhaus CLI hint and serverUrl', () => {
    const result = buildSetupCommands('codex', {
      activeProjectPath: null,
      cliEntryHint: '   ',
    });

    expect(result.serverUrl).toBe('http://127.0.0.1:8767/');
    expect(result.mcpConfigCommand).toBe('bureauhaus config codex --write');
    expect(result.addProjectCommand).toBe('bureauhaus projects add /path/to/repo --use');
    expect(result.tokenCommand).toBe('bureauhaus token');
    expect(result.windowsInstallCommand).toContain('-Client codex');
    expect(result.updateCommand).toBe('bureauhaus update');
  });

  it('renders accessible dialog markup and client-specific commands for each tab', () => {
    for (const client of SETUP_CLIENTS) {
      const html = renderToStaticMarkup(
        createElement(SetupGuideModal, {
          onClose: () => undefined,
          initialClient: client,
          serverUrl: 'http://127.0.0.1:8767/',
          activeProjectPath: '/srv/demo-repo',
        }),
      );

      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('/srv/demo-repo');
      expect(html).toContain('Primary Project Onboarding');
      expect(html).toContain('never silently initialize the cloned');
      expect(html).toContain('list_projects');
      expect(html).toContain('register_project');
      expect(html).toContain('select_project');
      expect(html).toContain('node.exe');
      expect(html).toContain('PowerShell 5.1');
      expect(html).toContain('scripts\\install.ps1');
      expect(html).toContain('bureauhaus token');
      expect(html).toContain('~/.bureauhaus/auth-token');
      expect(html).toContain('docs/setup-agents.md');
      expect(html).toContain('docs/zero-touch-setup.md');
      expect(html).toContain('Antigravity');
      expect(html).toContain('Claude Code');
      expect(html).toContain('Codex');
      expect(html).toContain('Gemini CLI');
      expect(html).toContain(`bureauhaus config ${client} --write`);
      expect(html).toContain(SETUP_CLIENT_META[client].configPath);
      expect(html).toContain('bureauhaus service install');
      expect(html).toContain('bureauhaus service status');
      expect(html).toContain('bureauhaus projects add /path/to/repo --use');
      expect(html).toContain('bureauhaus update');
      expect(html).toContain('Send Back with Feedback');
      expect(html).toContain('heartbeat');
      for (const role of STABLE_ROLE_NAMES) {
        expect(html).toContain(role);
      }
      expect(html).toContain('Copy');
    }
  });

  it('builds and renders Docker / Remote Agent Streamable HTTP commands for non-loopback or hosted servers', () => {
    const remoteCmds = buildSetupCommands('antigravity', {
      serverUrl: 'https://bureauhaus.lan:8767/board?project=p1',
    });

    expect(remoteCmds.isNonLoopbackServer).toBe(true);
    expect(remoteCmds.serverOrigin).toBe('https://bureauhaus.lan:8767');
    expect(remoteCmds.remoteMcpConfigCommand).toBe(
      'b8s config antigravity --server-url https://bureauhaus.lan:8767/mcp --token <your-token> --write',
    );

    const html = renderToStaticMarkup(
      createElement(SetupGuideModal, {
        onClose: () => undefined,
        initialClient: 'antigravity',
        serverUrl: 'https://bureauhaus.lan:8767/',
        isHosted: true,
      }),
    );

    expect(html).toContain('Docker / Remote Agent (Streamable HTTP');
    expect(html).toContain(
      'b8s config antigravity --server-url https://bureauhaus.lan:8767/mcp --token &lt;your-token&gt; --write',
    );
    expect(html).toContain('claude');
    expect(html).toContain('codex');
    expect(html).toContain('gemini');
    expect(html).toContain('Streamable HTTP · Hosted');
  });
});
