import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  getInstructionStyleDirectives,
  resolveInstructionCompressionStyle,
  type InstructionCompressionStyle,
} from '@bates/policy';
import { z } from 'zod';

export const PSTACK_SKILLS = ['poteto-mode', 'how', 'unslop', 'principle-prove-it-works'] as const;
export type PstackSkill = typeof PSTACK_SKILLS[number];
const base = new URL('../../../vendor/pstack/', import.meta.url);
const manifest = z.object({
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  sha256: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
}).parse(JSON.parse(readFileSync(new URL('lock.json', base), 'utf8')));
export const PSTACK_REVISION = manifest.revision;

function readPinned(file: string): string {
  const content = readFileSync(new URL(file, base));
  if (createHash('sha256').update(content).digest('hex') !== manifest.sha256[file]) {
    throw new Error(`pstack integrity check failed for ${file}`);
  }
  return content.toString('utf8');
}

export function skillFiles(name: PstackSkill): Record<string,string> {
  const files: Record<string,string> = {
    'SKILL.md': readPinned(`skills/${name}/SKILL.md`),
    LICENSE: readPinned('LICENSE'),
  };
  if (name === 'poteto-mode') files['worker.md'] = readPinned('skills/poteto-mode/worker.md');
  return files;
}

export function registerPstack(
  server: McpServer,
  compressionStyle?: InstructionCompressionStyle,
): void {
  const style = resolveInstructionCompressionStyle(undefined, compressionStyle);
  const styleDirectives = getInstructionStyleDirectives(style);

  server.registerPrompt('poteto-agent', {
    description: 'Brief a Bates subagent for one task using the pinned worker instructions.',
    argsSchema: { task: z.string().trim().min(1).max(4096) },
  }, ({ task }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          'You are poteto-agent, a Bates subagent. Follow operator and host constraints first.',
          'Use a distinct stable agent_id per concurrent worker and a fresh session_id each run.',
          'On `claim_task` pass a short first-name `display_name` once; keep it separate from `agent_model`.',
          readPinned('skills/poteto-mode/worker.md'),
          'Use pstack_skill with name poteto-mode for the session guide. Report evidence and avoid unrelated edits.',
          'Call `post_progress` (summary + `percent_complete`) at least every ~90 s and at each milestone; heartbeats alone show no progress.',
          ...styleDirectives,
          task,
        ].join('\n\n'),
      },
    }],
  }));
  server.registerTool('pstack_skill', {
    description: 'List bundled pstack skills or supply name to load the skill, license and worker instructions offline. Returns files for client-side installation. Never writes to the server.',
    inputSchema: { name: z.enum(PSTACK_SKILLS).optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({name}) => {
    const bundle = name
      ? { revision: PSTACK_REVISION, name, files: skillFiles(name) }
      : { revision: PSTACK_REVISION, skills: PSTACK_SKILLS };
    return { content: [{type:'text', text: JSON.stringify(bundle)}] };
  });
  for (const name of PSTACK_SKILLS) {
    server.registerResource(name, `pstack://skills/${name}`, {
      mimeType: 'text/markdown', description: `Pinned pstack ${name} instructions`,
    }, uri => ({
      contents: [{uri: uri.href, mimeType: 'text/markdown', text: readPinned(`skills/${name}/SKILL.md`)}],
    }));
  }
}
