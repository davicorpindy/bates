#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

DEFAULT_SOURCE="/Users/walter/Projects/bureauhaus-kanban/board.json"
DEFAULT_DB="${REPO_ROOT}/.bureauhaus/bureauhaus.db"
CLI_ENTRY="${REPO_ROOT}/packages/cli/dist/index.js"

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<EOF
Usage: $(basename "$0") [source_board_json] [target_db_path]

Migrate a /project-kanban board.json into a local Bureauhaus SQLite database.

Defaults:
  source_board_json  ${DEFAULT_SOURCE}
  target_db_path     ${DEFAULT_DB}
EOF
  exit 0
fi

SOURCE_JSON="${1:-${BUREAUHAUS_KANBAN_SOURCE:-${DEFAULT_SOURCE}}}"
DB_PATH="${2:-${BUREAUHAUS_DB:-${DEFAULT_DB}}}"

if [[ ! -f "${CLI_ENTRY}" ]]; then
  echo "Error: built CLI not found at ${CLI_ENTRY}. Run 'npm run build' first." >&2
  exit 1
fi

if [[ ! -f "${SOURCE_JSON}" ]]; then
  echo "Error: source board.json not found at ${SOURCE_JSON}" >&2
  exit 1
fi

if [[ ! -f "${DB_PATH}" ]]; then
  echo "Initializing Bureauhaus database at ${DB_PATH}..."
  node "${CLI_ENTRY}" init --dir "${REPO_ROOT}" --db "${DB_PATH}" --name "Bureauhaus"
fi

echo "Importing ${SOURCE_JSON} into ${DB_PATH}..."
node "${CLI_ENTRY}" import --from-project-kanban "${SOURCE_JSON}" --db "${DB_PATH}"

echo ""
echo "Current Bureauhaus board status:"
node "${CLI_ENTRY}" status --db "${DB_PATH}"
