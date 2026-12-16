import { BATES_CORE_VERSION } from '@bates/core';
import { BATES_MCP_VERSION } from '@bates/mcp';

export const BATES_SERVER_VERSION =
  BATES_CORE_VERSION === BATES_MCP_VERSION ? BATES_CORE_VERSION : '0.1.0-dev';

export * from './security.js';
export * from './artifacts.js';
export * from './sse.js';
export * from './project-manager.js';
export * from './server.js';
