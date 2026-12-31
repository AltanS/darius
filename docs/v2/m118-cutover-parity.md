# M118 Cutover Parity & 3-Step Operations Ladder

This guide tracks every human-only operator action in the legacy `/v2/ui` web app and `darius console` TUI, maps each action to its verified replacement home under Collie Hill, Collie Tree API screens, or the break-glass `darius admin` SSH CLI, and documents the 3-step adoption and offline step-down ladder.

Do not delete `src/v2/worker/`, `src/v2/web/`, or `src/v2/console/` until every active workspace completes 3 consecutive green Collie runs and every row in the parity table below is verified in live production.

## Human-Only Action Parity Matrix

| Legacy Action (`/v2/ui` or `darius console`) | New Verified Home | Auth & Integrity Model | Notes |
| --- | --- | --- | --- |
| Answer, accept, or blow out a lit Candle | Collie Hill (`asks.post` -> `POST /v2/collie/hill-answer`) + break-glass `darius admin answer-candle` | Paired-device Ed25519 signature over `(askId, answerJson, nonce)` + single-use `hill_nonces` | First-answer-wins parity; emits `human_verified` event with `resolved_via='collie_hill'` |
| Approve or deny external writes and `runner_propose` asks | Collie Hill (`external_id = candle_id`) | Paired-device Ed25519 signature + `wake_trust='human_verified'` candidate-ID check | Zero duplicate ephemeral ACP `elicitation/create` prompts |
| Approve or reject pending memory belief proposals | Collie Hill (`decideProposal`) | Strictly `human_verified` operator decision | Preserves `source_event_ids` for recursive causal quarantine |
| Pin or rotate workspace `CLAUDE.md` SHA-256 digest | `pinClaudeMd` / break-glass `darius admin` | Human-only SHA-256 pin in `claude_md_pins` | Unpinned or modified `CLAUDE.md` automatically demotes to quoted untrusted data |
| Store or rotate encrypted provider API keys | Break-glass `darius admin set-key` over SSH | Reads secret strictly from stdin (zero argv, zero echo), AES-256-GCM encrypted in Postgres | Replaces browser/TUI QR vault entry once cutover completes |
| Set daily and monthly USD workspace spend caps | Break-glass `darius admin set-spend-cap` over SSH | Emits trusted `operator.ruling` audit event; fails closed with HTTP 402 + Candle when exceeded | Enforced in both `POST /v2/worker/llm-step` and the Djinn harness |
| Emergency pause or resume of scheduled jobs | Break-glass `darius admin pause-all-jobs` and `resume-all-jobs` | Global operator audit record in `operator_audit_log` | Works even when Collie or the web UI is offline |
| Reissue scoped Collie `dispatch` or `candle_push` Warrants | Break-glass `darius admin reissue-warrant` | Signed with `VAULT_MASTER_KEY_HEX` and audited globally | Keeps narrow `candle_push` Warrant separate from `dispatch` |
| Inspect scheduled jobs, failure streaks, and active orders | Collie Tree API screen `tree/jobs` | Published via `tree.publish` over Wire v2 | Read-only live tree showing `executor`, `on_offline`, `missed`, and `human_held` state |
| Inspect milestone progress and spec check verification | Collie Tree API screen `tree/tracker` | Published via `tree.publish` over Wire v2 | Read-only milestone, spec, check count, and open Candle counts |
| Inspect daily/monthly spend and fleet bucket usage | Collie Tree API screen `tree/spend` | Published via `tree.publish` over Wire v2 | Shows per-workspace spend caps and trailing 1-hour `bucket_usage_log` counts |
| Chat with per-project Master Djinn across devices | Stateless `darius acp --project <prj_16hex>` | Verified `project_bindings` preflight + monotonic Bay `event_seq` `session/load(after_seq)` | Replays 3:00 AM background wakes once with zero duplicates across two machines |
| Purge sensitive events from hot Postgres and cold Parquet | `darius memory purge --workspace <ws> --event-id <id>` | Rewrites affected partitions and tombstones hot rows while keeping payload-free `event_lineage` | Prevents cold S3 Parquet from resurrecting quarantined or purged rows |

## 3-Step Operations Ladder (Collie -> Cron -> Darius Hub)

Each rung is independently useful, has an explicit proof command, and supports an immediate offline break-glass step-down without losing local repository work.

### Rung 1: Collie Standalone (Local Runners & Hill Cockpit)

Run local sandboxed agents and answer interactive prompts directly in Collie with zero central server required.

- **Proof command:**
  ```bash
  collie runner doctor && collie asks list
  ```
- **Offline break-glass step-down:**
  ```bash
  collie session stop --all
  ```

### Rung 2: Cron / Systemd Timers + Deterministic Net-None Checks

Add recurring schedules using net-none deterministic check commands (`$0` LLM cost on exit 0) and optional pinned fast-path scripts before escalating to any model.

- **Proof command:**
  ```bash
  darius due --json && bun scripts/gen_collie_wire_client.ts --self-check
  ```
- **Offline break-glass step-down:**
  ```bash
  darius admin pause-all-jobs --database-url "$DATABASE_URL"
  ```

### Rung 3: Darius Hub (Bay Postgres + 4-Layer Memory + Djinn Harness + ACP)

Enable Bay Postgres persistence, the 4-layer memory engine (secret scrubber, bi-temporal beliefs, recursive causal quarantine, locked-down hybrid DuckDB hot/cold archive), the minimal 12-tool Djinn harness, Global Front Desk telemetry, stateless `darius acp --project <prj_16hex>`, and Collie Tree screens (`tree/jobs`, `tree/tracker`, `tree/spend`).

- **Proof command:**
  ```bash
  bun run lint && bun x tsc --noEmit && bun test test/v2-memory-bitemporal-lineage.test.ts test/v2-memory-duckdb-live.test.ts test/v2-memory-wake-lock.test.ts test/v2-collie-dispatch-ladder.test.ts test/v2-djinn-harness-replay.test.ts test/v2-darius-acp.test.ts test/v2-admin-and-tree-screens.test.ts
  ```
- **Offline break-glass step-down:**
  ```bash
  darius admin pause-all-jobs --database-url "$DATABASE_URL" && darius admin answer-candle --workspace <slug> --key <candle-key> --action out --database-url "$DATABASE_URL"
  ```
