import { BUREAUHAUS_CORE_VERSION } from '@bureauhaus/core';
import { BUREAUHAUS_MCP_VERSION } from '@bureauhaus/mcp';

export const BUREAUHAUS_SERVER_VERSION =
  BUREAUHAUS_CORE_VERSION === BUREAUHAUS_MCP_VERSION ? BUREAUHAUS_CORE_VERSION : '0.1.0-dev';

export * from './security.js';
export * from './artifacts.js';
export * from './sse.js';
export * from './project-manager.js';
export * from './server.js';
