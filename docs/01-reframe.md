# 01 — Reframe: Expert Vocabulary, Blind Spots & Target Control Plane

*Source grounding: `/in-your-own-words` + `pstack` `/reframe` applied to `docs/00-research-brief.html` and the operator brief.*

---

## 1. `/in-your-own-words` — Goal & Constraints

You are building **Bureauhaus** (matching workspace `/Users/walter/Projects/bureauhaus`): a local-first, passive, pull-based **control plane for multi-vendor coding agents** (Claude Code, Codex, Gemini, Antigravity) that replaces fragile Markdown plans and supersedes `/project-kanban` scripts.

- **Core product:** Agents pull unblocked work over MCP via leased claims and cannot close a card without verifiable proof-of-work receipts; humans govern cards, policy rules (compiled into `AGENTS.md` + `CLAUDE.md`/`GEMINI.md` shims), and Smart SemVer releases from a dark-matte ops board and an ambient modern hi-bit pixel-art studio view.
- **Core process:** Until Bureauhaus reaches Step 3 (self-hosting cutover, card `t_012`), **every task, wave, and operator gate is tracked in `/Users/walter/Projects/bureauhaus-kanban`** (port `8766`). The PM/Architect acts strictly as coordinator (plan, coordinate, verify read-only), fanning out maximum parallel **cheap subagents** (`flash` / `flash_lite`) across disjoint worktrees, reserving **Neon (`pro`)** strictly for core contract architecture and visual/pixel design.

---

## 2. Ambiguity Check (3 Distinct Problems Bundled in the Brief)

The research brief names three distinct systems problems underneath the Kanban and Studio UI:

1. **Distributed Work-Lease Coordinator** — *Sign:* two subagents claiming the same task, crashed sessions holding zombies, or stale agents overwriting reclaimed work after compaction.
2. **Verifiable Attestation Ledger** — *Sign:* agents marking cards "done" on persuasive prose without machine-checkable commits, diffstats, test exit codes, or visual artifacts.
3. **Declarative Policy Control Plane** — *Sign:* conflicting instructions across `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`, silent drift from hand-edits, or rules exceeding Codex's 32 KiB ceiling.

**Target problem selected:** **Event-Sourced Agent Control Plane** unifying all three over a single append-only causal log. Both the Kanban board and the Pixel Studio are pure CQRS read-model projections over this core—getting the core invariants right determines whether the UI and studio remain honest.

---

## 3. 10 Ranked Expert Terms (Ordered by Architectural Impact)

