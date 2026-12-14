import { BUREAUHAUS_CORE_VERSION } from '@bureauhaus/core';
import { BUREAUHAUS_EXPORT_VERSION } from '@bureauhaus/export';
import { BUREAUHAUS_MCP_VERSION } from '@bureauhaus/mcp';
import { BUREAUHAUS_POLICY_VERSION } from '@bureauhaus/policy';
import { BUREAUHAUS_RELEASE_VERSION } from '@bureauhaus/release';
import { BUREAUHAUS_SERVER_VERSION } from '@bureauhaus/server';

export const BUREAUHAUS_CLI_VERSION = BUREAUHAUS_CORE_VERSION;
export const BUREAUHAUS_PACKAGES = {
  core: BUREAUHAUS_CORE_VERSION,
  export: BUREAUHAUS_EXPORT_VERSION,
  policy: BUREAUHAUS_POLICY_VERSION,
  release: BUREAUHAUS_RELEASE_VERSION,
  mcp: BUREAUHAUS_MCP_VERSION,
  server: BUREAUHAUS_SERVER_VERSION,
} as const;
