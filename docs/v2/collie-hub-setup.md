# Collie Hub Setup, 3-Step Ladder & `runners.toml`

Darius Hub pairs with Collie through two small, open plugs and a 3-step adoption ladder. You can stop at any rung, verify each rung with one proof command, and step down offline in one break-glass command.

Legacy `src/v2/worker/`, `src/v2/web/`, `src/v2/console/`, and legacy v1 remain intact behind the per-job `executor = "worker" | "collie"` switch and the cutover checklist in [M118 Cutover Parity](m118-cutover-parity.md).

## The Two Open Plugs

1. **Plug 1: Stateless `darius acp --project <project_id>` (ACP JSON-RPC 2.0 over stdio).**
   - Attaches any ACP client (such as Collie) to the workspace's durable Master Djinn in Bay PostgreSQL.
   - Preflights the immutable Collie `project_id` (`prj_<16hex>`) against `project_bindings` (`verified_by IS NOT NULL`) and fails closed on any mismatch.
   - Streams `session/update` notifications carrying strictly monotonic Bay `event_seq` values so `session/load` with `after_seq` replays proactive background wakes once with zero duplicates across multiple devices.
   - Finishes open prompts with `{ "stopReason": "cancelled" }` on Bay disconnect while keeping stdio alive and reconnecting with bounded backoff.
   - Disables ephemeral ACP `elicitation/create` so every durable approval (Candles, belief proposals, `runner_propose`) routes through one path on Collie Hill.

2. **Plug 2: Collie Wire v2 RPC with Split Scoped Warrants (`dispatch` and `post_candle`).**
   - **`dispatch` Warrant:** Used by Darius Hub for `runners.list`, `runners.discover`, `runners.doctor`, `session.run`, `session.send`, `session.stop`, `session.chat`, `warrant.verify`, and `tree.publish` (`tree/jobs`, `tree/tracker`, `tree/spend`).
   - **`post_candle` (`candle_push`) Warrant:** A separate narrow Warrant scoped strictly to `asks.post` and `asks.list` on Collie Hill (`external_id = candle_id`).
   - **End-to-end human verification:** Hill answers resolve Candles only after Darius Hub verifies the paired operator device's Ed25519 signature over `(askId, answerJson, nonce)` against `paired_devices` and records the single-use nonce in `hill_nonces`.

## Copy-Paste `~/.config/collie/runners.toml`

Place these runner entries in `~/.config/collie/runners.toml` on your Collie host (replace placeholder paths and `prj_0123456789abcdef` with your real project ID from `collie project list`):

```toml
# 1. Claude Code over ACP (sandboxed subscription runner)
[runners.claude-agent-acp]
protocol = "acp"
command = ["claude-agent-acp"]
sandbox = "bwrap_net_proxy"
bucket = "claude-sub"
per_hour = 12
on_offline = "skip"

# 2. Antigravity over ACP (sandboxed interactive or scheduled runner)
[runners.agy-acp]
protocol = "acp"
command = ["agy", "acp"]
sandbox = "bwrap_net_proxy"
bucket = "google-sub"
per_hour = 12
on_offline = "skip"

# 3. Codex over ACP (sandboxed OpenAI subscription runner)
[runners.codex-acp]
protocol = "acp"
command = ["codex-acp"]
sandbox = "bwrap_net_proxy"
bucket = "openai-sub"
per_hour = 15
on_offline = "skip"

# 4. Unattended Claude runner inside strict sandbox (explicitly opted-in danger mode)
[runners.claude-danger]
protocol = "cli"
command = ["claude", "--dangerously-skip-permissions", "-p"]
sandbox = "bwrap_net_proxy"
bucket = "claude-sub"
per_hour = 8
on_offline = "skip"

# 5. Deterministic net-none check runner ($0 LLM cost for Step 1 checks and Step 2 fast-path scripts)
[runners.bwrap-check]
protocol = "cli"
command = ["sh", "-eu", "-c"]
sandbox = "bwrap_net_none"
bucket = "local-checks"
per_hour = 120
on_offline = "skip"

# 6. Plug 1: Stateless Darius Djinn ACP adapter attached to Bay PostgreSQL
[runners.darius-acp]
protocol = "acp"
command = ["darius", "acp", "--project", "prj_0123456789abcdef"]
sandbox = "none"
bucket = "darius-hub"
per_hour = 60
env_passthrough = ["DATABASE_URL"]
```