| # | Term | Plain Meaning | Part of Brief It Names | Verified Reference | What It Lets You Ask an Agent For |
|---|---|---|---|---|---|
| 1 | **Fencing Token** | A monotonically increasing integer issued per lease and checked on every write so a stale worker waking up after timeout cannot corrupt a reclaimed resource. | Claim leases + stale auto-release | Martin Kleppmann, [*How to do distributed locking*](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) | "Require `lease_token` on `heartbeat`, `post_progress`, and `complete_task`; reject stale tokens with `409 LEASE_SUPERSEDED`." |
| 2 | **Event Sourcing** | Capturing every state transition as an immutable append-only log entry rather than mutating rows in place. | Actor-typed activity log (`user\|agent\|system`) + SSE stream | Martin Fowler, [*Event Sourcing*](https://martinfowler.com/eaaDev/EventSourcing.html) | "Make `events` the single write ledger with monotonic `seq` driving `Last-Event-ID` SSE replay." |
| 3 | **CQRS Read-Model Projection** | Deriving specialized read views from the write event log without coupling view state to mutation logic. | Ops Board, Pixel Studio, Release Changelog, and Git Export sharing one state | Martin Fowler, [*CQRS*](https://martinfowler.com/bliki/CQRS.html) | "Derive studio seat states, card columns, and release notes as pure projections over the event stream." |
| 4 | **Provenance Attestation** | A structured statement binding an output subject (commit SHA, branch, artifact digest) to verifiable execution evidence (command, exit code, diffstat). | Proof-of-work receipts required by `complete_task` | [*in-toto Attestation Framework*](https://github.com/in-toto/attestation) & [*SLSA Provenance v1.0*](https://slsa.dev/spec/v1.0/provenance) | "Reject `complete_task` unless a valid receipt attestation passes schema and local `git` verification." |
| 5 | **Visibility Timeout & Activity Heartbeating** | Hiding a claimed unit of work from other consumers for a bounded lease window that only extends when the worker sends liveness heartbeats carrying progress payloads. | `claim_task` lease + `heartbeat` with artifact attachment | AWS SQS [*Visibility Timeout*](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html) & Temporal [*Long-Running Activities*](https://docs.temporal.io/encyclopedia/long-running-activities) | "Auto-release expired claims via a sweeper event and attach latest artifact metadata to every heartbeat." |
| 6 | **Level-Triggered Reconciliation Loop** | Continuously comparing declared desired state against observed actual state on disk instead of relying on one-shot edge triggers. | Keeping `AGENTS.md`/shims and exported card files in sync with SQLite | Kubernetes [*Controllers*](https://kubernetes.io/docs/concepts/architecture/controller/) | "Implement a level-triggered reconciler that hashes disk outputs against desired state and opens a Drift Decision Card on mismatch." |
| 7 | **Admission Control (Policy-as-Code)** | Intercepting every state mutation through a decoupled policy evaluator before allowing the write to commit. | WIP limits, model-tier routing, budget caps, and `require: tests-before-done` rules | [*Open Policy Agent*](https://www.openpolicyagent.org) | "Run all active scoped Decision rules through an admission evaluator inside `claim_task` and `complete_task`." |
| 8 | **Fractional Indexing** | Lexicographic string rank keys (`"a0"`, `"a0V"`) that insert between any two items by mutating only one row/file instead of renumbering an entire column. | Card ordering in SQLite and git-diffable per-card exports | Evan Wallace, [*How Figma's multiplayer technology works*](https://madebyevan.com/figma/how-figmas-multiplayer-technology-works/) & [*rocicorp/fractional-indexing*](https://github.com/rocicorp/fractional-indexing) | "Store card column order as fractional-index strings so drag-and-drop touches 1 card file in Git." |
| 9 | **Optimistic Concurrency Control (`ETag` / `If-Match`)** | Versioning every mutable entity and rejecting updates whose precondition version no longer matches current state (`412 Precondition Failed`). | Multi-agent + human card updates without silent lost writes | HTTP RFC 9110 (`ETag` / `If-Match`) | "Require `expected_version` on card/decision edits and return `412` on concurrent mutation." |
| 10 | **DAG Topological Frontier** | Computing the set of ready tasks as nodes with zero unresolved `depends_on` edges, while rejecting dependency cycles on write. | Computed `Ready` column + `next_task` | Beads ([*gastownhall/beads*](https://github.com/gastownhall/beads)) | "Compute `Ready` dynamically from the acyclic `depends_on` graph and reject cycle-creating edges on `create_task`/update." |

---

## 4. Neighboring Fields (Cross-Pollination)

1. **CI/CD & Software Supply Chain (Buildkite / SLSA / in-toto):**
   - *Carries over:* Runner pools → Departments; job leases/heartbeats; machine-verified build attestations → Receipts.
   - *Breaks:* CI executes deterministic scripts; coding agents ask clarifying questions (`blocked` state) and propose new governance rules.
   - *Terms back:* Attestation, Runner Pool, Admission Gate, Artifact Digest.
2. **Distributed Job Queues & Workflow Engines (SQS / Temporal):**
   - *Carries over:* Visibility timeouts, heartbeats with progress payloads, fencing tokens, dead-letter thresholds for poison-pill tasks.
   - *Breaks:* Humans also read, edit, and PR-review plans directly in Git.
   - *Terms back:* Visibility Timeout, Fencing Token, Dead-Letter Cap, Idempotency Key.
3. **Kubernetes Control Planes & Policy Engines (K8s / OPA):**
   - *Carries over:* Desired-vs-actual reconciliation, hash-based drift detection, validating admission control.
   - *Breaks:* Kubernetes overwrites drift automatically; in Bureauhaus, human hand-edits to `AGENTS.md` or exported card files must **never** be silently clobbered—they open a Drift Decision Card.
   - *Terms back:* Level-Triggered Reconciler, Drift Detection, Admission Control.

---

## 5. Blind Spots Identified & Mitigated

1. **Zombie-agent corruption without fencing tokens:** Auto-releasing a stale lease is insufficient—if the original agent wakes up 10 minutes later after context compaction, it can still call `complete_task` or `post_progress` on a card another agent now owns unless every claim-scoped write validates a monotonic `lease_token`.
2. **Idempotency under MCP retries / compaction:** Agents routinely retry tool calls after transport timeouts. Without an `idempotency_key` deduplication table on mutations, retries create duplicate cards, duplicate comments, and double receipts.
3. **Forged vs. locally git-verified receipts:** If `complete_task` blindly trusts agent-supplied JSON (`tests: "48/48 pass"`), receipts degrade back into prose. For local repositories, the server independently executes read-only `git rev-parse` / `git diff --shortstat` checks and badges each receipt `verified` vs. `agent_asserted`.
4. **DAG cycles & poison-pill claim loops:** Nothing stops an agent from creating a circular dependency (`A <-> B`) or a broken card from looping `claim -> timeout -> Ready` forever. Enforce DFS cycle rejection (`DAG_CYCLE`) on write and a `max_reclaims` dead-letter threshold (default `3` -> auto-transition to `blocked`).
5. **32 KiB Codex instruction-file budget enforcement:** Codex truncates instruction chains over 32 KiB. The policy compiler enforces a hard byte-budget check (`bureauhaus policy check` fails if compiled `AGENTS.md` exceeds the configured cap) and links out to full decision records.
6. **Bootstrap migration bridge from `/project-kanban`:** Step 3 ("bootstrap on itself") requires an explicit one-shot importer (`bureauhaus import --from-project-kanban board.json`) so in-flight tasks, operator decisions, and the release train migrate losslessly.

---

## 6. Rewritten Problem Statement

> Build **Bureauhaus**, an event-sourced, local-first agent control plane backed by SQLite WAL with deterministic per-card Git export. Agents pull from the acyclic dependency frontier over a ~12-tool dual-transport MCP server (`stdio` + stateless Streamable HTTP) using visibility-timeout leases guarded by monotonic fencing tokens and idempotency keys. State transitions pass through a policy-as-code admission engine and require provenance-style proof-of-work receipts (independently Git-verified where local). A level-triggered reconciler compiles approved Decision cards into budget-checked `AGENTS.md` (+ `CLAUDE.md`/`GEMINI.md` shims) and surfaces disk hand-edits as Drift Decision Cards. The dark-matte Ops Board, Release Train, and Modern Hi-Bit Canvas 2D Pixel Studio (newest artifact per seat, dynamic rooms, office props, and procedural animated avatars) are CQRS projections fed by an actor-typed SSE event log, using one owned Bayer ordered-dither transition exclusively for `card done`, `decision approved`, and `release shipped`.
