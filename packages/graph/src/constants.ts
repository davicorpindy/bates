/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

export const GRAPH_CONSTANTS = {
  CW: 240,
  CH: 104,
  GAP_Y: 14,
  LANE_HEAD: 38,
  LANE_PAD: 14,
  LANE_GAP: 16,
  ARROW: 11,
  SLOT: 16,
  SLOT_GAP: 6,
  PORT_GAP: 12,
  PORT_MARGIN: 16,
  STUB: 44,
  FOLD_MIN: 3,
  UNGROUPED_PREFIX: 'G',
} as const;

/**
 * Group palette adapted from Kanvas v0.5.0; ordered to stay clear of state colors
 * across dark and light themes.
 */
export const GROUP_COLORS: readonly string[] = [
  '#6366f1',
  '#0ea5e9',
  '#14b8a6',
  '#f59e0b',
  '#ec4899',
  '#84cc16',
  '#a855f7',
  '#f43f5e',
  '#06b6d4',
  '#78716c',
  '#8c7f00',
  '#a15494',
  '#23876b',
  '#416cab',
  '#ba4e25',
  '#b56f78',
] as const;

export const UNGROUPED_COLOR = 'var(--faint)';
