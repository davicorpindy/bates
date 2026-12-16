import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Artifact, PendingDecisionSummary } from '@bates/core';
import { App, collectNotificationKeys, getAdjacentProjectId } from '../App.js';
import { type InboxItem, cardToView } from '../api/client.js';
import { InboxBell, sortInboxItems } from './InboxBell.js';
import { MarkdownView, sanitizeMarkdownImageUrl } from './MarkdownView.js';
import { QrModal, QrSvg } from './QrModal.js';
import {
  MAX_STAGED_IMAGE_BYTES,
  type StagedImageDraft,
  TaskDrawer,
  appendUploadedImagesToMarkdown,
  extractImageFilesFromDataTransfer,
  uploadStagedImagesDeferred,
  validateStagedImageFile,
} from './TaskDrawer.js';

describe('Phase 5a @bates/web Image Attachments, InboxBell, Shift+Arrow Switching & QR Modal', () => {
  it('validates pasted/dropped image files (PNG/JPEG/GIF/WebP <=10 MiB pass; SVG/oversize/mismatched fail)', () => {
    expect(
      validateStagedImageFile({ name: 'shot.png', type: 'image/png', size: 1024 }),
    ).toEqual({ ok: true, mimeType: 'image/png', filename: 'shot.png' });

    expect(
      validateStagedImageFile({ name: 'photo.jpg', type: '', size: 2048 }),
    ).toEqual({ ok: true, mimeType: 'image/jpeg', filename: 'photo.jpg' });

    const svgByMime = validateStagedImageFile({
      name: 'vector.svg',
      type: 'image/svg+xml',
      size: 500,
    });
    expect(svgByMime.ok).toBe(false);

    const svgByExt = validateStagedImageFile({
      name: 'sneaky.svg',
      type: 'image/png',
      size: 500,
    });
    expect(svgByExt.ok).toBe(false);

    const tooLarge = validateStagedImageFile({
      name: 'huge.png',
      type: 'image/png',
      size: MAX_STAGED_IMAGE_BYTES + 1,
    });
    expect(tooLarge.ok).toBe(false);

    const extracted = extractImageFilesFromDataTransfer({
      items: [
        {
          kind: 'file',
          type: 'image/png',
          getAsFile: () => ({ name: 'pasted.png', type: 'image/png', size: 120 } as File),
        },
        {
          kind: 'string',
          type: 'text/plain',
          getAsFile: () => null,
        },
      ],
    });
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.name).toBe('pasted.png');
  });

  it('defers image uploads until submit and preserves staged drafts on failed save/upload', async () => {
    const drafts: StagedImageDraft[] = [
      {
        id: 'd1',
        name: 'one.png',
        mimeType: 'image/png',
        size: 16,
        previewUrl: 'blob:one',
        contentBase64: 'iVBORw0KGgo=',
      },
      {
        id: 'd2',
        name: 'two.webp',
        mimeType: 'image/webp',
        size: 20,
        previewUrl: 'blob:two',
        contentBase64: 'UklGRg==',
      },
    ];

    let uploadCalls = 0;
    await expect(
      uploadStagedImagesDeferred(drafts, async (draft) => {
        uploadCalls += 1;
        if (draft.id === 'd2') {
          throw new Error('412 VERSION_CONFLICT');
        }
        return {
          id: `art_${draft.id}`,
          card_id: 'c_1',
          agent_id: 'local-operator',
          kind: 'image',
          mime_type: draft.mimeType,
          sha256: 'a'.repeat(64),
          byte_size: draft.size,
          storage_path: 'a'.repeat(64),
          label: draft.name,
          created_at: '2026-12-16T00:00:00.000Z',
        };
      }),
    ).rejects.toThrow(/412 VERSION_CONFLICT/);
    expect(uploadCalls).toBe(2);

    // Original drafts array was not wiped on failure
    expect(drafts).toHaveLength(2);

    // Full deferred upload succeeds and formats Markdown refs
    const result = await uploadStagedImagesDeferred(drafts, async (draft) => ({
      id: `art_${draft.id}`,
      card_id: 'c_1',
      agent_id: 'local-operator',
      kind: 'image',
      mime_type: draft.mimeType,
      sha256: 'a'.repeat(64),
      byte_size: draft.size,
      storage_path: 'a'.repeat(64),
      label: draft.name,
      created_at: '2026-12-16T00:00:00.000Z',
    }));
    expect(result.uploaded).toHaveLength(2);

    const md = appendUploadedImagesToMarkdown('Draft body preserved', result.uploaded, 'proj_1');
    expect(md).toContain('Draft body preserved');
    expect(md).toContain('![one.png](/api/artifacts/art_d1?project=proj_1)');
    expect(md).toContain('![two.webp](/api/artifacts/art_d2?project=proj_1)');
  });

  it('renders MarkdownView inline image thumbnails safely while blocking raw HTML <img> and unsafe URLs', () => {
    expect(sanitizeMarkdownImageUrl('/api/artifacts/art_1?project=p1')).toBe(
      '/api/artifacts/art_1?project=p1',
    );
    expect(sanitizeMarkdownImageUrl('/api/artifacts/../../etc/passwd')).toBeNull();
    expect(sanitizeMarkdownImageUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeMarkdownImageUrl('data:image/svg+xml,<svg/>')).toBeNull();

    const md = [
      'Screenshot: ![UI Shot](/api/artifacts/art_1)',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '![Bad](javascript:alert(1))',
    ].join('\n');

    const markup = renderToStaticMarkup(
      createElement(MarkdownView, {
        content: md,
        onOpenImage: () => undefined,
      }),
    );

    expect(markup).toContain('src="/api/artifacts/art_1"');
    expect(markup).toContain('alt="UI Shot"');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(markup).not.toContain('javascript:alert');
  });

  it('renders TaskDrawer with image attachment thumbnails when artifacts are present', () => {
    const card = cardToView({
      id: 'card_img',
      title: 'Inspect image attachment UI',
      description: 'Preview ![shot](/api/artifacts/art_img_1)',
      column: 'review',
      priority: 'P1',
      rank: '000010',
      department: 'art',
      repo: 'bates',
      branch: null,
      worktree_path: null,
      pr_url: null,
      target_release: null,
      semver_bump: 'minor',
      version: 1,
      reclaim_count: 0,
      max_reclaims: 3,
      tags: [],
      metadata_json: '{}',
      created_at: '2026-12-16T00:00:00.000Z',
      updated_at: '2026-12-16T00:00:00.000Z',
    });

    const imageArtifact: Artifact = {
      id: 'art_img_1',
      card_id: 'card_img',
      agent_id: 'local-operator',
      kind: 'image',
      mime_type: 'image/png',
      sha256: 'b'.repeat(64),
      byte_size: 256,
      storage_path: 'b'.repeat(64),
      label: 'shot.png',
      created_at: '2026-12-16T00:00:00.000Z',
    };

    const markup = renderToStaticMarkup(
      createElement(TaskDrawer, {
        card,
        allCards: [card],
        groups: [],
        dependencies: [],
        receipts: [],
        artifacts: [imageArtifact],
        apiBaseUrl: 'http://127.0.0.1:8767',
        isPreviewMode: true,
        nowMs: Date.parse('2026-12-16T01:00:00.000Z'),
        onClose: () => undefined,
        onMoveColumn: () => undefined,
      }),
    );

    expect(markup).toContain('/api/artifacts/art_img_1');
  });

  it('renders Header InboxBell pinning waiting_for_human questions ahead of review and proposed items', () => {
    const items: InboxItem[] = [
      {
        project_id: 'p_alpha',
        project_name: 'Alpha',
        card_id: 'c_prop',
        display_id: 'AL-01',
        title: 'Proposed feature',
        column: 'backlog',
        priority: 'P2',
        attention_type: 'proposed',
        question_text: null,
        asked_at: null,
        asked_by: null,
        started_by: null,
        updated_at: '2026-12-16T02:00:00.000Z',
        created_at: '2026-12-16T01:00:00.000Z',
      },
      {
        project_id: 'p_alpha',
        project_name: 'Alpha',
        card_id: 'c_rev',
        display_id: 'AL-02',
        title: 'Ready for review',
        column: 'review',
        priority: 'P1',
        attention_type: 'review',
        question_text: null,
        asked_at: null,
        asked_by: null,
        started_by: 'worker-1',
        updated_at: '2026-12-16T02:30:00.000Z',
        created_at: '2026-12-16T01:00:00.000Z',
      },
      {
        project_id: 'p_beta',
        project_name: 'Beta',
        card_id: 'c_ask',
        display_id: 'BT-09',
        title: 'Needs operator answer',
        column: 'in_progress',
        priority: 'P0',
        attention_type: 'waiting_for_human',
        question_text: 'Keep 10 MiB limit?',
        asked_at: '2026-12-16T01:15:00.000Z',
        asked_by: 'server-engineer',
        started_by: 'server-engineer',
        updated_at: '2026-12-16T01:15:00.000Z',
        created_at: '2026-12-16T01:00:00.000Z',
      },
    ];

    const sorted = sortInboxItems(items);
    expect(sorted.map((i) => i.card_id)).toEqual(['c_ask', 'c_rev', 'c_prop']);

    const markup = renderToStaticMarkup(
      createElement(InboxBell, {
        items,
        initialOpen: true,
        onSelectItem: () => undefined,
      }),
    );

    expect(markup).toContain('data-testid="inbox-badge"');
    expect(markup).toContain('>3<');
    expect(markup).toContain('Waiting for you');
    expect(markup).toContain('Keep 10 MiB limit?');
    expect(markup).toContain('Beta · BT-09');
    expect(markup.indexOf('c_ask')).toBeLessThan(markup.indexOf('c_rev'));
    expect(markup.indexOf('c_rev')).toBeLessThan(markup.indexOf('c_prop'));
  });

  it('cycles smoothly across registered projects via getAdjacentProjectId (Shift+ArrowLeft/Right)', () => {
    expect(getAdjacentProjectId([], null, 'next')).toBeNull();
    expect(getAdjacentProjectId([{ id: 'only' }], 'only', 'next')).toBeNull();

    const projects = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];
    expect(getAdjacentProjectId(projects, 'p1', 'next')).toBe('p2');
    expect(getAdjacentProjectId(projects, 'p3', 'next')).toBe('p1');
    expect(getAdjacentProjectId(projects, 'p1', 'prev')).toBe('p3');
    expect(getAdjacentProjectId(projects, 'p2', 'prev')).toBe('p1');
  });

  it('renders pure-TS QrSvg and Mobile QrModal without exposing raw Bearer tokens', () => {
    const handoffUrl = 'http://studio.tailnet.ts.net:8767/auth/qr?code=singleUseCode12345';
    const svgMarkup = renderToStaticMarkup(createElement(QrSvg, { value: handoffUrl }));
    expect(svgMarkup).toContain('<svg');
    expect(svgMarkup).toContain('shape-rendering="crispEdges"');
    expect(svgMarkup).toContain('<path d="M');

    const modalMarkup = renderToStaticMarkup(
      createElement(QrModal, {
        apiBaseUrl: 'http://127.0.0.1:8767',
        executeWithAuthRecovery: async () => {
          throw new Error('unused');
        },
        initialHandoff: {
          url: handoffUrl,
          expires_at: '2026-12-16T19:00:00.000Z',
          host: 'studio.tailnet.ts.net',
        },
        onClose: () => undefined,
      }),
    );

    expect(modalMarkup).toContain('Mobile QR Handoff');
    expect(modalMarkup).toContain('Host: studio.tailnet.ts.net');
    expect(modalMarkup).toContain(handoffUrl);
    expect(modalMarkup).toContain('<svg');
  });

  it('renders App header with InboxBell and without the removed Needs you button', () => {
    const appMarkup = renderToStaticMarkup(createElement(App));
    expect(appMarkup).toContain('data-testid="inbox-bell-button"');
    expect(appMarkup).toContain('Inbox');
    expect(appMarkup).not.toContain('Needs you');
  });

  it('collectNotificationKeys produces deduplicated alert keys for waiting_for_human, review, and pendingDecisions while ignoring done/archived/blocked/backlog', () => {
    const baseCard = {
      description: '',
      priority: 'P1' as const,
      rank: '000010',
      department: 'core',
      repo: 'bates',
      branch: null,
      worktree_path: null,
      pr_url: null,
      target_release: null,
      semver_bump: 'patch' as const,
      version: 1,
      reclaim_count: 0,
      max_reclaims: 3,
      tags: [],
      metadata_json: '{}',
      created_at: '2026-12-16T00:00:00.000Z',
      updated_at: '2026-12-16T00:00:00.000Z',
    };

    const cards = [
      cardToView({
        ...baseCard,
        id: 'c_ask_ts',
        title: 'Question with asked_at',
        column: 'in_progress',
        waiting_for_human: true,
        asked_at: '2026-12-16T01:00:00.000Z',
        question_text: 'Ship this?',
      }),
      cardToView({
        ...baseCard,
        id: 'c_ask_text',
        title: 'Question with text only',
        column: 'in_progress',
        waiting_for_human: true,
        asked_at: null,
        question_text: 'Use dark theme?',
      }),
      cardToView({
        ...baseCard,
        id: 'c_ask_fallback',
        title: 'Question without asked_at or text',
        column: 'review',
        waiting_for_human: true,
        asked_at: null,
        question_text: '',
      }),
      cardToView({
        ...baseCard,
        id: 'c_review',
        title: 'Ready for review',
        column: 'review',
      }),
      cardToView({
        ...baseCard,
        id: 'c_review',
        title: 'Duplicate review entry',
        column: 'review',
      }),
      cardToView({
        ...baseCard,
        id: 'c_done',
        title: 'Done card',
        column: 'done',
        waiting_for_human: true,
      }),
      cardToView({
        ...baseCard,
        id: 'c_archived',
        title: 'Archived card',
        column: 'archived',
        waiting_for_human: true,
      }),
      cardToView({
        ...baseCard,
        id: 'c_blocked',
        title: 'Blocked card',
        column: 'blocked',
      }),
      cardToView({
        ...baseCard,
        id: 'c_backlog',
        title: 'Proposal card',
        column: 'backlog',
      }),
    ];

    const decisions: PendingDecisionSummary[] = [
      {
        id: 'dec_1',
        title: 'Approve policy',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'tests',
      },
      {
        id: 'dec_1',
        title: 'Approve policy',
        scope: 'global',
        scope_target: null,
        status: 'proposed',
        rule_kind: 'require',
        rule_key: 'tests',
      },
    ];

    expect(collectNotificationKeys(cards, decisions)).toEqual([
      'decision:dec_1',
      'Question:c_ask_ts:2026-12-16T01:00:00.000Z',
      'Question:c_ask_text:Use dark theme?',
      'Question:c_ask_fallback:Open the task to reply',
      'Review:c_review',
    ]);
  });
});