Verify that your host discovers all configured runners cleanly and check Darius schema parity:

```bash
collie runner doctor
bun scripts/gen_collie_wire_client.ts --self-check
```

## 3-Step Operations Ladder (Collie -> Cron -> Darius Hub)

### Rung 1: Collie Standalone (Local Sandboxed Runners & Hill Cockpit)

Use Collie directly with `~/.config/collie/runners.toml` for local coding sessions and interactive approvals without running a central server.

- **Proof command:**
  ```bash
  collie runner doctor && collie asks list
  ```
- **Offline break-glass step-down:**
  ```bash
  collie session stop --all
  ```

### Rung 2: Scheduled Cron Jobs + Net-None Deterministic Checks

Schedule recurring checks (`executor = "collie"`) that climb the 4-step ladder: net-none `bwrap-check` (`$0` LLM on exit 0), optional pinned Git fast-path script (exit 75 falls through), boxed catalog runner with fleet `bucket` budgets and `on_offline` policy (`skip`, single-coalesced `queue`, or explicit `fallback:<runner>`), and deduplicated Collie Hill Candles on 3 identical consecutive failures.

- **Proof command:**
  ```bash
  darius due --json && bun scripts/gen_collie_wire_client.ts --self-check
  ```
- **Offline break-glass step-down:**
  ```bash
  darius admin pause-all-jobs --database-url "$DATABASE_URL"
  ```

### Rung 3: Darius Hub (Bay Postgres + 4-Layer Memory + Djinn Harness + ACP)

Enable Bay PostgreSQL 17 with the 4-layer memory engine (secret scrubber, 3-level trust taint, bi-temporal beliefs, human-gated proposals, recursive causal quarantine, locked-down hybrid Postgres + DuckDB Parquet backend, durable `project_wake_leases`), the minimal 12-tool per-project Djinn harness, the human-only Global Front Desk, stateless `darius acp --project <project_id>`, and Collie Tree screens (`tree/jobs`, `tree/tracker`, `tree/spend`).

- **Proof command:**
  ```bash
  bun run lint && bun x tsc --noEmit && bun test test/v2-memory-bitemporal-lineage.test.ts test/v2-memory-duckdb-live.test.ts test/v2-memory-wake-lock.test.ts test/v2-collie-dispatch-ladder.test.ts test/v2-djinn-harness-replay.test.ts test/v2-darius-acp.test.ts test/v2-admin-and-tree-screens.test.ts
  ```
- **Offline break-glass step-down:**
  ```bash
  darius admin pause-all-jobs --database-url "$DATABASE_URL" && darius admin answer-candle --workspace <slug> --key <candle-key> --action out --database-url "$DATABASE_URL"
  ```

## Headless MCP-Only Usage

You can run Darius Hub purely headlessly over MCP with zero Collie installation and zero web UI:

```bash
# Local stdio MCP proxy to a remote Control Plane
DARIUS_CONTROL_PLANE_URL=https://control.example.test \
  DARIUS_API_TOKEN="<read-or-order-token>" \
  darius mcp --remote-only
```

Remote clients can also speak Streamable HTTP directly against `POST /v2/mcp` using `read` or `order` Bearer tokens (human-only rulings and approvals are strictly rejected on MCP). See [MCP Server & Events](mcp.md).

## Break-Glass `darius admin` Over SSH

When Collie Hill or the web UI is unavailable, SSH onto the Control Plane host and use `darius admin` directly against `DATABASE_URL`:

```bash
# Resolve a lit Candle (emits human_verified event with resolved_via='cli')
darius admin answer-candle --workspace <slug> --key <candle-key> --action answer --note "Approved over SSH"

# Store or rotate an encrypted provider API key (reads secret strictly from stdin, zero argv)
printf '%s\n' "$PROVIDER_KEY" | darius admin set-key --provider anthropic --label bay-primary --workspace <slug> --monthly-budget 50

# Emergency pause or resume scheduled jobs (global or scoped to --workspace)
darius admin pause-all-jobs
darius admin resume-all-jobs --workspace <slug>

# Update daily and monthly USD spend caps (enforced fail-closed with HTTP 402 + Candle)
darius admin set-spend-cap --workspace <slug> --daily-usd 10 --monthly-usd 50

# Reissue a signed dispatch or narrow candle_push Warrant
darius admin reissue-warrant --scope candle_push --subject bay-hub --ttl-hours 24
```
