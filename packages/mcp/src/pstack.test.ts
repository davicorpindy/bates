import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { createBureauhausMcpServer } from './server-factory.js';
import { PSTACK_SKILLS, PSTACK_REVISION } from './pstack.js';

it.each(['0','1'])('serves offline pstack with default guidance set to %s', async mode => {
  vi.stubEnv('BUREAUHAUS_POTETO_MODE',mode);
  const server = createBureauhausMcpServer(undefined);
  const client = new Client({name:'codex', version:'1'});
  const [left,right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left);
    await client.connect(right);
    expect(client.getInstructions()?.includes('poteto-agent')).toBe(mode === '1');
    const list = await client.callTool({name:'pstack_skill',arguments:{}});
    expect(JSON.stringify(list.content)).toContain(PSTACK_REVISION);
    for (const name of PSTACK_SKILLS) {
      const result = await client.callTool({name:'pstack_skill',arguments:{name}});
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result.content)).toContain('MIT License');
      if (name === 'poteto-mode') expect(JSON.stringify(result.content)).toContain('worker.md');
      const doc = await client.readResource({uri:`pstack://skills/${name}`});
      const item = doc.contents[0];
      expect(item && 'text' in item && item.text).toContain(`name: ${name}`);
    }
    const brief = await client.getPrompt({name:'poteto-agent', arguments:{task:'Check the studio'}});
    expect(JSON.stringify(brief.messages)).toContain('Check the studio');
    expect(JSON.stringify(brief.messages)).toContain('operator');
    expect(JSON.stringify(brief.messages)).toContain('post_progress');
    expect(JSON.stringify(brief.messages)).toContain('~90 s');
    expect(JSON.stringify(brief.messages)).toContain(
      'On `claim_task` pass a short first-name `display_name` once; keep it separate from `agent_model`.',
    );
    const invalid = await client.callTool({name:'pstack_skill',arguments:{name:'../bad'}});
    expect(invalid.isError).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await client.close();
    await server.close();
  }
});
