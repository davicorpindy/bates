import {
  ResourceTemplate,
  type McpServer,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { GetPolicyOutput, Store } from '@bureauhaus/core';

function decodeCardId(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value.length === 0) {
    throw new McpError(ErrorCode.InvalidParams, 'Missing card id in resource URI');
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function formatPolicyMarkdown(policy: GetPolicyOutput): string {
  const lines: string[] = [
    '# Bureauhaus Active Policy',
    '',
    `source_hash: ${policy.source_hash ?? 'none'}`,
  ];
  if (policy.truncated) {
    lines.push('truncated: true');
  }
  lines.push('');

  if (policy.rules.length === 0) {
    lines.push('_No active policy rules._');
    return lines.join('\n');
  }

  for (const rule of policy.rules) {
    const scopeLabel =
      rule.scope_target !== null ? `${rule.scope}:${rule.scope_target}` : rule.scope;
    const reviewSuffix =
      rule.review_after !== null ? ` (review_after: ${rule.review_after})` : '';
    lines.push(
      `- **[${scopeLabel}] ${rule.rule_kind} \`${rule.rule_key}\`**: ${rule.rule_value} — _${rule.title}_${reviewSuffix}`,
    );
  }

  return lines.join('\n');
}

/**
 * Registers Bureauhaus board and policy MCP resources on an McpServer instance.
 */
export function registerBureauhausResources(server: McpServer, store: Store): void {
  server.registerResource(
    'board-snapshot',
    'board://snapshot',
    {
      title: 'Board Snapshot',
      description: 'Compact JSON snapshot of board state, counts, and active agents.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snapshot = await store.getBoardSnapshot({
        include_done: false,
        max_tokens: 4000,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(snapshot),
          },
        ],
      };
    },
  );

  const cardTemplate = new ResourceTemplate('board://card/{id}', {
    list: async () => {
      const cards = await store.listCards();
      return {
        resources: cards.map((card) => ({
          uri: `board://card/${encodeURIComponent(card.id)}`,
          name: card.title,
          description: `[${card.column}] ${card.priority} (${card.id})`,
          mimeType: 'application/json',
        })),
      };
    },
  });

  server.registerResource(
    'board-card',
    cardTemplate,
    {
      title: 'Board Card',
      description:
        'Card details including unresolved dependencies, active lease, receipts, and artifacts.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const cardId = decodeCardId(variables.id);
      const card = await store.getCard(cardId);
      if (!card) {
        throw new McpError(ErrorCode.InvalidParams, `Card '${cardId}' not found`);
      }

      const [blocked_by, active_lease, receipts, artifacts] = await Promise.all([
        store.getBlockedBy(card.id),
        store.getActiveLease(card.id),
        store.listReceipts(card.id),
        store.listArtifacts(card.id),
      ]);

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({
              card,
              blocked_by,
              active_lease,
              receipts,
              artifacts,
            }),
          },
        ],
      };
    },
  );

  server.registerResource(
    'policy-agents-md',
    'policy://agents-md',
    {
      title: 'Policy Rules (AGENTS.md)',
      description: 'Concise Markdown compilation of active scoped policy rules.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const policy = await store.getPolicy();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: formatPolicyMarkdown(policy),
          },
        ],
      };
    },
  );
}
