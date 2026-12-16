export const BATES_SKILL_NAME = 'bates' as const;

export const BATES_SKILL_MD = `---
name: bates
description: Plan and track work on the project's Bates board (.bates/bates.db), which you share with a human who approves proposals and reviews finished tasks. Use when the user mentions the board, Bates, b8s, tasks, planning, "what's next", or a task ID such as SM-01 or card_123.
license: Apache-2.0 AND MIT
---

<!--
SPDX-License-Identifier: Apache-2.0 AND MIT
Adapted from XMihura/Kanvas (Copyright (c) 2026 XMihura, MIT) — see THIRD_PARTY_NOTICES.md.
-->

# Bates (\`b8s\`)

The board lives in \`.bates/bates.db\` at the project root. Change it only through the \`b8s\` CLI or Bates MCP tools—never edit SQLite files by hand. The CLI enforces workflow guards, optimistic concurrency, dependency cycles, and human approval boundaries.

## Workflow

\`\`\`text
proposed (backlog) -> todo (ready) -> doing (in_progress) -> review -> done
\`\`\`

| State | Moved there by | Meaning |
|---|---|---|
| \`proposed\` (\`backlog\`) | you (\`propose\`, \`batch\`) | Idea waiting for human approval |
| \`todo\` (\`ready\`) | the human | Approved. Shown as **blocked** while any dependency is unfinished |
| \`doing\` (\`in_progress\`) | you (\`start\`), or the human | In progress (\`started_by\` records who started it) |
| \`review\` | you (\`finish -m "..."\`) | Waiting for the human to verify and accept |
| \`done\` | the human (or Verified YOLO intermediate) | Accepted and complete |

- **Proposal vs. Approved boundary (\`proposed\` vs \`todo\`):** You may freely \`edit\`, \`withdraw\`, or \`undepend\` tasks while they are \`proposed\`. Once the human approves a proposal to \`todo\`, you **cannot** rewrite its title or description—if scope needs to change, add a \`note\` or \`propose\` a follow-up task and ask the human.
- **Ownership (\`started_by\`):** A task started by \`human\` belongs to them unless they ask you to take over (\`b8s start ID --takeover -m "Plan: ..."\`). A task claimed by another agent stays with that agent.
- **Verified YOLO:** Only the human enables YOLO (\`yolo\` or \`yolo_before\` stop-before) on the board. When finishing an intermediate task under YOLO (\`b8s finish ID -m "..." --commit <sha> --branch <branch>\`), it auto-moves to \`done\` only when Decision gates and Git receipt verification pass; otherwise it fails closed into \`review\` with a diagnostic note for the human. The final YOLO target task always goes to \`review\`.

## Session Protocol

1. **Read the board:** Run \`b8s status\` (or query MCP \`board_snapshot\` / \`next_task\`). Surface pending \`review\` items, ready work, blocked items, open \`(waiting for human)\` questions, and pending decisions.
2. **Start a task:** Run \`b8s start <ID> -m "Plan: ..."\`. Read the description and all notes before changing code.
3. **Work & report:** Record findings with \`b8s note <ID> "..."\`. Propose newly discovered follow-up work with \`b8s propose "<title>" --deps <ID>\` (never silently expand scope).
4. **Ask and stop:** When you need a human answer before continuing, run \`b8s ask <ID> "<question>"\`, ask the same question in chat, and **stop**. The task stays in \`waiting_for_human\` until a reply note (\`b8s note <ID> "..."\`) clears the wait.
5. **Finish:** Run \`b8s finish <ID> -m "<summary>"\` (add \`--commit\` and \`--branch\` to attach a Git proof-of-work receipt, especially for Verified YOLO). Write a human-decidable summary, tell the user what is ready for review (or what auto-completed under YOLO), and stop unless continuing an unblocked YOLO chain.

To pause work mid-task, run \`b8s pause <ID> -m "Where I left off and why"\`.

## Planning (\`propose\` & \`batch\`)

Explore existing code and board state first, then propose a plan atomically via \`batch\`:

\`\`\`bash
b8s batch <<'EOF'
{
  "groups": [
    { "name": "State Machine", "prefix": "SM" },
    "Verification"
  ],
  "tasks": [
    {
      "title": "Validate transition guards",
      "group": "SM",
      "desc": "Reject invalid column transitions with explicit error codes; verified by unit tests."
    },
    {
      "title": "End-to-end transition suite",
      "group": "Verification",
      "deps": ["Validate transition guards"]
    }
  ]
}
EOF
\`\`\`

- \`deps\` / \`depends_on\` accepts existing card IDs, display IDs (\`SM-01\`), or titles of earlier tasks in the same batch.
- Write each \`desc\` so the human can decide: state what it achieves and what "finished" means.

## Groups & Workstreams

Keep Graph lanes clean by assigning every planned or created task to a workstream group instead of leaving it in \`Ungrouped\`:

1. **Inspect existing groups first:** Check \`b8s status\` or MCP \`board_snapshot.groups\` (\`id\`, \`name\`, \`prefix\`) before creating tasks.
2. **Reuse or create clean prefixes:** Reuse matching workstreams when they exist, or create a concise 2–6 character uppercase prefix (e.g., \`UI\`, \`AUTH\`, \`API\`, \`CORE\`, \`QA\`) via \`b8s add-group\` or MCP \`create_group\`.
3. **Always pass the group:** Set \`group\` / \`group_id\` / \`group_prefix\` or \`--group\` on \`create_task\`, \`propose_task\`, \`batch_propose\`, and \`b8s propose\` (\`auto_group\` infers obvious domains when omitted, unless \`auto_group: false\`). Avoid leaving planned tasks in \`Ungrouped\`.

## Writing for the Human

The human decides whether to approve a proposal, accept finished work, or answer a question without your session context:

- **Open with the decision:** Start proposals with what it achieves; start summaries with what now works or changed for the user.
- **Make checks explicit:** Put what to verify, try, or decide right up front.
- **No dead-ends or padding:** Omit failed attempts, file-by-file narration, and diligence filler—keep summaries crisp and factual.
- **Product first:** Name user-visible behavior before internal file paths or symbol names.

## Command Reference

Sign agent actions with \`--as <name>\` (or set \`BATES_AGENT=<name>\`). All commands support \`--db <path>\` and \`--json\`; text commands support \`--stdin\` and \`--file <path>\`.

| Command | Purpose |
|---|---|
| \`b8s status\` | Board column counts and active leases |
| \`b8s add-group <name> [--prefix XX]\` | Create a task group (idempotent by name) |
| \`b8s propose <title> [--group XX] [--desc D] [--deps A,B]\` | Propose a new task in \`proposed\` (\`backlog\`) |
| \`b8s batch [--file path \\| --stdin]\` | Atomically propose groups and tasks from JSON |
| \`b8s edit <id> [--title T] [--desc D] [--group XX]\` | Revise a \`proposed\` task (blocked after approval) |
| \`b8s withdraw <id...>\` | Withdraw \`proposed\` task(s) |
| \`b8s depend <id> <dep_id...>\` | Add dependency edge(s) (cycle-checked) |
| \`b8s undepend <id> <dep_id...>\` | Remove dependency edge(s) |
| \`b8s start <id> [-m "Plan: ..."] [--takeover]\` | Claim and start a ready task |
| \`b8s pause <id> [-m "reason"]\` | Release claim back to \`ready\` (\`todo\`) |
| \`b8s finish <id> -m "summary" [--commit sha] [--branch br]\` | Finish task to \`review\` (or \`done\` under Verified YOLO) |
| \`b8s ask <id> <question>\` | Mark task waiting for human reply and stop |
| \`b8s note <id> <text> [--kind note\\|plan\\|summary]\` | Append note (clears \`waiting_for_human\` if non-question) |
| \`b8s attach <id> <filePath> [-m "note"]\` | Attach validated image (\`<= 10 MiB\`, no SVG) or file |
| \`b8s close [boardSlugOrPath]\` | Remove project entry from registry without deleting DB |
`;
