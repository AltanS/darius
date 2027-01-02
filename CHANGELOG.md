# Changelog

All notable changes to darius. SemVer; see CLAUDE.md, "Versioning".

## [0.181.0] - 2027-01-02

Unified Collie v2 + Darius Hub architecture (M118): 4-layer Djinn memory, live Collie Wire v2 WebSocket dispatch, stateless `darius acp`, Hub Tree screens, and SSH break-glass `darius admin`.

### Added

- **4-layer Djinn memory engine (`sql/v2/010_m118_memory_and_leases.sql`, `src/v2/memory/`).** Added pre-insert secret scrubbing (including encoded vault secrets), 3-level non-malleable `origin_trust`, permanent `event_lineage` and `wake_reads`, bi-temporal `beliefs` with `current_beliefs` view, recursive causal quarantine with displaced-belief restoration, SHA-256 `CLAUDE.md` pinning, durable Postgres `project_wake_leases`, locked-down hybrid DuckDB hot/cold queries, and `darius memory purge`.
- **Collie Wire v2 dispatch and Ed25519 Hill auth (`sql/v2/011_m118_orders_and_collie_dispatch.sql`, `src/v2/collie/`, `src/v2/control-plane/collie-dispatcher.ts`).** Added typed Wire v2 client (`12` ops), live `/v2/ws` Ed25519 challenge-response transport with per-project `dispatch` Warrants and separate narrow `post_candle` Warrants, `POST /v2/collie/hill-answer` signature + single-use nonce verification, 4-step dispatch ladder, fleet-wide `bucket_usage_log` budgets, and `on_offline` policies.
- **Per-Project Djinn harness, Global Front Desk, and stateless `darius acp` (`src/v2/control-plane/djinn-harness.ts`, `src/v2/control-plane/front-desk.ts`, `src/v2/collie/darius-acp.ts`, `src/cli/acp.ts`).** Added bounded 12-tool harness with trust-split wake coalescing, monthly spend caps, Human Hold/Steer `run_epoch` guards, read-only tainted Global Front Desk, and stateless ACP brain adapter (`darius acp --project <prj_16hex>`).
- **Hub Tree screens and SSH break-glass CLI (`src/v2/collie/tree-screens.ts`, `src/cli/admin.ts`).** Added Trick-safe Hub screens (`tree/jobs`, `tree/tracker`, `tree/spend`) published to Collie and `darius admin` (`answer-candle`, stdin `set-key`, `pause-all-jobs`, `resume-all-jobs`, `set-spend-cap`, `reissue-warrant`).
- **3-step adoption docs and parity checklist (`docs/v2/collie-hub-setup.md`, `docs/v2/m118-cutover-parity.md`).** Documented standalone Collie, Cron + net-none checks, and Darius Hub setup alongside the cutover parity matrix.

### Changed

- **Control Plane startup (`src/v2/main.ts`, `src/v2/contracts/env-spec.ts`).** Wired optional fail-closed `COLLIE_*` dispatch and Hub Tree publishing config directly into `main.ts` and documented all 10 variables in `DARIUS_V2_ENV_SPECS`.

## [0.180.0] - 2026-12-23

Public documentation overhaul and code-generated `schemaVersion: 1` reference exporter for Darius v2.

### Added

- **Declarative v2 env spec (`src/v2/contracts/env-spec.ts`).** Single source of truth for Control Plane, S3 sink, worker, and CLI/MCP environment variables, checked against runtime parsers by `test/v2-docs-export.test.ts`.
- **Reference JSON exporter (`scripts/export_docs_ref.ts`).** Exports `schemaVersion: 1` JSON (`manifest.json`, `cli.json`, `console.json`, `mcp.json`, `env.json`, `data-model.json`) directly from code contracts with built-in leak checks.
- **Public v2 guides (`docs/v2/{quickstart,install,mcp,console-and-ui,self-hosting,security}.md`).** Concise guides covering only shipped v2 behavior.
- **Cinzel font attribution (`src/v2/web/assets/OFL-Cinzel.txt`).** SIL OFL 1.1 notice for bundled display fonts and MIT attribution in `README.md`.

### Changed

- **Truth-aligned docs (`README.md`, `AGENTS.md`, `docs/v2/{architecture,bay-deploy,cutover}.md`, `docs/{marker,keys,collie,glossary}.md`, `skills/{README,v2,crystal-compiler}.md`).** Replaced stale v1 instructions and un-wired overclaims with lean v2 docs and explicit experimental boundaries.
- **Hardened static builder and leak scanner (`scripts/build_docs_site.py`).** Added curated public page allowlist (excluding internal `concept.md` and `backlog.md`), GFM table rendering, indented code fence parsing, relative `.md` link rewriting, `*.ts.net` leak detection, and repo-wide scanning across `README.md`, `skills/`, and `deploy/`.

### Fixed

- **Candle action Djinn wake and job unblock (`src/v2/control-plane/candles.ts`, `src/v2/control-plane/http.ts`).** `POST /v2/candles/action` now invokes `onDjinnMessage` immediately after enqueuing a trusted operator reply, and human resolution of a `job-blocked:<slug>` Candle clears `blockedReason` and resets `consecutiveSameFailures` on the matching job.
- **Public example cleanup (`deploy/bay.toml.example`).** Replaced production box name with `example-box` and documented explicit `[tailnet.routes.darius]` identity routing.

### Removed

- Deleted obsolete v1 docs (`docs/backups.md`, `docs/plan-tonight.md`, `docs/ui-atoms.md`) and duplicate `skills/darius-crystal-compiler/SKILL.md`.

## [0.179.2] - 2026-12-23

Correct `/v2/ui` banner text and unquote YAML frontmatter scalars during tracker import and in existing Postgres rows.

### Fixed

- **Approvals banner (`src/v2/web/shell.ts`).** The banner and the Approvals button label now say "1 item needs you". They no longer call a lit Candle an approval.
- **Tracker frontmatter YAML unquoting (`src/v2/tracker/migrate-from-tree.ts`).** `parseFrontmatter()` now unquotes valid single-quoted (`'...'`, `''` -> `'`) and double-quoted (`"..."`, `\"`, `\\`) YAML scalars in fields and list items (`name`, `owner`, `goal`, `depends_on`) while leaving literal quotes in Markdown headings untouched.
- **Stored tracker scalar repair (`sql/v2/009_unquote_tracker_yaml_scalars.sql`).** Idempotent migration cleans previously imported YAML-quoted milestone titles (verified against `readme_md` frontmatter `name:`), milestone owners, and `specs.depends_on_refs` entries.

## [0.179.1] - 2026-12-22

Small `/v2/ui` fixes for real workspace data on phones.

### Fixed

- **Workspace names on phones (`src/v2/web/styles.ts`, `views.ts`).** The Overview workspaces table no longer breaks a one-word name in the middle.
- **Empty Djinn chat (`src/v2/web/client.ts`).** A thread with no messages stays at its "Wake your Master Djinn" heading and no longer scrolls to its end on load.
- **Djinn roster hint (`src/v2/web/views.ts`).** The hint says "in the chat" and no longer "on the left", which was wrong on phones.
- **Overview headline (`src/v2/web/views.ts`).** One open item now reads "needs you".
- **Setting names on Models & Keys (`src/v2/web/views.ts`).** Long names such as `REQUIRE_PASSKEY_APPROVE` wrap after an underscore, never inside a word.

## [0.179.0] - 2026-12-22

Lut Gholein web UI design and mobile UX overhaul (carved 24x24 icons, stepped panels, papyrus fiber light theme, animations, zero-swap Cinzel font preloading, and seeded preview server), plus 12-hour scheduled-job approval TTLs, automatic approval expiry on both workers and Control Plane, and fail-safe `order`-scope approval denials.

### Added

- **Lut Gholein UI polish and preview server (`src/v2/web/`, `scripts/v2-ui-preview.ts`).** Upgraded `/v2/ui` with carved stepped-corner panels, battlement friezes, torchlight accents, textured Papyrus light theme (verified 4.5:1+ contrast), custom 24x24 carved icon set, 44px mobile touch targets with 390px card layouts, grouped Approvals with visible controls and button + card-edge hold fill (scroll-canceling), `prefers-reduced-motion`-aware transitions, Models desktop overflow fix, SSE close on page leave, drawer focus trap, Cinzel `.woff2` `<link rel="preload">` with `font-display: fallback` to stop font swapping, and a generic seeded preview server (`scripts/v2-ui-preview.ts`).
- **Configurable 12-hour worker approval TTL (`src/v2/worker/daemon.ts`, `src/v2/worker/main.ts`, `docs/v2/bay-deploy.md`).** Raised `DEFAULT_APPROVAL_TTL_MS` from 15 minutes to 12 hours (`43200000` ms) and added `DARIUS_WORKER_APPROVAL_TTL_MS` (validated integer between 1 minute and 7 days) so scheduled morning jobs do not expire before an operator reviews them.
- **Fail-safe `order`-scope approval denial (`src/v2/contracts/api.ts`, `src/v2/control-plane/http.ts`, `src/v2/web/views.ts`, `client.ts`).** Added `approval.deny` at `order` scope so non-approver workstations, CLI sessions, and agents can dismiss unwanted pending approvals (`decision: "denied"`) while `decision: "approved"` stays strictly locked to `APPROVER_DEVICES` / passkey step-up. Non-approver denials record an untrusted `approval.resolved` event (`trustedEventId: null`) so they cannot forge a trusted operator ruling, and `/v2/ui` enables Deny on non-approver devices while keeping Approve disabled.

### Fixed

- **Automatic approval expiry and Djinn unblocking (`src/v2/worker/daemon.ts`, `src/v2/control-plane/scheduler.ts`, `worker-hub.ts`, `http.ts`, `server.ts`, `src/v2/mcp/remote-adapter.ts`).** Added expiry timers to worker `pendingApprovals` (cleaned up on resolution, cancel, finish, and shutdown) plus Control Plane `expireStaleApprovals` sweeps on boot, scheduler ticks, dashboard/status reads, and resolve calls. Expired approvals now transition to `expired` (`resolvedBy: "system:expiry"`), reject late approvals with HTTP `410 approval_expired`, notify connected workers, and unblock orphaned `waiting_approval` runs and `waiting_human` Djinns back to `idle`.

## [0.178.0] - 2026-12-21

Security hardening for QR approval handoffs and API tokens (revocation, expiry, zero-wire workstation token hashing, handler error safety, workspace-scoped SSE streams, inbox verify-code enforcement, global audit logging), plus QR approval flows across `darius console` and `darius v2 push-tracker`.

### Added

- **Paired device token lifecycle (`GET /v2/tokens`, `DELETE /v2/tokens/:id`, `/v2/ui/settings/models`).** Added metadata-only token inventory, immediate human-only token revocation with 1-second hold confirmation in `/v2/ui/settings/models`, `expires_at` enforcement in `authenticateRequest` (default 90 days, configurable `--ttl-days 1..365`), and durable global audit logging (`sql/v2/008_handoff_hardening.sql`, `operator_audit_log`).
- **Zero-wire pairing & cancel (`src/v2/control-plane/http.ts`, `src/v2/handoff-client.ts`, `src/cli/pair.ts`).** `darius pair` now generates `dar_...` tokens locally in RAM, sends only the SHA-256 hash to Bay so raw tokens never cross the wire in either direction, retries once without a stale saved Bearer token on `401`/`403`, cancels pending handoffs on Ctrl-C (`POST /v2/handoffs/:id/cancel`), tolerates transient poll drops, and removes `--no-wait` from `pair`.
- **QR approval flows in `darius console` and `darius v2 push-tracker` (`src/v2/console/app.ts`, `http-backend.ts`, `src/cli/v2.ts`).** Added `/auth login qr`, automatic `store_key` QR handoff fallback on `/auth key` when a workstation hits `approver_device_required`, terminal QR links to `/v2/ui/approve` on `/model remap`, `/model clear`, `/candles` (omitting notes from URLs), and single-project `darius v2 push-tracker` adoption.
- **Light/dark-safe, width-aware terminal QR renderer (`src/v2/qr.ts`).** Added `tryRenderQrTerminal` with explicit ANSI black-on-white contrast (respecting `NO_COLOR`), 4-module ISO/IEC 18004 quiet zones when terminal width allows, and URL-only fallback when narrow or above 213 bytes.

### Fixed

- **Control Plane hardening (`src/v2/control-plane/http.ts`, `pg-store.ts`, `mcp-events-hub.ts`, `src/v2/web/views.ts`, `client.ts`, `src/v2/handoff-client.ts`, `src/v2/console/app.ts`).** Caught malformed percent-encoding (`URIError` -> 400) and unexpected handler exceptions (500) so bad URLs cannot crash the server; rejected unpaired UTF-16 surrogates; persisted keys and tokens before marking handoffs approved; removed `verifyCode` from SSE broadcasts and scoped `/v2/mcp/events/stream` and `/poll` by `principal.workspaceId`; required typing the terminal verify code on generic Approvals Inbox cards (preserving 1-second hold on scanned QR links); switched stored key fingerprints to keyed HMAC-SHA256; added per-requester pending cap (5), `redirect: "error"`, ambiguous `--json-prefix` refusal, global-key shadowing warning, terminal handoff pruning (>24h), and cross-origin token clearing on `/db remote <other>`.

## [0.177.0] - 2026-12-21

One-scan terminal QR approval handoffs for device pairing (`darius pair`) and workstation-to-vault credential uploads (`darius vault push`), backed by zero-dependency ISO/IEC 18004 QR encoding and Postgres 17 `approval_handoffs`.

### Added

- **Zero-dependency QR encoder and terminal renderer (`src/v2/qr.ts`).** Implements ISO/IEC 18004 Byte-mode Level-M QR encoding (Versions 1..10, up to 213 UTF-8 bytes) with GF(256) Reed-Solomon error correction, 8-mask penalty scoring, BCH format and version strips, and inverted Unicode half-block terminal rendering (`renderQrTerminal`) for crisp phone scanning on dark terminals.
- **Short-lived single-use approval handoffs (`sql/v2/007_handoffs.sql`, `src/v2/control-plane/store.ts`, `pg-store.ts`, `http.ts`, `src/v2/web/views.ts`, `client.ts`, `styles.ts`).** Added `POST /v2/handoffs`, `POST /v2/handoffs/:id/confirm`, and `POST /v2/handoffs/:id/claim` with 5-minute TTL, pending cap (20), 6-character SAS verify codes, and live `/v2/ui/approve?handoff=<id>` confirmation cards (1-second Lut Gholein green hold-to-confirm, header bar Approvals count badge). Staged `store_key` secrets are encrypted with AES-256-GCM before storage, stay inactive until confirmed on an approver device, and wipe their staged ciphertext immediately upon resolution. `pair_device` handoffs strictly forbid `approve` scope (`403 approve_scope_forbidden`), mint scoped `read` or `order` `dar_...` tokens on confirmation, and wipe the encrypted pickup copy atomically on first claim (`409` on replay).
- **One-command QR CLI flows (`src/cli/pair.ts`, `src/cli/vault.ts`, `src/v2/handoff-client.ts`, `src/cli/commands.ts`, `args.ts`, `src/harness/gate-words.ts`).** Added `darius pair [--url <url>] [--name <device>] [--scope read|order] [--workspace <slug>] [--no-wait] [--json]` (scans QR on approver phone, automatically writes `v2-console.json` and `0600 v2-secrets.json`) and `darius vault push --label <name> [--workspace <slug> | --global] [--provider <name>] [--file <path>] [--json-path <a.b.c> | --json-prefix <prefix>] [--budget <usd>] [--url <url>] [--no-wait] [--json]` (reads secrets from a file, JSON dot-path or prefix extraction, piped stdin, or hidden TTY prompt, never CLI args, and never prints secrets or includes them in QR URLs). Both refuse unattended ritual and sandbox runs (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, sandbox mask).

## [0.176.3] - 2026-12-21

External-HTTP approved-write credential support in `/v2/ui/settings/models` and `/v2/ui/approve?action=store-key`.

### Added

- **External HTTP vault credentials (`src/v2/web/views.ts`, `src/v2/web/client.ts`, `src/v2/control-plane/http.ts`).** Added `external-http` (non-LLM approved-write credential) to the Vaulted Keys provider dropdown on `/v2/ui/settings/models`, and added `action=store-key` (`provider`, `label`, `workspace`, `scope`, `budget`) on `/v2/ui/approve` with a write-only password field, 1-second hold-to-confirm save, strict refusal to read secrets from URL parameters, and a green **Credential Vaulted & Active** completion card once stored.

## [0.176.2] - 2026-12-21

Lut Gholein green 1-second hold-to-confirm buttons, persistent post-confirmation completion cards on `/v2/ui/approve`, and dedicated outstanding Approvals header bar item.

### Added

- **Header bar Approvals indicator (`src/v2/web/shell.ts`, `src/v2/web/styles.ts`).** Added a dedicated `Approvals` button in the mobile sticky header bar (`.mbar-approve`) that highlights with a live count badge whenever capability approvals or lit Candles are outstanding, plus an outstanding-approvals top bar (`.approve-bar`) and highlighted sidebar item on desktop.
- **Lut Gholein green 1-second hold-to-confirm (`src/v2/web/views.ts`, `src/v2/web/styles.ts`, `src/v2/web/client.ts`).** Styled confirm and approve buttons in Lut Gholein green (`--color-ok`, `.act-btn-confirm`) with a smooth 1-second left-to-right fill progress sweep (`data-hold-confirm="1000"`), pointer/touch/keyboard support, long-press context-menu prevention, haptic vibration tick, and early-release hint so accidental taps cannot confirm.

### Fixed

- **Post-confirm completion state on `/v2/ui/approve` (`src/v2/web/views.ts`).** Reloading or revisiting a pre-filled approval URL (`model-override`, `delete-model-override`, `adopt-workspace`, `candle`, `approval`) once the action is already persisted now renders a Lut Gholein green **Confirmed & Active** / **Resolved** completion card instead of re-presenting the pending Confirm button.

## [0.176.1] - 2026-12-21

Phone-first Approvals confirmation screen (`/v2/ui/approve`) with URL query-param pre-fill, plus four live-web vigil worker and scheduled-job fixes from canary testing.

### Added

- **Phone-first Approvals screen with URL param pre-fill (`src/v2/web/views.ts`, `src/v2/web/client.ts`, `src/v2/web/shell.ts`, `src/v2/web/styles.ts`, `src/v2/control-plane/http.ts`).** Added `GET /v2/ui/approve` (and `GET /v2/ui/approvals` redirect) supporting GET-only pre-filled confirmation cards (`action=model-override`, `delete-model-override`, `adopt-workspace`, `candle`, `approval`) with live current-vs-proposed summaries, HTML-escaped values, non-approver device guards, collapsible editable fields, one-tap full-width confirm buttons firing same-origin `POST`/`DELETE`, and the live pending capability approvals and lit Candles queue below. Also wired query pre-fill (`from`, `to`, `scope`, `workspace`) into `GET /v2/ui/settings/models`.
- **Worker `http_fetch` HTML text extraction, full-body `contains`, and `light_candle` tool (`src/v2/worker/daemon.ts`, `src/v2/worker/main.ts`).** Added optional `extractText: true` (strips `<head>`, `<script>`, `<style>`, `<noscript>`, `<svg>`, comments, and HTML tags and decodes common entities before the 64 KiB cap) and `contains: string[]` (scans up to 20 substrings case-insensitively against the full fetched response up to 2 MiB before truncation) to `http_fetch`. Added the `light_candle` tool calling `POST /v2/candles/light` so sandboxed Task Djinns and vigils can raise keyed Candles directly on the Control Plane.

### Fixed

- **Leading-dot repo `skillPath` support and partial job updates (`src/v2/control-plane/http.ts`, `src/v2/mcp/remote-adapter.ts`, `src/v2/worker/daemon.ts`).** Allowed leading-dot repository skill paths such as `.claude/skills/<name>/SKILL.md` while continuing to block `.`, `..`, `.git`, `.env`, and `.env.*` segments on both Control Plane validation and worker file reads. Preserved existing `scheduleCron`, `checkCommand`, `triggerKind`, and `nextDueAt` when omitted on partial `POST /v2/workspaces/:ws/jobs` upserts (clearing only on explicit `null`).

## [0.176.0] - 2026-12-21

Device-split approver UX (Architecture 2), scheduled job skills and live-web `http_fetch` / `propose_external_write` worker tools, server-side S3 Parquet EventSink with DuckDB CLI in the production Docker image, `darius mcp --remote-only`, and `darius v2 export-markdown`.

### Added

- **Device-split approver UX and hardening (`src/v2/control-plane/http.ts`, `src/v2/server.ts`, `src/v2/control-plane/worker-hub.ts`, `src/v2/web/views.ts`, `src/v2/web/client.ts`, `src/v2/tracker/push-to-remote.ts`, `src/cli/v2.ts`, `src/v2/console/http-backend.ts`, `src/v2/mcp/remote-adapter.ts`).** Returns structured `code: "approver_device_required"` on non-approver devices when `APPROVER_DEVICES` restricts `approve` scope without passkey step-up (`REQUIRE_PASSKEY_APPROVE=0`), exposes `approverRestricted` and `isApproverDevice` on `GET /v2/auth/passkeys`, renders non-approver banners and disabled approve controls across Lut Gholein `/v2/ui` and `/v2/ui/settings/models` (with `gemini-4-helium` model placeholder), formats friendly `/v2/ui` guidance in `darius console`, `darius v2 push-tracker` (exit `3` with `adoptUrl`), and MCP. Defaults `dailySpendCap` to `$10` USD when omitted on `POST /v2/workspaces` (explicit `null` stays unlimited), and binds `X-Tailnet-Device` worker WebSockets to their authenticated tailnet device name on `worker.hello` and `worker.heartbeat`.
- **Scheduled job `skillPath`, `instructions`, and `fixedAllowedUrls` plus MCP job tools (`sql/v2/006_job_instructions.sql`, `src/v2/control-plane/store.ts`, `pg-store.ts`, `http.ts`, `worker-hub.ts`, `src/v2/contracts/worker-ws.ts`, `src/v2/worker/daemon.ts`, `src/v2/mcp/catalog.ts`, `remote-adapter.ts`, `local-adapter.ts`).** Added additive Postgres 17 migration `006_job_instructions.sql` (`skill_path`, `instructions`, `fixed_allowed_urls`), strict validation (relative repo paths without `..`, public `https://` URLs without query/fragment/credentials), worktree symlink-safe skill loading (`assertNoSymlinkEscape`, max 64 KiB) in `WorkerDaemon`, and MCP tools `darius_jobs_list` (`read`) and `darius_job_upsert` (`order`).
- **Worker `http_fetch` and declarative `propose_external_write` (`src/v2/worker/daemon.ts`, `src/v2/worker/main.ts`, `src/v2/control-plane/http.ts`).** Wired `createHttpFetchExecutor` (read-only `GET`/`HEAD`, sealed to `fixedAllowedUrls` or operator-configured `DARIUS_WORKER_HTTP_ALLOW_DOMAINS`, full SSRF/DNS-rebinding guards, cassette recording) and `propose_external_write` (canonical SHA-256 payload hashing, WS `approval.requested`, single-use `POST /v2/approvals/:id/execute` on Bay) into `WorkerDaemon` and `src/v2/worker/main.ts`. Preserves vaulted `Basic ` and `Bearer ` authorization headers verbatim on Bay write execution.
- **Server-side S3 Parquet/NDJSON EventSink and DuckDB CLI image (`src/v2/memory/event-sink.ts`, `src/v2/main.ts`, `src/v2/server.ts`, `src/v2/control-plane/http.ts`, `src/v2/mcp/`, `src/v2/console/`, `Dockerfile`).** Added fail-closed `DARIUS_S3_*` env parsing, `createS3EventSinkTarget` backed by the zero-dependency SigV4 client (`src/core/s3.ts`), in-flight-locked `createEventSinkController` with bounded memory (`memory_limit='256MB'`, `threads=1`, 250-event batch default) and periodic flushing, `GET /v2/memory/sink-status`, `POST /v2/memory/flush`, MCP `darius_memory_flush`, console `/backup flush`, and pinned SHA-256-verified DuckDB `v2.0.1` CLI in `Dockerfile` for real ZSTD `.parquet` uploads.
- **Sole-writer `darius mcp --remote-only` and `darius v2 export-markdown` (`src/cli/mcp.ts`, `src/cli/args.ts`, `src/cli/v2.ts`, `src/v2/mcp/local-adapter.ts`, `src/v2/control-plane/http.ts`).** Added `--remote-only` (and `DARIUS_MCP_REMOTE_ONLY=1`) to route all dual-mode MCP tracker reads and writes exclusively to the remote Control Plane (auto-inferring `workspace` from `.darius.toml` / `DARIUS_PROJECT` and refusing local v1 tracker mode with `code: "remote_only_mode"`). Added `GET /v2/workspaces/:ws/tracker/export` and `darius v2 export-markdown [--workspace <slug> | --all-workspaces] [--out <dir>] [--url <url>] [--json]` for deterministic pre-cutover markdown backups.

## [0.175.0] - 2026-12-20

Zero-dependency Darius MCP server over Streamable HTTP (`POST /v2/mcp`) and local stdio (`darius mcp`), exposing common CLI and v2 Control Plane actions as tools plus canonical Darius skills (including `migrate-v2`) via MCP tools, resources, and prompts.

### Added

- **Shared JSON-RPC 2.0 MCP server core (`src/v2/mcp/protocol.ts`, `server.ts`, `catalog.ts`, `skills.ts`, `origin.ts`).** Implements MCP `2025-03-26` / `2024-11-05` negotiation (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `prompts/list`, `prompts/get`, `resources/list`, `resources/read`, `resources/templates/list`, batch requests), pre-dispatch JSON Schema argument validation, iterative stack-based NUL-byte rejection, and 40 unified tools (23 `read`, 17 `order`, zero human-only `approve` tools).
- **Remote Streamable HTTP (`POST /v2/mcp`) and local stdio (`darius mcp`) transports (`src/v2/mcp/remote-adapter.ts`, `local-adapter.ts`, `src/cli/mcp.ts`, `src/v2/control-plane/http.ts`, `src/v2/server.ts`, `Dockerfile`).** Remote HTTP enforces `Content-Type: application/json` (`415`), `ALLOWED_HOSTS`, `PROXY_IPS` / `X-Tailnet-Device`, scoped Bearer tokens, CSRF/Origin checks, the 25 MiB body cap, central catalog scope checks, untrusted provenance notices (`senderKind`, `trustLabel`, `quoteNotice`), and explicit `human_approval_required` / `passkey_required` `/v2/ui` guidance. Local stdio combines local tracker/work-loop CLI operations (with umbrella discovery via `discoverUmbrellaHints` and flag-injection guards), startup-origin-bound `darius_v2_push_tracker`, and remote Control Plane proxying (`redirect: "error"`, 30s timeout). Both transports refuse unattended runs (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, sandbox mask, and `callsMcp` in `src/harness/gate.ts`).
- **Canonical skills over MCP and `migrate-v2` procedure (`skills/migrate-v2.md`, `src/cli/skill.ts`, `skills/v2.md`, `docs/v2/architecture.md`, `docs/v2/bay-deploy.md`, `AGENTS.md`).** Added `migrate-v2` to `PROCEDURE_SKILLS` (16 managed skills total) and copied `skills/` into the production Docker image (`Dockerfile`) with command registration on Control Plane startup (`src/v2/server.ts`). Every canonical skill is exposed with zero duplication via read-only tools (`darius_skills_list`, `darius_skill_get`), MCP Resources (`darius://skills/<slug>`), and MCP Prompts (`migrate-v1-to-v2`, `work-loop`, `triage-candles`, `umbrella-discovery`, `crystal-compile`, and `darius-<slug>`).

## [0.174.0] - 2026-12-20

Umbrella workspace discovery, `--project` / `DARIUS_PROJECT` support across tracker verbs, one-way `darius v2 push-tracker`, passkey-gated create-only `POST /v2/workspaces` with Lut Gholein `/v2/ui` Adopt/Create UI, and Control Plane security hardening.

### Added

- **Umbrella sibling discovery in `noTreeReason()` (`src/core/tracker-root.ts`).** When `cwd` has no tracker and no direct child folders with `.darius.toml`, walks up to an enclosing umbrella anchor (`.darius.toml` or `.git` below resolved `$HOME`) and lists sibling projects as `nearby: ../app/ (cd ../app)` without producing false hints for unrelated repos in `~/projects`. When `--project` targets an umbrella checkout without milestones, hints name `--project <child>`.
- **`--project` and `DARIUS_PROJECT` on legacy and native tracker verbs (`src/core/tracker-root.ts`, `src/cli.ts`, `src/cli/root.ts`, `src/cli/spec.ts`, `src/core/spec-check.ts`, `src/cli/tree.ts`, `src/cli/milestone.ts`, `src/cli/work.ts`).** Tracker verbs (`list`, `next`, `status`, `show`, `add`, `mark`, `verify`, `verify-item`, `worklog`, `claim`, `release`, `root`, `spec check`, `tree`, `milestone archive`, `work plan|verify|commit-check`) now follow strict precedence: explicit `--project` wins (preserving worktrees when `cwd` already matches the project), `cwd` wins whenever it resolves to a tracker tree, and ambient `DARIUS_PROJECT` fills the `none` case. `work verify --touched` refuses files outside the targeted checkout, and `work commit-check` reports the judged `checkout`.
- **One-way v1-to-v2 tracker push CLI (`src/cli/v2.ts`, `src/v2/tracker/push-to-remote.ts`, `src/cli/commands.ts`, `src/harness/gate-words.ts`, `skills/v2.md`, `docs/v2/cutover.md`, `docs/v2/bay-deploy.md`).** Added `darius v2 push-tracker [--project <name> | --all-projects] [--as <slug>] [--url <url>] [--dry-run] [--json]` supporting both store-mode and legacy git-mode `.tracker/` repos directly. Validates local parity before network calls, looks up existing workspaces via workspace-scoped `GET /v2/workspaces/:ws` (preserving workspace settings), verifies full milestone slug-set parity (`missingRemoteSlugs` / `extraRemoteSlugs`), scopes stored console tokens strictly to the stored console origin, enforces `https://` on non-loopback hosts, refuses unattended runs, and exits `3` with a direct `/v2/ui?adopt=<slug>` link when passkey step-up is required to create a new workspace.
- **Passkey-gated create-only workspace registration and Lut Gholein `/v2/ui` Adopt/Create UI (`src/v2/contracts/api.ts`, `src/v2/control-plane/store.ts`, `src/v2/control-plane/pg-store.ts`, `src/v2/control-plane/http.ts`, `src/v2/web/views.ts`, `src/v2/web/client.ts`, `src/v2/web/styles.ts`).** Added `GET /v2/workspaces/:ws` and rewired `POST /v2/workspaces` to `requirePreStepUpAuth` + `requireHumanApproval` (`policy.write`, `resource: "workspace"`, `action: "create"`, no Bearer bypass when `REQUIRE_PASSKEY_APPROVE=1`), strictly create-only (`409` on duplicate via insert-only `createWorkspace`), rejecting client-supplied `id`, `ws_`-prefixed or malformed slugs, bad isolation values, and negative spend caps, while recording a `trusted` `operator.ruling` audit event. Added collapsible **Adopt discovered repos** (with worker attribution and live filter), a **Create workspace** form, GET-only `?adopt=<slug>` deep-link pre-fill, and passkey readiness banners to `/v2/ui`.

### Fixed

- **Cross-workspace tracker import isolation, NUL-byte SQL guard, body size cap, and worker repo sanitization (`src/v2/control-plane/http.ts`, `src/v2/control-plane/db.ts`, `src/v2/contracts/worker-ws.ts`).** Verified in `POST /v2/workspaces/:ws/tracker/import` that all `milestoneId`, `specId`, `threadId`, and entity IDs belong strictly to the target workspace (`403`, `cross_workspace_id`). Rejected U+0000 NUL bytes in `sqlLiteral()` and raw/JSON-escaped HTTP inputs (`400`, `invalid_nul_byte`). Added a 25 MiB HTTP body cap (`413`, `payload_too_large`). Sanitized and capped `worker.hello` repo lists (max 200, no slashes, `..`, or control chars).

## [0.173.3] - 2026-12-17

Terminal UX: stop Bun from coloring `started run` notices red and stream live elapsed progress and masked run activity in interactive terminals during manual runs.

### Fixed

- **Non-red `started run` output and live interactive TTY progress (`src/cli/run-progress.ts`, `src/cli/run-due.ts`, `src/cli/order.ts`).** Replaced `console.error` (which Bun tints red in a terminal) with `process.stderr.write` for `darius run now`, `darius run resume`, `darius run follow-up`, and `darius order` start notices and stderr reports. In interactive TTY runs without `--json`, prints a positive green `✓ started run <id>` line followed by a live elapsed-time spinner and secret-masked tool, gate, and log activity stream, while keeping non-TTY and `--json` output byte-identical for `darius-web` and scripts.

## [0.173.2] - 2026-12-17

Passkey enrollment and approval step-up UI in Lut Gholein `/v2/ui`, plus passkey revocation with anti-lockout protection so `REQUIRE_PASSKEY_APPROVE=1` can run end to end in the browser.

### Added

- **Lut Gholein `/v2/ui` passkey enrollment, management, and approval step-up (`src/v2/web/views.ts`, `src/v2/web/shell.ts`, `src/v2/web/client.ts`, `src/v2/web/styles.ts`, `src/v2/control-plane/http.ts`).** Added a Passkeys and Approval Step-Up panel at `/v2/ui/settings/models#passkeys` (with `/v2/ui/settings/passkeys` redirect and an Overview status link) supporting zero-dependency browser WebAuthn registration (`navigator.credentials.create` with SPKI DER-to-PEM extraction for ES256 and EdDSA), first-key bootstrap enrollment, existing-passkey authorization for additional devices, and automatic `navigator.credentials.get` approval step-up across pending approvals, Candle decisions, API key vault writes, model overrides, and passkey revocation.
- **Passkey policy metadata and anti-lockout revocation (`src/v2/control-plane/http.ts`, `src/v2/control-plane/store.ts`, `src/v2/control-plane/pg-store.ts`).** Extended `GET /v2/auth/passkeys` with non-secret policy metadata (`requirePasskeyForApprove`, `rpId`, `bootstrapConfigured`, `canStepUp`) and added `DELETE /v2/auth/passkeys/:id` gated by `requireHumanApproval` (`passkey.revoke`) with a `409` anti-lockout guard refusing revocation of the last remaining passkey while `REQUIRE_PASSKEY_APPROVE=1`.

## [0.173.1] - 2026-12-17

Skills and status freshness: teach v2 Control Plane and M4 capabilities in `darius --skill`, ship `darius-v2` and `darius-crystal-compiler` as managed procedure skills, and check or refresh skills from `darius console status`, `darius status`, and `darius update`.

### Added

- **v2 and M4 Claude Code skill coverage (`src/cli/skill.ts`, `skills/v2.md`, `skills/crystal-compiler.md`, `skills/README.md`).** Updated `darius --skill` (generated `SKILL.md`) with a v2 Control Plane and M4 section covering `darius console`, encrypted Run Journal replay (`resume`/`fork`/`thaw`), `exit 75` pinned fast paths, 3-level causal taint (`$h:...` handles, `darius/tainted/...` branches), Bay single-use approvals, and passkeys. Added `darius-v2` and `darius-crystal-compiler` to `PROCEDURE_SKILLS` (now 15 managed files total) so `darius skill install` and `darius update` install and refresh them automatically.
- **Skill freshness reporting and up-to-date refresh (`src/cli/skill.ts`, `src/v2/console/app.ts`, `src/cli.ts`, `src/cli/update.ts`).** Added `summarizeSkillState()` and wired skill status into `darius console status` (both interactive card and plain text), stderr refresh notices on `darius status` when user-level skills are outdated or missing, read-only stale skill notes on `darius update --check`, visible `✓ skill` setup notes on version upgrades, and automatic stamped skill refresh on `darius update` even when the binary is already up to date.

## [0.173.0] - 2026-12-17

Milestone M4: autonomous compute membrane, encrypted Run Journal, World Continuum bundles and HTTP cassettes, pinned `exit 75` fast-path deopt with external Crystal Compiler skill, split-brain causal capability kernel, WebAuthn passkeys, and live v2 membrane hardening.

### Added

- **Encrypted Run Journal and World Continuum (`sql/v2/005_m4_autonomous_membrane.sql`, `src/v2/control-plane/run-journal.ts`, `src/v2/worker/git-bundle.ts`, `src/v2/worker/http-fetch.ts`, `src/v2/worker/dep-cache.ts`, `src/v2/worker/thaw.ts`, `src/v2/control-plane/http.ts`).** Added additive Postgres 17 migration `005` (`run_journal`, `run_blobs`, `webauthn_credentials`, three-level `trust_label`, attempt fencing, and single-use approval columns), context-bound AES-256-GCM AAD blob storage, non-rewinding encrypted git bundles, worker `http_fetch` cassettes (`live_record`, `strict_replay`, `fork_shared`), lockfile-hashed read-only dependency caching, speculative N-way forking (`POST /v2/runs/:id/fork`), cross-host resume (`POST /v2/runs/:id/resume`), offline Herdr `thaw`, and 5-field cron `nextDueAt` re-arming.
- **Pinned fast-path `exit 75` auto-deopt and external Crystal Compiler skill (`src/v2/worker/pi-runtime.ts`, `src/v2/worker/daemon.ts`, `skills/darius-crystal-compiler/`).** Runs human-approved fast-path scripts with `cwd: "/tmp"` outside `/workspace`, applies validated `{ summary, writes }` intents at zero LLM cost on `exit 0`, recreates clean worktrees from `runStartSha` on `exit 75` deopt without rewinding earlier commits, preserves existing `checkCommand` semantics, and ships an external git-pinned Compiler skill outside the kernel for held-out trace replay and promotion Candles.
- **Split-brain causal capability kernel and Bay approval executor (`src/v2/control-plane/causal-kernel.ts`, `src/v2/control-plane/bay-executor.ts`, `src/v2/control-plane/djinn-runner.ts`, `src/v2/control-plane/http.ts`).** Added three-level trust labels (`trusted`, `untrusted_internal`, `untrusted_external`), bound stored opaque handles (`$h:...`), finite-schema Quarantine Extractors rejecting unbounded strings, monotonic `taint.sealed` URL pinning, `darius/tainted/...` branch prefixes with git trailers, and single-use exact-hash Bay execution (`POST /v2/approvals/:id/execute`) so approval-gated credentials never reach workers.
- **Zero-dependency WebAuthn passkeys and approval step-up (`src/v2/control-plane/webauthn.ts`, `src/v2/control-plane/auth.ts`, `src/v2/main.ts`, `src/v2/server.ts`, `docs/v2/architecture.md`).** Added ES256 and EdDSA WebAuthn passkey verification bound to canonical payload hashes, gated passkey enrollment requiring an existing passkey after bootstrap, optional `APPROVER_DEVICES`, `REQUIRE_PASSKEY_APPROVE`, `WEBAUTHN_RP_ID`, `PASSKEY_BOOTSTRAP_SECRET`, and `BAY_WRITE_ALLOWED_DOMAINS` config, and updated public v2 architecture documentation.

### Fixed

- **CSRF and CSWSH protection (`src/v2/control-plane/csrf.ts`, `src/v2/control-plane/http.ts`, `src/v2/server.ts`).** Rejects cross-site, mismatched-origin, plain-text, and form-encoded mutating HTTP requests and blocks browser `Origin` / `Sec-Fetch-Site: cross-site` WebSocket upgrades on `/v2/ws/worker`.
- **In-sandbox symlink containment and fail-closed drivers (`src/v2/worker/oci-driver.ts`, `src/v2/worker/microvm-driver.ts`, `src/v2/worker/daemon.ts`, `src/v2/worker/main.ts`).** Runs container file reads and writes inside the sandbox with stdin piping and component-level `lstatSync` symlink rejection, mounts `.git` read-only in microVM specs, rejects `microvm` on container drivers, and removes silent fallback to the local host test driver.
- **Host git `core.fsmonitor` defense, branch path guards, and real `runStartSha` (`src/v2/worker/worktree.ts`, `src/v2/worker/git-bundle.ts`).** Passes `core.fsmonitor=false`, `core.sshCommand=false`, and `protocol.ext.allow=never` on all host git commands, verifies `.git` pointer integrity before commits, blocks forbidden config paths (`.git`, `.claude`, `.darius.toml`, `.mcp.json`, `.envrc`) in commits and hydrated bundles, and records the real existing branch tip as `runStartSha`.
- **SSRF, DNS-rebinding, redirect auth isolation, and DuckDB hardening (`src/v2/worker/capability-proxy.ts`, `src/v2/control-plane/bay-executor.ts`, `src/v2/memory/duckdb-memory.ts`, `src/v2/memory/pi-tool.ts`, `sql/v2/duckdb_views.sql`, `src/v2/contracts/api.ts`).** Enforces manual hop-by-hop redirects with `301`/`302`/`303` POST-to-GET conversion, per-hop DNS IP checks blocking CGNAT/private/metadata ranges, cross-origin credential stripping on Bay writes, stripped DuckDB CLI environment with `enable_external_access = false`, SQL comment and paren balance checks, and column-only `trusted_only` DuckDB projections.
- **Attempt fencing, worker ownership, spend authority, and token isolation (`src/v2/control-plane/worker-hub.ts`, `src/v2/control-plane/http.ts`, `src/v2/control-plane/pg-store.ts`, `src/v2/contracts/api.ts`).** Enforces attempt, worker-socket ownership, and terminal-state fencing on run updates, preserves Bay-authoritative `costUsd` via atomic `addRunCost`, transitions `waiting_approval` runs back to `running` on approval, auto-dispatches queued runs on `worker.hello`, blocks workspace-scoped tokens from global routes, and makes Postgres `consumeApprovalOnce` fail closed.

## [0.172.2] - 2026-12-16

Fix: plan/key login fallback, inbox vigil and doctor routing, clear vigil flag wording, and GitHub Pages docs CI gating.

### Fixed

- **Claude plan login detection and `plan, key` auth-failure fallback (`src/runner/login.ts`, `src/runner/run-due.ts`, `src/core/keys.ts`, `src/runner/failure.ts`, `src/runner/harness-check.ts`, `src/core/alerts.ts`, `src/web/health.ts`, `web/`).** `planDecision()` now checks `readPlanLogin()` so absent plan logins skip cleanly (`no-plan`) and fall through to `key` in `plan, key` orders. Runtime plan `auth-failed` runs record a 24-hour `plan-auth` block (clearable with `darius key unblock plan`), retry once immediately on the next login source in the order, and stop subsequent rituals in the batch from looping into repeated `auth-failed` runs.
- **Native `darius vigil` and `darius doctor --project` routing (`src/core/kinds.ts`, `src/core/paths.ts`, `src/cli.ts`, `src/core/keys.ts`).** Routed `vigil show|set|pause|resume|sweep` and `--project`-scoped `vigil` commands to native darius (preserving the single-writer guard for `.tracker/`-owned projects), added `runDoctorForProject()` so `darius doctor --project <name>` works cleanly from any directory, and isolated per-project read errors in `readMonthSpend()` so one corrupt project ledger cannot crash `darius key list`.
- **Plain vigil failure wording in inbox and web UI (`src/core/inbox.ts`, `web/app/lib/view.ts`, `web/build/`).** Replaced the raw `(unknown)` fail-kind wording on flagged vigils with plain descriptions (`a check failed`, `a check is still pending`, `a check could not run (broken)`).
- **Docs Site CI workflow when GitHub Pages is disabled (`.github/workflows/docs.yml`).** Split into `build` and `deploy` jobs so `scripts/build_docs_site.py --check-leaks --out site` always runs on `main` pushes while GitHub Pages upload and deploy run only when Pages is enabled or explicitly triggered.

## [0.172.1] - 2026-12-16

Rollout: enable Control Plane LLM proxy on tailnet-authenticated workers without a Bearer token.

### Fixed

- **Tailnet-authenticated worker LLM proxy (`src/v2/worker/main.ts`, `src/v2/worker/proxy-provider.ts`).** Always attaches `createControlPlaneProxyProvider` in `worker/main.ts` and omits the `Authorization` header when `DARIUS_WORKER_TOKEN` is unset so workers authenticated via tailnet identity routing proxy every LLM turn through `/v2/worker/llm-step`.

## [0.172.0] - 2026-12-16

Rollout: end-to-end sandboxed Task Djinn branch execution over the Control Plane LLM proxy and rootless OCI worker runtime.

### Added

- **Rich `job.dispatch` execution context (`src/v2/contracts/worker-ws.ts`, `src/v2/control-plane/worker-hub.ts`, `src/v2/control-plane/http.ts`, `djinn-runner.ts`).** Persists handoff instructions (`note` / `instructions`) onto spawned Task Djinns and carries `repoSlug`, `prompt`, `checkCommand`, and `requestedModel` on `job.dispatch` frames.
- **Native sandbox tool declarations in Pi runtime (`src/v2/worker/pi-runtime.ts`).** Exports `SANDBOX_TOOL_DEFS` (`sandbox_exec`, `sandbox_read_file`, `sandbox_write_file`), passes tool declarations and optional system prompts to every provider turn, preserves `toolCalls` / `toolCallId` / `toolName` across multi-turn loops, and returns structured tool errors instead of crashing runs.
- **Task Djinn completion replies and dashboard visibility (`src/v2/control-plane/worker-hub.ts`, `src/v2/control-plane/http.ts`, `src/v2/contracts/api.ts`, `src/v2/web/views.ts`).** Appends immutable `djinn.reply` events on `run.completed` and `run.failed`, and displays Task Djinn branch refs, short commit SHAs, and completion summaries in the Workspace Djinns roster and Djinns desk.

### Fixed

- **Control Plane LLM proxy multi-turn tool fidelity (`src/v2/worker/proxy-provider.ts`, `src/v2/control-plane/http.ts`).** Preserves `toolCalls` and Gemini `thoughtSignature` values across `/v2/worker/llm-step` request and response payloads so sandboxed Task Djinns complete multi-turn tool loops with zero raw API keys on worker hosts.
- **Rootless OCI worker execution and repo-slug resolution (`src/v2/worker/oci-driver.ts`, `src/v2/worker/daemon.ts`, `src/v2/worker/main.ts`).** Preserves required host runtime variables (`HOME`, `XDG_RUNTIME_DIR`) when spawning `podman` while keeping the container sealed (`--network=none`, `-e HOME=/work/home`, `--tmpfs /work/home`, read-only `.git`), sets container workdir to `/workspace/<repoSlug>`, supports relative sandbox file paths with strict mount-escape checks, defaults the OCI image to `docker.io/oven/bun:1`, and resolves local worker repo paths by `repoSlug`.

## [0.171.0] - 2026-12-15

Rollout: redesigned Workspace Overview, First-Djinn onboarding, and dedicated Lut Gholein Djinn chat composer.

### Added

- **First-Djinn onboarding and starter prompts (`src/v2/web/views.ts`, `client.ts`, `styles.ts`).** Workspaces with zero woken Djinns now prioritize `Last worked on` milestones on `Overview` and show a calm `Create your first Djinn` card with an expandable `Learn how Djinns work` guide instead of an empty chat and branch form. Empty Djinn chat threads display one-click starter prompt chips.
- **Unified Lut Gholein chat composer and live Markdown rendering (`src/v2/web/views.ts`, `client.ts`, `styles.ts`).** Replaced the side-by-side message/branch form with a full-width auto-growing `<textarea>` (`Enter` sends, `Shift+Enter` adds a newline), docked gold `Send` button, and a hidden `+ Branch` toggle below the input. Upgraded live client reply rendering to construct safe DOM nodes for headings, bullet and numbered lists, fenced code blocks, bold, italic, and inline code.

### Fixed

- **Workspace Overview vs Djinns desk layout (`src/v2/web/views.ts`, `styles.ts`).** Moved Task Djinn branch handoff forms off `Overview` and onto the `Djinns` tab right rail, gave the `Djinns` tab a tall (`62dvh`) conversation pane with a thin sandstone scrollbar and distinct Operator vs Master Djinn turns, and replaced the cramped right-rail 5-column Djinn table with a compact vertical Djinn roster.

## [0.170.3] - 2026-12-15

Rollout: preserve `djinn.reply` event kinds across PostgreSQL restarts.

### Fixed

- **Postgres event hydration for `djinn.reply` (`src/v2/control-plane/pg-store.ts`).** Added `"djinn.reply"` to `asEventKind` so Master Djinn replies stored in PostgreSQL hydrate cleanly as `"djinn.reply"` instead of falling back to `"djinn.turn"` after a Control Plane restart.

## [0.170.2] - 2026-12-15

Rollout: mobile and thread UI polish for the live Master Djinn dashboard.

### Fixed

- **Compact worker repo folds, formatted Djinn replies, and smart desk defaults (`src/v2/web/views.ts`, `styles.ts`, `client.ts`, `src/v2/control-plane/http.ts`).** Collapsed long worker repository lists (> 4 repos) behind an expandable `<details>` fold so mobile worker cards stay compact. Rendered Master Djinn replies with safe AST Markdown on SSR and safe inline formatting on live updates, auto-scrolled threads to the newest reply, defaulted `/v2/ui/djinns` to the first workspace with an active Djinn, synced the thread view when switching workspaces, and displayed human workspace names for Master Djinns.

## [0.170.1] - 2026-12-15

Rollout: preserve Gemini `thoughtSignature` across multi-turn tool-calling loops.

### Fixed

- **Gemini thinking-model tool calls (`src/v2/worker/pi-runtime.ts`, `providers.ts`).** Captures `thoughtSignature` from Gemini `functionCall` response parts and echoes it back on subsequent turns so Gemini thinking models complete multi-turn tool calls without HTTP 400 errors.

## [0.170.0] - 2026-12-15

Rollout: live speakable Master Djinn runner, durable conversation thread UI and console support, Control Plane LLM proxy, and repo-affinity worker routing.

### Added

- **Live Master Djinn runner (`src/v2/control-plane/djinn-runner.ts`, `src/v2/worker/providers.ts`).** Wakes workspace Master Djinns on incoming messages with per-Djinn serialization, Option A fail-closed model resolution, daily spend cap enforcement, in-memory key decryption, native tool calling across Gemini/Anthropic/OpenAI/OpenRouter, and safe workspace tools (`list_milestones`, `get_milestone`, `query_memory`, `list_candles`, `light_candle`, `list_workers`, `list_jobs`, `handoff_branch`). Persists every reply as an immutable `djinn.reply` event in the `untrusted` zone.
- **Durable Djinn conversation thread (`GET /v2/djinns/:idOrWorkspace/thread`, `src/v2/web/views.ts`, `client.ts`, `styles.ts`, `src/v2/console/`).** Renders operator and Master Djinn turns with live polling in Workspace Overview, Workspace Djinns, and Fleet Djinns Desk, and adds `/djinn thread` plus live reply polling to `darius console`.
- **Control Plane LLM proxy and repo-affinity worker routing (`POST /v2/worker/llm-step`, `sql/v2/004_worker_repos.sql`, `src/v2/worker/proxy-provider.ts`, `src/v2/worker/repos.ts`).** Proxies worker model turns through the Control Plane so decrypted API keys never leave Control Plane memory, discovers local worker repositories via `DARIUS_WORKER_REPOS` and `.darius.toml` roots, and routes dispatched runs strictly to matching-repo workers.

### Fixed

- **Workspace slug resolution for Djinn endpoints (`src/v2/control-plane/http.ts`).** Resolves workspace slugs and IDs before ensuring Master Djinns or spawning Task Djinns so slug-addressed requests never create duplicate Djinns. Allows `HEAD` as an optional default `baseCommitSha` on branch handoffs while preserving protected branch validation.

## [0.169.3] - 2026-12-15

Rollout: final CSS cascade and prose polish pass for the Lut Gholein v2 web UI.

### Fixed

- **Mobile/desktop visibility cascade and form spacing (`src/v2/web/styles.ts`, `views.ts`, `atoms.ts`).** Moved responsive `.tabbar`, `.rail-close-btn`, `.st-tabs`, `.hide-mobile`, and `.rail .finder-trigger` display rules to the end of `app.css` so duplicate mobile workspace tabs and hero finder buttons stay hidden on phones and the mobile drawer close button stays hidden on desktop. Collapsed empty `.status-msg` blocks, shortened the Djinn steer placeholder to fit 390px inputs without clipping, and stripped leading YAML frontmatter blocks before rendering Milestone and Spec Markdown.

## [0.169.2] - 2026-12-15

Rollout: restored v2 Lut Gholein bottom footer navigation and comprehensive mobile layout polish.

### Added

- **Scope-aware v2 mobile footer menu (`src/v2/web/shell.ts`, `styles.ts`).** Restored the fixed 5-tab Lut Gholein bottom navigation bar on mobile and tablet viewports (`< 1024px`) with safe-area bottom insets and active gold top rules. Shows Fleet destinations (`Overview`, `Djinns`, `Workers`, `Models`, `Memory`) at fleet level and Workspace sections (`Overview`, `Milestones`, `Djinns`, `Candles`, `Memory`) inside a workspace, replacing duplicate wrapped horizontal workspace tabs on small screens. Added a scope-aware mobile top bar showing the active workspace plus an explicit close button and `Escape` dismissal on the slide-out drawer.

### Fixed

- **Mobile space utilization and responsive cards (`src/v2/web/styles.ts`, `views.ts`, `client.ts`).** Converted milestone rows and Milestone Finder results into full-width two-row cards with clamped summaries on narrow viewports so long titles and descriptions never squeeze into narrow columns. Added card-stacked responsive tables (`.tbl-cards`) for Workers, Jobs, Djinns, Trusted Model Overrides, Vaulted Keys, and the Live Provider Catalog so zero columns clip sideways on mobile. Tightened mobile page and panel gutters, removed double borders on empty states inside panels, prevented icon compression in panel titles, stacked form fields full-width with 16px inputs to prevent iOS zoom, and placed the Memory SQL Run button below the query box.

## [0.169.1] - 2026-12-15

Rollout: visual polish pass for the Lut Gholein v2 web UI.

### Fixed

- **Responsive mobile table, rail milestones, and title alignment (`src/v2/web/styles.ts`, `views.ts`, `client.ts`).** Kept the Workspaces table unclipped at 390px mobile width, compacted `Newest` milestone rows inside the right rail, aligned long milestone titles beside their flag icon instead of wrapping below it, and evenly spaced quick-map model buttons.

## [0.169.0] - 2026-12-15

Rollout: Lut Gholein-native v2 Control Plane web UI and human approval resolution endpoint. No database migrations required.

### Added

- **Lut Gholein-native v2 web UI (`src/v2/web/styles.ts`, `glyphs.ts`, `atoms.ts`, `shell.ts`, `views.ts`, `client.ts`, `dashboard-ui.ts`, `assets/cinzel-*.woff2`).** Replaced the generic v2 placeholder UI with a modular Lut Gholein design system preserving dark night sandstone and Papyrus light themes, self-hosted Cinzel display fonts (30 KB total, zero CDN), square corners, sandstone grain, 5-facet Gem emblem, 16x16 round-stroke glyphs, distinct-shape `StateMark`s, gold-bordered `ActionButton`s, and `Attention` cards, while simplifying navigation into a flat 248px desktop sidebar and single mobile top bar. Added interactive views for Fleet Overview (`/v2/ui`), Djinns (`/v2/ui/djinns`), Workers & Jobs (`/v2/ui/workers`), Models & Keys (`/v2/ui/settings/models` with live `/v2/models` 1-click remapping), DuckDB Memory Explorer (`/v2/ui/memory`), Workspace Desk (`/v2/ui/w/:ws` with horizontal tabs), and Milestone Detail (`/v2/ui/w/:ws/milestones/:slug` with safe AST Markdown), served under strict zero-inline CSP (`style-src 'self'; script-src 'self'; font-src 'self'`) with live SSE refresh notices.
- **Approval resolution endpoint and lazy milestone Markdown loading (`src/v2/control-plane/http.ts`, `pg-store.ts`, `server.ts`).** Added `POST /v2/approvals/:id/resolve` (human-only `approval.resolve` scope writing a `trusted` `operator.ruling` event and notifying the active worker), binary asset responses for `/v2/ui/assets/*`, and on-demand PostgreSQL loading of `milestones.readme_md` and `specs.body_md` on Milestone Detail without inflating startup RAM hydration.

## [0.168.0] - 2026-12-15

Rollout: additive `/v2/workers` endpoint and clearer global-state, scheduler, and chat-focus reporting in `darius console`.

### Added

- **Worker and scheduler overview endpoint (`src/v2/control-plane/http.ts`, `src/v2/console/http-backend.ts`).** Added `GET /v2/workers` returning connected machine workers (names, status, drivers, heartbeats) and central single-dispatch scheduler counts (`activeJobs`, `scheduledJobs`, `deduplication`).

### Fixed

- **Clearer `/status`, `/workers`, and chat-focus wording (`src/v2/console/app.ts`).** `/status` now explicitly shows global Control Plane state scope, central single-dispatch scheduler status, connected worker hostnames and drivers, vaulted keys, active model mappings, and distinguishes synced fleet workspaces from this terminal's Djinn chat focus (replacing the confusing `"no workspace attached"` phrasing). `/workers` now lists each worker's status, drivers, and heartbeat.

## [0.167.1] - 2026-12-15

Rollout: bugfix for Gemini model tier classification and catalog filtering.

### Fixed

- **Gemini tier classification and chat model filtering (`src/v2/control-plane/model-catalog.ts`).** Fixed substring matching where `"gemini"` matched `"mini"` (marking every Gemini model `fast`), ranked newer generations first, and filtered out image, transcription, and robotics models from the text/agent model picker.

## [0.167.0] - 2026-12-15

Rollout: additive Control Plane model catalog discovery and interactive `darius console` TUI upgrade. No database migrations required.

### Added

- **Live provider model discovery (`src/v2/control-plane/model-catalog.ts`, `src/v2/control-plane/http.ts`, `src/v2/server.ts`).** Added `GET /v2/models` (supporting `?provider=`, `?workspace=`, and `?refresh=1`) backed by an in-memory TTL and single-flight cache that queries Gemini, Anthropic, OpenAI, and OpenRouter `/models` endpoints using vaulted keys strictly server-side. Saving a key via `POST /v2/keys` warms the catalog in the background, and `default` rituals now inherit trusted `balanced` overrides automatically.
- **Interactive TTY experience in `darius console` (`src/v2/console/tui-ui.ts`, `src/v2/console/interactive.ts`, `src/v2/console/app.ts`).** Added zero-dependency searchable arrow-key pickers, inline spinners, rounded Unicode status cards, subcommand tab completion, bare `/` quick-action palette, interactive `/ws` workspace switcher, interactive `/candles` triage, and a live post-key model picker right after `/auth key <provider>` (plus `/model`, `/model available`, and `/model select`). Non-TTY and `--exec` agent usage remains plain, deterministic, and ANSI-free.

## [0.166.0] - 2026-12-15

Rollout: additive console and Control Plane update. No database migrations required.

### Added

- **Remote key vault sync and `/model` routing commands in `darius console` (`src/v2/console/app.ts`, `src/v2/console/http-backend.ts`, `src/v2/contracts/console.ts`).** Upgraded `/auth status`, `/auth keys`, and `/auth key <gemini|anthropic|openai|openrouter>` to store keys in the local `0o600` vault and upload them to the remote Control Plane encrypted vault (`POST /v2/keys`), rejecting raw keys passed on the command line. Added `/model [list|resolve|remap|clear]` with tab completion to inspect providers, test model resolution, approve `trusted` workspace or global overrides, and clear overrides.
- **Model override removal and key-added Candle resolution (`src/v2/control-plane/http.ts`, `src/v2/control-plane/store.ts`, `src/v2/control-plane/pg-store.ts`).** Added `DELETE /v2/workspaces/:ws/model-overrides/:fromModel` (supporting `?scope=global`), workspace slug resolution and provider normalization on `POST /v2/keys`, and automatic answering of matching open `missing-key:<provider>` / `missing-key:any` Candles when a key is added.

### Fixed

- **Masked TTY secret prompt and `/workspaces` listing (`src/v2/console/app.ts`).** `runConsole` now suspends and recreates `readline` around masked secret prompts so pasted or typed API keys are never echoed, strips terminal bracketed-paste and ANSI escape sequences cleanly, and `/workspaces` reads the full workspace catalog from `GET /v2/workspaces`.

## [0.165.0] - 2026-12-14

Rollout: additive migration (`sql/v2/003_model_routing.sql`) applied automatically on boot and via `bun src/v2/migrate.ts`.

### Added

- **Model routing, neutral tiers, and missing-key Candle flow (`src/v2/control-plane/model-routing.ts`, `sql/v2/003_model_routing.sql`).** Enforces fail-closed resolution for pinned vendor models (such as `sonnet` when only a `gemini` key exists), lighting one deduplicated `missing-key:<provider>` Candle instead of silently swapping vendors. Supports neutral capability tiers (`fast`, `balanced`, `deep`, `default`), OpenRouter exact-model proxying, explicit opt-in fallback lists, and human-approved `trusted` workspace/global model overrides persisted in PostgreSQL 17.
- **Model routing HTTP API (`src/v2/control-plane/http.ts`).** Added `POST /v2/workspaces/:ws/model-resolve` and `GET`/`POST /v2/workspaces/:ws/model-overrides` (human `approve` scope only, writing a `trusted` `operator.ruling` event and automatically resolving any matching `missing-key:<provider>` Candle).
- **Zero-dependency multi-provider Pi HTTP adapters (`src/v2/worker/providers.ts`).** Added `createPiModelProvider` supporting Google Gemini, Anthropic, OpenAI, and OpenRouter over built-in `fetch`.

## [0.164.2] - 2026-12-14

Rollout: bugfix for large multi-workspace PostgreSQL hydration.

### Fixed

- **Large fleet PostgreSQL hydration (`src/v2/control-plane/db.ts`, `src/v2/control-plane/pg-store.ts`).** Raised `runPsqlSync` `maxBuffer` to 128 MiB (avoiding the 1 MiB `spawnSync` default `ENOBUFS` on large fleets) and kept raw `milestones.readme_md` and `specs.body_md` on disk in PostgreSQL instead of duplicating tens of megabytes of markdown bodies into startup RAM hydration.

## [0.164.1] - 2026-12-14

Rollout: additive fix. Backwards-compatible with `0.164.0`.

### Fixed

- **Graceful WebSocket close and stale worker reconciliation (`src/v2/worker/ws-client.ts`, `src/v2/control-plane/worker-hub.ts`, `src/v2/server.ts`).** Worker clients now send a masked RFC 6455 Close frame before ending the socket so reverse proxies propagate disconnects immediately, and `WorkerHub.pruneStaleWorkers` reconciles orphaned `online` worker rows hydrated from PostgreSQL on startup or heartbeat expiry.

## [0.164.0] - 2026-12-14

Rollout: additive only. Backwards-compatible with `0.163.0`.

### Added

- **Fail-closed Worker WebSocket upgrade auth (`src/v2/server.ts`, `src/v2/main.ts`, `src/v2/worker/ws-client.ts`).** Enforced `authenticateRequest` (`order` or human `approve` scope) on `/v2/ws/worker` upgrades in production, omitted default `:443`/`:80` ports from WebSocket `Host` headers, added Bearer `Authorization` header support, and added RFC 6455 client Pong replies.
- **Atomic bulk tracker import API and remote pusher (`src/v2/control-plane/http.ts`, `src/v2/control-plane/pg-store.ts`, `src/v2/tracker/push-to-remote.ts`).** Added `POST /v2/workspaces/:ws/tracker/import` executing a single PostgreSQL transaction per workspace plus a local-to-remote parity-verified importer.
- **Standalone Machine Worker daemon entrypoint (`src/v2/worker/main.ts`).** Added a runnable worker CLI probing `podman`/`/dev/kvm` drivers with jittered exponential backoff reconnects and `--once` welcome smoke mode.

## [0.163.0] - 2026-12-14

Rollout: additive migration (`sql/v2/002_store_persistence_columns.sql`) applied automatically on boot and via `bun src/v2/migrate.ts`.

### Added

- **Full PostgreSQL 17 persistence for `ControlPlaneStore` (`src/v2/control-plane/pg-store.ts`, `sql/v2/002_store_persistence_columns.sql`).** Added `PostgresControlPlaneStore` with single-query startup hydration across all 18 operational and tracker tables, write-through persistence for every mutation, identity sequence sync (`djinn_messages.seq`, `events.seq`), AES-256-GCM workspace key bytea round-tripping, and `PG*` env-based `psql` execution (zero secrets in process argv).
- **Workspace management endpoints (`src/v2/control-plane/http.ts`).** Added `GET /v2/workspaces` (`fleet.read`) and `POST /v2/workspaces` (`policy.write`, human-only) so workspaces can be created and persisted over HTTP.
- **Automatic startup migrations and PostgreSQL store wiring (`src/v2/main.ts`).** Runs idempotent `applyMigrations` and connects `PostgresControlPlaneStore` automatically whenever `DATABASE_URL` is configured.

## [0.162.0] - 2026-12-14

Rollout: additive only. Existing setups stay untouched until explicit operator cutover.

### Added

- **NixOS `microvm.nix` `SandboxDriver` (`src/v2/worker/microvm-driver.ts`).** Added opt-in Firecracker and Cloud Hypervisor microVM spec generation with zero guest network interfaces, read-only `/nix/store` over `virtiofs`, `vsock` Capability Proxy transport, `.git` write denial, and `detectAvailableDrivers` probing `podman` and `/dev/kvm`.
- **Public docs site, leak scanner, and v2 cutover guide (`docs/v2/architecture.md`, `docs/v2/cutover.md`, `scripts/build_docs_site.py`, `.github/workflows/docs.yml`).** Added generic v2 architecture and ordered cutover documentation, a zero-dependency Python 3 static HTML docs builder with mandatory `--check-leaks` scanning, gitignored `/site/`, and a GitHub Pages workflow.
- **Production Control Plane entrypoint and container image (`src/v2/main.ts`, `Dockerfile`).** Added fail-closed production server startup with `::ffff:` IPv4-mapped proxy IP normalization, `/` redirect to `/v2/ui`, non-nested PostgreSQL migration transactions, and a slim `oven/bun:1-debian` image with `postgresql-client` and `tini`.

### Fixed

- **Gate command registry (`src/harness/gate-words.ts`).** Registered `console` in `DARIUS_COMMANDS` to keep the legacy gate word table in sync with `src/cli/commands.ts`.

## [0.161.0] - 2026-12-14

Rollout: additive only. Existing setups stay untouched.

### Added

- **Collie v2 Wire v2 binary framing and client (`src/v2/collie/wire-client.ts`).** Added 4-byte big-endian framed JSON (`0x01`) and TermFrame (`0x02`) encoding/decoding resilient to arbitrary chunk boundaries, Unix socket and injectable stream client with `Hello`/`Auth` handshake, validated Djinn registration with workspace avatars, `FormAsk` emission/dismissal, and inbound operator steering and Hill answer callbacks.
- **Collie v2 bridge for Hill Candles, approvals, and live steering (`src/v2/collie/bridge.ts`).** Added `CollieV2Bridge` linking `ControlPlaneStore`, `McpEventsHub`, and `WorkerHub` with fail-closed operator device verification, first-answer-wins parity against the Web App, trusted event rulings, Djinn mailbox wakeups, and live worker steering delivery.

## [0.160.0] - 2026-12-14

Rollout: additive only. Existing setups stay untouched.

### Added

- **Tracker Postgres store and lossless markdown migration (`src/v2/control-plane/store.ts`, `src/v2/tracker/migrate-from-tree.ts`).** Extended `ControlPlaneStore` with milestones, specs, spec checks, worklog threads/entries, and atomic TTL spec claim leases (`acquireSpecClaim`/`releaseSpecClaim`), plus an idempotent markdown tracker importer, parity verifier, and markdown snapshot exporter.
- **Tracker HTTP API and Milestone Finder (`src/v2/tracker/finder.ts`, `src/v2/control-plane/http.ts`).** Added workspace-scoped tracker endpoints (`GET/POST /v2/workspaces/:ws/milestones`, `GET /v2/workspaces/:ws/milestones/:slug`, `POST /v2/workspaces/:ws/specs/:id/claim` with HTTP 409 conflict handling) and instant Milestone Finder rankings ("Last worked on", "Newest", and query scoring).
- **Standalone Automation Dashboard Web App (`src/v2/web/dashboard-ui.ts`, `src/v2/control-plane/http.ts`).** Added server-rendered HTML views at `/v2/ui`, `/v2/ui/w/:ws`, and `/v2/ui/w/:ws/milestones/:slug` with strict HTML escaping, Content-Security-Policy headers, workspace icon badges, DuckDB memory explorer, `/` and `Cmd+K` Milestone Finder dialog, and a plain top summary card on every milestone detail page.

## [0.159.0] - 2026-12-14

Rollout: additive only. Existing setups stay untouched.

### Added

- **Immutable event sink and partitioned Parquet flush (`src/v2/memory/event-sink.ts`).** Partitions unflushed events by `(workspace, YYYY-MM-DD)` without lossy compression, supports ZSTD Parquet conversion when `duckdb` CLI is available (with NDJSON fallback), and marks flushed rows idempotently.
- **Scoped DuckDB memory query layer (`src/v2/memory/duckdb-memory.ts`, `src/v2/memory/pi-tool.ts`).** Enforces read-only single-statement SQL, workspace-level isolation on `raw_events`, row-limit caps, two-zone provenance summaries, and quoted-data framing for Pi Djinns calling `query_memory`.
- **Memory API and console `/memory` (`src/v2/control-plane/http.ts`, `src/v2/console/app.ts`).** Added `POST /v2/memory/query` with `read` scope enforcement and `/memory [rulings|candles|findings|vigils|<SQL>]` with tab completion in `darius console`.

## [0.158.0] - 2026-12-14

Rollout: additive only. Existing 0.155.0 to 0.157.0 setups stay untouched.

### Added

- **v2 Worker sandbox, Capability Proxy, Pi runtime, and daemon (`src/v2/worker/`).** Added multi-repo git worktree management with plain git branch handoff and outside-the-sandbox commits (`worktree.ts`), sealed rootless OCI `SandboxDriver` (`oci-driver.ts`), outside-the-sandbox HTTP Capability Proxy with untrusted-input write blocking, SSRF guards, and auth-header injection (`capability-proxy.ts`), deterministic-first multi-provider Pi runtime with typed capability policies, spend/turn caps, and mid-flight steering (`pi-runtime.ts`), and zero-dependency RFC 6455 WebSocket worker daemon (`ws-client.ts`, `daemon.ts`) verified end-to-end against the Control Plane.

### Fixed

- **Clean Control Plane WebSocket shutdown (`src/v2/server.ts`).** Tracked upgraded worker sockets and closed them alongside `server.closeAllConnections()` during shutdown so `close()` returns immediately.

## [0.157.0] - 2026-12-14

Rollout: additive only. Existing 0.155.0 and 0.156.0 setups stay untouched.

### Added

- **`darius console` interactive TUI (`src/cli/console.ts`, `src/v2/console/`).** Added an `agy`-style slash-command terminal console (`/status`, `/auth`, `/db`, `/backup`, `/djinn`, `/candles`, `/workspaces`, `/workers`, `/help`, `/quit`) with tab completion, masked secret prompts, non-secret `v2-console.json` persistence, and a separate `0o600` local secret vault (`v2-secrets.json`). Supports `darius console status` and `darius console --exec "<cmd>"` outside a TTY.
- **v2 Control Plane core (`src/v2/control-plane/`, `src/v2/migrate.ts`, `src/v2/server.ts`).** Added idempotent SHA-256 verified SQL migrations (`src/v2/migrate.ts`), strict Control Plane store (`store.ts`), speakable durable Djinn mailboxes and plain git branch handoff (`djinn-engine.ts`), idempotent scheduler with three-strike Candle blocking (`scheduler.ts`), closed-loop Candles (`candles.ts`), fail-closed `X-Tailnet-Device` and three-scope auth plus AES-256-GCM workspace key vault (`auth.ts`), cursor-backed SEP-3415 MCP Events hub with allowlisted cross-workspace routing (`mcp-events-hub.ts`, `http.ts`), and a zero-dependency RFC 6455 Worker WebSocket hub (`worker-hub.ts`, `server.ts`).

## [0.156.0] - 2026-12-14

Rollout: additive only. Existing 0.155.0 hosts, stores, and timers stay untouched.

### Added

- **v2 Phase 0 contracts and schemas (`sql/v2/`, `src/v2/contracts/`).** Added PostgreSQL 17 initial DDL (`sql/v2/001_initial.sql`) covering workspaces, icons, workers, vaulted keys, speakable durable Djinns, mailboxes, jobs, runs, Candles, approvals, scoped API tokens, policies, spend, allowlisted MCP event edges, immutable events, and tracker tables.
- **DuckDB analytical views (`sql/v2/duckdb_views.sql`).** Added read-only views over immutable event logs (`v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, `v_vigil_latest`).
- **Typed v2 runtime validators (`src/v2/contracts/`).** Added zero-dependency strict TypeScript contracts and validators for immutable events and human-only `trusted` writes, the two-driver `SandboxDriver` seam (`container` and `microvm`) with untrusted-input write isolation, plain git branch handoff, 25-second heartbeat Worker WebSocket frames, three-scope HTTP/MCP authorization (`read`, `order`, human-only `approve`), read-only DuckDB SQL guards, SEP-3415 MCP Events, and Collie Wire v2 Djinn registration, avatars, badges, and Candle `FormAsk` payloads.
- **Generic Bay deployment contract (`deploy/bay.toml.example`, `docs/v2/bay-deploy.md`).** Added a validated manifest template and deploy guide for running the v2 Control Plane on Bay with `[needs.postgres]`, release migrations, tailnet identity proxy gating, and long-lived worker WebSockets.

### Fixed

- **Date-sensitive unit tests (`test/digest-daily.test.ts`, `test/run-keys.test.ts`).** Isolated the live-clock batch digest test into its own throwaway state directory so it cannot collide with fixed December 2026 dates, and computed a future reset date in the plan-limit test instead of hardcoding `Dec 2`.

## [0.155.0] - 2026-11-30

Rollout: update every host before a `.darius.toml` gets an `[orders]` table: an older darius refuses the section and skips the workspace. Nothing changes for a workspace without one.

### Added

- **Orders: a djinn you can talk to.** `darius order add "<task>"` makes an order: an id, the branch `darius/order-<id>`, a git worktree under `$XDG_DATA_HOME/darius-orders/<project>/<id>`, and a first run that starts at once. `darius order continue <id> "<text>"` adds your next text and starts the next run in the same worktree, in the same Claude session when this host still has it. `order list`, `order show` (texts, runs with their result lines, commits, the diff stat against the base) and `order done|cancel [--remove]` complete the verbs. See "Orders" in `docs/concept.md`.
- **`[orders]` in `.darius.toml`.** `ritual` names an on-demand ritual in mode act whose policy, profile and box keys every order run uses; `base` and `per_day` (default 20) are optional. `marker check` refuses a missing ritual, a cadence or a mode below act, with the line.
- **darius commits, the djinn edits.** An order run works in its worktree, where the box keeps the worktree's `.git` file and the main repo read-only, so the djinn cannot commit, push or move a branch. After the run, outside the box, darius commits what changed as `darius djinn`, with no hooks, and records `order.committed`. It never pushes and never merges an order branch.
- **One active order per workspace.** While a run of the order ritual is open or held, other orders wait as queued; when a run ends, the same process starts the oldest queued one. `order add` and `order continue` start the work as a transient user unit with the timer's PATH (else a detached process with a log) and answer at once; `--wait` runs it in the terminal.
- **Keys and a daily limit.** `--key K` answers a repeated request with the same order and `replayed: true`, and writes nothing. `per_day` caps `order add` plus `order continue` per day.
- **Ledger lines** `order.created`, `order.said`, `order.committed`, `order.closed`, and an optional `order` on `run.started`.
- **Talk to a djinn from the phone (Collie side of orders).** With orders on, the Collie agent shows one pane per open order of a project whose order ritual has its home on this host (last 7 days), with your texts, each ended run and the order's state. A text on an idle or failed order continues it; a starter per project, `New order: <project>`, opens a draft whose first text starts an order. The acts run in the background, so the agent never waits. See docs/collie.md, "Orders".
- **`darius collie orders on|off|unset [--target <host>]`:** a third switch, a `collie.orders` line in `_global`, off by default. `on` refuses unless question cards are on for that host with a unit. `darius collie status` prints an `orders:` line, and `--json` has `orders`.
- **Send and starters only with the cards' caller rule.** With orders active the caps are `history`, `asks`, `send` and `starters`, and every act passes the rule of the cards' units. Read only and cards only keep exactly their caps.

### Changed

- **The gate lets an order run write its worktree.** `policy.json` of an order run carries `write_root`, the worktree's real path. A write tool may write a path strictly inside it: absolute against the call's cwd, no `..`, no `.git`, `.claude`, `.darius.toml` or `.mcp.json` segment. Report mode never does. Without `write_root` every decision is as before.
- **The order ritual runs only for an order.** `darius run now` of the `[orders]` ritual skips as `order-only`: in the checkout it would edit the main checkout. A `run resume` of a held order run works in the order's worktree and starts the queued orders after it.
- **Every order verb refuses inside a run**, and the box broker still passes only `run hold` and `run complete`.

## [0.154.1] - 2026-11-30

Rollout: update each host that runs rituals in the box. Nothing else changes.

### Fixed

- **A gate hold inside the box held nothing.** When the `PreToolUse` hook (`darius policy-check`) held a call in a boxed run, it wrote `run.held` itself, but the store is read-only in the box, so the write failed. The call was denied with a text that still said the run was held, the run stayed running and the operator got no question. The hook now sends the hold to the box broker as the run's own `run hold <run> --question=<reason>`, the way `darius run hold` does in the box. Outside the box nothing changes. The `run.held` line of such a hold names the run (`claude:<run>`) as `who`, as every hold through the broker does, and not the session.
- **A deny never says the run is held when it is not.** When the broker refuses or fails, the hook reads the ledger again: if the run is held by then (a parallel call held it), the deny says so; otherwise it says the hold could not be recorded and the call is denied. An error in the hook also gives a deny without "The run is now held".

## [0.154.0] - 2026-11-30

Rollout: update the host that serves the web app, then restart `darius serve`. Nothing else changes. The "Needs you" count can go UP on the first load after the update. The web app used to see only the newest 20 runs of each workspace, so an old open question or an old held run was hidden. The inbox reads every run, so those items show now. To clear one, run the command on its card, or list them all with `darius inbox`: the command under each item (`darius run show <run>`, then `darius run ack <run>` to acknowledge it or `darius run ack <run> --note ...` to answer it) is the one that ends it.

### Changed

- **The web app takes "Needs you" from the server inbox.** The list on `/all` and on a workspace page, the count in the headline, the badge of each workspace in Places, the "N need you" of the Workspaces and Machines pages and the total of the all-workspaces row come from one list: `collectInbox` (0.153.0), handed to the app as `WebContext.inbox`. The browser keeps no rule about what waits, so the web app, `darius inbox` and `GET /api/inbox.json` cannot differ. The cards keep their look, their links and their buttons (answer a question, answer a hold, acknowledge a failure, answer or accept a candle, check a vigil now); each card takes the run, candle or vigil its item names for its form.
- **Cards come in the order of the inbox:** critical first, then the oldest first. Before, a lit candle came first and the rest by kind.
- **An item that has waited more than 14 days shows its age, "60 d",** in the muted colour after the sentence on its card.
- **Some card sentences changed with the source.** A held run, a run that asks and a failed run say when the item began to wait (the hold line, the end of the run) and no longer the start of the run. A blocked key says "Rejected by the provider, so runs that need it stop. Set a new key."; the next step comes from the server.
- **The server caches the inbox for 10 seconds, like the status,** and clears it after every write through the web app.
- **`darius-selftest` stays out of every total** unless the operator shows it, as before; the inbox read for the web app lists it, and the app filters.

### Added

- **`WebContext.inbox()`** (`src/web/api.ts`), and `includeSelftest` in the options of `collectInbox`.
- **`earlier` on a `question` item:** the runs of older open asks of the same ritual, newest first, at most 10. They fold under the card and add to no count. **`fix` on a `key-blocked` item:** the next step in one sentence. Both are new fields of `/api/inbox.json` and `darius inbox --json`; no field was renamed or removed. The text form of `darius inbox` is unchanged.

### Removed

- **The browser's own rules for "Needs you"** (`needCounts` over the status, `needPartsOf`, `projectNeeds`, the held, ask, failed, stuck, vigil, key and unreadable cards built from `HostStatus`). `lib/inbox.ts` only filters, counts and words the server's items. The fixture comparison in `test/inbox.test.ts` is now a plain expected-counts test.

## [0.153.0] - 2026-11-30

Rollout: nothing changes until a person runs `darius digest daily on`. The inbox and the digest are read only, work on any host that has the update, and write nothing. A darius that is not updated ignores the `digest.daily`, `digest.try`, `digest.sent` and `digest.failed` lines.

### Added

- **`darius inbox [--project P] [--json]`: one list of everything that waits for you, across all workspaces.** Kinds: `hold`, `question`, `failed-run`, `stuck-run`, `candle`, `vigil`, `key-blocked`, `unreadable-project`. The rules are the browser's rules for "Needs you" (`needPartsOf`), written again on the server from the same sources; findings are not in it, the project that tests darius itself is left out unless named, and imported and acceptance runs are left out. Each item has a stable id (it ends with a short hash of the raw reference, so two keys that show alike keep two ids), a severity, the time of the line that made it wait, the host that wrote it, a clean one-line title (control characters dropped, secrets masked, at most 160 characters), the web path the browser card links to, and the one command to run (`act`, never one with an answer in it). Critical first, then the oldest first. A paused flagged vigil waits for nobody, and its stuck check is a stuck run, as in the browser. A candle key that is not safe to show stays out of `ref` and `act`, and the `href` is the candle list. Vigils that only a legacy checkout holds are never flagged, so they are not read. It reads all runs of a workspace, where the browser sees the newest 20. Read only; it refuses inside a run.
- **`GET /api/inbox.json` (`?project=`).** The same list as JSON, with the same access as the other read routes.
- **`darius digest [--since 24h|7d|ISO] [--json]`: the facts of a window across all workspaces.** Runs that started in it by state (complete, failed, held, running, abandoned), failures by reason, cost split into billed (key runs) and notional (plan runs), sessions darius stopped and partial figures, rituals blocked now, lit candles, each key's month spend against its budget, and the counts and first five items of the inbox. A run counts once, in the window of its start, in the state it has at send time; cost counts by the time of each `run.cost` line. A closed run with another outcome counts under `other`. Imported runs, their cost lines and the `darius-selftest` project are left out. Money sums are rounded to 6 decimals, and every string from a ledger or an error is cleaned as an inbox title is. It reads the ledgers, not the newest 20 runs of the status. At most about 40 lines and 100 columns. Read only; it refuses inside a run.
- **The daily digest send, off by default.** `darius digest daily on [--at HH:MM] [--email] [--all-hosts]`, `off|unset [--all-hosts]`, `status [--json]`: a `digest.daily` line in `_global` (host id or `*`, the newest line per target wins, a host's line beats `*`). Default 07:30 local time, latest 23:30 (a later `--at` is a usage error: the 15-minute timer needs a batch after it on the same day), by push; `--email` also mails the full text to the `to` list of `email.json` (no new field). Only the timer batch (`darius run-due`) sends it, after the alerts; `run now`, `run resume` and `run follow-up` do not. The watcher host (the one that raises the stale-backup alert), chosen only among the hosts whose own switch is on, sends it when the local time is at or past the send time and no `digest.sent` line exists in `_global` for the local day. The digest covers the window from the send time of the local day before to the send time of today, both from one local-time function, so a day with a clock change loses and repeats no hour. The push is titled `darius: daily digest`, says the headline and links to the Overview of all workspaces. **Write before send:** a `digest.try { day, n }` line comes before any push or mail, and when it cannot be written nothing is sent. The try lines cap the day at three tries, 60 minutes apart, even when an outcome line cannot be written. A send that no channel took, or a throw while building the digest, writes `digest.failed`. When one channel worked and another failed, `digest.sent` names the channels that worked and `failed_channels`, and the day is done; `status` shows it. A host with no channel the switch asks for writes nothing. One run of this job makes no model call and no paid call. It is a person's verb: the CLI refuses inside a run. The gate has no rule for it. Two hosts with a stale view of each other can both send on one day (the limit of the alerts).
- **`darius doctor` warns** when the daily digest is on, this host is the watcher, and push (or email, when chosen) is not set up here.

### Changed

- **`gate-words.ts` knows two more commands**, `digest` and `inbox`, which `test/run-verbs-gate.test.ts` checks against the registry. No gate rule changed.
- **`--email` is a boolean flag** of the argument parser.
- **`src/web/keys.ts` has `blockedKeys`**, which `keyNeeds` now uses: the same keys, with the fingerprint and the block line.

## [0.152.0] - 2026-11-30

Rollout: nothing changes until a person turns question cards on (`darius collie cards on --unit <name>`) on a host whose agent is on. A darius that is not updated ignores the `collie.cards` lines and keeps its own push for every held run. The CLI and gate change for `darius run answer` and `darius run resume` applies on each host as it updates.

### Added

- **Question cards in Collie.** A held run shows one card for its current hold: a text card for one question, a form with one required text field per question (`Question N`) for two to six, and none for more (the held notice stays). The card holds every question, cleaned, masked and clipped to 2 KiB; each answer may have up to 500 characters. Ids are `hold-<holdFrom>` on the run's pane, so a restart raises the same card again before the agent says it is ready.
- **An answer on a card resumes the run through the web app's own path.** The answer is made plain (blanks collapsed, control characters dropped, trimmed); an empty or too long one is refused with a notice and a new card (`hold-<holdFrom>-r<k>`). A usable one writes `run.answered` with `who` `collie:phone`, starts `darius run resume` and waits for its first line, then one notice says what happened: the run continues, starts again soon, the resume was refused with its reason, or the run was already answered elsewhere (then nothing is written). A card whose hold is answered in the web app or the CLI, or that is no longer held, closes as decided in the program.
- **A second switch, `darius collie cards on --unit <name> [--unit <name>...] [--no-own-push] [--all-hosts]`, `cards off|unset [--all-hosts]`.** A `collie.cards` line in `_global`, off by default, that names the systemd units whose processes may answer a card and whether darius keeps its own push for a held run (`own_push`, default true). A person's verb: it refuses inside a run, and the gate denies it (`changesCollie`).
- **`darius collie status` says whether question cards are active, and why not.** One line `question cards: ...`, and `cards` in `--json` (setting, units, push, `active`, `why`). The probe reads the wire's caps (`asks`).
- **The caller rule.** With cards active the agent declares the caps `{ history, asks }` and gives the SDK a caller rule that allows an act only from a process whose systemd unit is one of the named units (exact match; no pid, no unit or a throw is a refusal). Cards are active only when the agent is on, the cards switch is on with a unit, and the SDK took the rule (Bun on Linux). Otherwise the agent stays read only, with `{ history }` and the default descendant check. The web service reads both switches every 60 s and reopens the socket when the caps or the rule change.
- **`scripts/vendor-collie-sdk.sh <version> [<integrity>]`** checks the tarball against an expected sha512 besides the registry's, and writes it to `vendor/collie-durable-sdk/INTEGRITY`.
- **The gate reads the shell's expansions.** Every text rule (all twelve, `clearsRunMarker` included) also reads the line with `${NAME:-w}`, `${NAME-w}`, `${NAME:=w}`, `${NAME=w}`, `${NAME:+w}` and `${NAME+w}` as `w`, `$IFS` as a blank, and a brace list as its words, and denies when any reading matches. `exec -c` counts as clearing the run markers.
- **A run names a darius command plainly.** In a command whose program is darius (the name, a path that ends in `/darius`, or after bun, node, tsx or deno a `cli.ts` that resolves against the call's cwd to darius's own entry or another darius checkout's; another project's `tools/src/cli.ts` is not darius), the command word must be a literal word of a known darius command. `darius --version`, `-v`, `--help`, `-h` and `--skill` pass, and so do words the parser refuses unless the shell builds one of them, and the verb of `run`, `ritual`, `collie`, `watch`, `login` and `key` a literal word; a `$`, a backtick, a `{`, an unknown word and a darius whose command `xargs` would feed are denied. After another project's `cli.ts`, only darius's person verbs of `run` are denied (`run resume-import` passes). A program word the shell builds (`$D`, `$(command -v darius)`) followed by a person's verb pair is denied. Quoted and substituted text is read again as a line of its own. The words `run answer` and `run resume` stay denied after any program, and the deny says how to search for them. A line that names `darius-collie` or `cgroup.procs` is denied.

### Changed

- **The vendored Collie SDK is `@colliepwa/durable-sdk` 0.3.0** (pinned sha512 `sha512-eDZnt+zvYUUZoq0fbFqfCAudxgDFwOxR6WmGIjw3Qg5mrLLapbVndm6Ac6IOhNRNk9XAMEhBAwTQNnqhEW9fGQ==`), for its caller rule and `systemdUnitOf`.
- **A run can no longer answer or resume a hold.** `darius run answer` (both forms) and `darius run resume` refuse while `DARIUS_RUN` or `DARIUS_RUN_POLICY` is set. The gate allows only the verbs of `darius run` a run uses (`hold`, `complete`, `show`, `list`, `proposal`, `watch`), read with the CLI's own parser in both readings of the line, and denies the rest (`answer`, `resume`, `ack`, `ack-earlier`, `now`, `start`, `follow-up`, an unknown or unparsable verb). The words `run answer` and `run resume` are denied after any program, so a program word from a variable or a substitution does not hide them (`npm run resume` is denied too). The rule only adds denies.
- **The answer and resume of `POST /api/run/answer` live in one function, `answerHeldRun` in `src/runner/answer-held.ts`**, which the web endpoint and the question cards both call. The endpoint's replies are unchanged.
- **darius's own push for a held run** is left out (not sent, not failed) when the host's cards switch has `own_push` false, the agent is on with a unit named, the web service's live note says the cards are active, and that hold really gets a card (the same card builder, per `run.held` line; a hold whose cards reached the raise cap gets the push at the next flush). In any doubt the push goes out. The SDK does not say whether a client is attached, so the docs say to use `--no-own-push` only after a card arrived on the phone.
- **The caller rule reads `/proc/<pid>/cgroup` itself.** It allows only a cgroup v2 path `/user.slice/user-<uid>.slice/user@<uid>.service/[<x>.slice/...]<unit>` with darius's own uid and a named unit as the last segment, and not the SDK's `systemdUnitOf`, which takes the last unit segment of any path.
- **The vendor script builds the new folder beside the old one and swaps it in with `mv`,** refuses a file path that leaves `dist`, and leaves the old folder untouched when a step fails. `DARIUS_VENDOR_TARBALL` takes a local tarball for its test, and then needs the expected integrity.
## [0.151.0] - 2026-11-30

Rollout: a darius before 0.151.0 reads the new `run.cost` fields as unknown and ignores them, and it sums `cost_usd` as before, so mixed hosts agree on new lines. Held-and-resumed runs before 0.151.0 are counted too high: their second `run.cost` line holds the whole session's figure, so the run's cost and the key's monthly spend count the first part twice. Old lines are not rewritten.

### Added

- **darius stops a session whose run has ended.** A headless session can stay alive after it completed or held the run, for example while a background command runs, and it then held the batch until the run timeout. Now, once the run's phase in the ledger is closed or held and a turn ended after that, darius waits 5 s for the process to exit, then stops its group (SIGTERM, then SIGKILL after 5 s). When no turn ends within 120 s of the phase change, darius stops it anyway. darius reads the phase at most every 2 s and at each turn end, and parses the ledger only when its files changed. The stop is not a failure: the run keeps its outcome. Background commands stay allowed.
- **`stopped: "after-run-end"`** on the `run.cost` line and on the batch report entry of a run whose session darius stopped. The text report adds a note, not a warning, and never reads "claude exit none" for it. `darius run show` prints "session: the session stayed alive after the run ended, so darius stopped it; the run keeps its outcome", and `run show --json` has `stopped`.
- **`ended` on every `run.cost` line:** `clean` when the process ended with an exit code that is not 137, with no signal and no spawn error, else `killed`. Claude Code saves a session's cost total only on a clean end, so the next resume reads it.
- **A new cost source, `partial`.** A session stopped by the 120 s rule may have had a turn in flight, so its figure may be too low. The budget and the run's cost count it as a real number. `darius run show` prints "partial" after the cost, and `run show --json` and `run list --json` carry `isPartial: true`.
- **A stop ends the harness first.** At the run timeout and at the end of a session, darius takes the launch's process tree from /proc and sends SIGTERM to the harness process itself: the child, or the first process behind the sandbox prefix that is not bwrap (in the box, `darius box enter`, which passes it on). After up to 3 s the group gets SIGTERM, 5 s later SIGKILL, and last every process of the tree that is still alive gets SIGKILL. With no /proc it is the group signal as before.
- **New `run.cost` fields:** `results` (how many results the harness gave), `api_ms` (the harness's API time for this process), `session_id`, `session_total_usd` and `session_api_ms` (the raw figures the harness gave for its whole session).

### Changed

- **The headless launch reads the stream.** `claude` starts with `--output-format stream-json --verbose` (with `-p`, stream-json needs `--verbose`). darius reads stdout line by line while the process runs and keeps only a 16 KB tail for the failure blob; it no longer holds the first megabyte of stdout. A line over 1 MB is not parsed, except a line that ends a turn (a `result` event, read from its first characters), which may grow to 32 MB; one that grows past that counts as a turn end, and the cost is `partial`. Output that is one JSON object, as the json format printed it, still works, but only an object with no `type` or with `type` `result`. The harness check reads the stream the same way. The adapter contract has `outputReader()` in place of `parseResult()`: `line`, `endsTurn`, `missed` and `facts`.
- **The facts of a run come from every result.** Claude Code gives a result at the end of each turn, and a session that wakes up for a background command gives another one (measured on 2.1.332). The cost is `total_cost_usd` of the last result, the turns are the sum of `num_turns` over all results, and failure classification reads the last result. If any result says `error_max_turns`, the reason is `turn-limit`.
- **`duration_ms` on `run.cost` is the wall time darius measured** for the whole process. Before, it was the harness's figure for its last turn only.

### Fixed

- **A held-and-resumed run counted its first part twice.** `total_cost_usd` counts the whole session, also the part before a `--resume`, but Claude Code saves that total only when a process ends cleanly (by itself, or exit 143 after its own SIGTERM); after a SIGKILL a resume starts from the last clean total, or from 0 (measured on 2.1.332). The line of a resumed session now holds the figure minus the `session_total_usd` of the latest earlier line of the run and session that is not `ended: "killed"` (a line without `ended` counts as clean; a line without `session_total_usd` gives its `cost_usd`). With no such line, or for a fresh session, the baseline is 0. A figure below the baseline is recorded as it is. A line without `session_id` counts as the resumed session unless a later `run.resumed` says the session changed. The key's monthly spend and the spend limit of the next key run follow from the corrected lines. `--max-budget-usd` is unchanged: it counts only the spend of this process (measured).
- **Behind bwrap a stopped harness got SIGKILL with no grace.** The group SIGTERM killed bwrap first, and `--die-with-parent` then killed the harness, so Claude Code saved no cost total, and in the mask a background command lived on. Now the harness gets the SIGTERM first and exits 143.
- **A session that woke up again under-counted its turns and time.** The json format reported only the last turn.

## [0.150.0] - 2026-11-29

Rollout: every host keeps its own block, decided from the runs it started and written as `ritual.blocked` in the project ledger. A darius that is not updated ignores the `ritual.blocked` and `ritual.unblocked` lines and the `reason` field: it never blocks, never skips a blocked ritual and keeps starting it. Update all hosts together.

### Added

- **A structured reason on every failed run.** A `run.completed` with outcome `failed` that the runner writes now carries `reason`, one of `key-rejected`, `no-credit`, `plan-limit`, `rate-limit`, `spend-limit`, `no-hand-in`, `timeout`, `auth-failed`, `box-broken`, `not-started`, `turn-limit` or `harness-error` (`unknown` is only what a reader shows for a line with no reason and no `failure`). `failure` stays as it was: it is still the trigger of key and login blocks. One function, `decideReason` in `src/runner/failure.ts`, decides the word from the facts the failure blob's prose uses, so word and prose agree. `turn-limit` reads the result's `subtype: "error_max_turns"` and `harness-error` the subtype `error_during_execution` or `is_error` (Claude Code 2.1.332). A run the model fails itself (`run complete --outcome failed`) gets no `reason`.
- **The reason is shown.** `darius run show` prints `reason: <word>. <sentence>`, `darius run list` and `run show` print `(failed, <word>)`, `run list --json` and `run show --json` carry a new `reason` field (null for a run that did not fail), the batch report entry carries `runReason`, the web status payload carries `reason` on each run, and the run page prints the word and its sentence. A reader of an older line falls back to its `failure`, else `unknown`.
- **The tools a ritual needs are checked inside the box, before any model call.** After the gate preflight and before `run.started`, one spawn through the run's sandbox prefix (30 s) runs `command -v` for every program the `may` rules name. A tool the box lacks skips the ritual as `tool-missing` with the detail `inside the box: <names>`; a spawn that fails or times out skips it as `box-broken` with the detail. No run starts and no model is called. The host check on the runner's PATH stays, and still serves the dry run.
- **Three equal failures in a row block the ritual.** After a failed run with a ritual-level reason (exactly four: `no-hand-in`, `timeout`, `spend-limit`, `turn-limit`), the runner looks at the last three runs of that ritual that this host started. When all three failed with the same reason of their own, it writes a `ritual.blocked` line and lights one candle per block and host, `ritual-blocked:<host>:<slug>` (a key over 120 characters is cut and ends with `-` and eight characters of the sha256 of the full slug; a block is never written without its candle), severity high, with the reason in plain words, the three runs with their start times, `darius run show <run>` and the unblock command, and sends the notice once the run's sandbox has closed. The other reasons never block a ritual, because none of them says anything about the ritual: `plan-limit`, `rate-limit`, `key-rejected`, `no-credit` and `auth-failed` are faults of a login, a key or the provider, `box-broken` and `not-started` (the harness is missing) are faults of the host, and `harness-error` also covers a provider outage or a network fault. A block applies on the host that wrote it. A run the model failed itself, a run from before this version and a follow-up do not count.
- **`darius ritual unblock <slug>`.** Ends every active block of the ritual, on all hosts: one `ritual.unblocked` line per blocked host (the line names that host in `block_host`) and one `candle.blown-out` per candle, and it prints which hosts it unblocked. Runs before the newest unblock never count toward a new block. On a ritual that is not blocked it says so and exits 0. It refuses inside a run, and the run gate denies the line (`changesRitualBlock`). `--json` is supported.
- **The block is shown.** `ritual list` (`blocked=<reason>`, and `blocked` in `--json`), `ritual show` (a line with the reason and the command, and `blocked` in `--json`), `darius due` (the ritual stays due and reads `[DUE BLOCKED <reason>]`; `blocked` in `--json`; `due --brief` names the unblock command), the web status payload (`blocked` with `reason` and `since` on each ritual row) and the ritual page (the word "Blocked" and a note with the reason and the command). `darius doctor` prints one WARN line per blocked ritual with the unblock command (section "Blocked rituals", field `blocked` in `--json`).
- **A new skip reason, `ritual-blocked`.** A blocked ritual is skipped with it by the timer and by `run now`, and the dry run shows it. It is not a failing skip: the timer stays quiet (exit 0, not news, no alert of its own), the daily digest lists it once a day, and the candle is the notice. A person who asks (`run now`, `run resume`, `run follow-up`) gets exit 1 and the unblock command.
- **The activity feed shows the block.** The web activity feed has two new kinds, `ritual-blocked` ("Ritual blocked on <host> by <who> after 3 equal failures (<reason>)") and `ritual-unblocked` ("Block on <host> ended by <who>").

### Changed

- **The gate rule for `darius ritual unblock` lists what a run may use, and denies the rest.** `changesRitualBlock` is built as the Collie rule turned round. After `darius ritual`, the word `unblock` anywhere in the command is denied, also as a slug. Else the gate reads the verb with the CLI's own parser, so a flag takes the next word exactly when the CLI says so (`--note list unblock x` has the verb `unblock`), and only `add`, `list`, `show`, `set`, `pause`, `resume`, `retire`, `reconcile` and `export` pass. `--help` and `-h` pass only before any bare `--`, because the CLI looks for no help after it. A verb built by the shell (`$V`, `$(echo unblock)`, a pipe into `xargs darius ritual`) is denied.
- **A quoted flag value with a blank no longer hides the command word from the gate.** `darius --who 'a b' watch set hc` (and the `collie`, `login` and ritual rules) is denied. These four rules read the line twice: as before, and with the blanks of a long flag's value as no word break (`--who 'a b'`, `--project="a b"`, `--who=a\ b`). They deny when either reading matches, so the second reading only adds denies. Every other rule reads the line as before. The `watch`, `collie` and `login` rules no longer take a read verb after a bare `--` as a read (`darius watch --project -- --help set hc`).
- **The shared candle code lives in `src/core/candle-light.ts`.** `candle light`, a failing vigil and a blocked ritual build their `candle.lit` line, and a vigil or a block puts its own candle out, through one module.
- **The harness check keeps no session on disk.** It passes `--no-session-persistence` (print mode only) to `claude`. A real run does not: the watch viewer and the Collie agent read its transcript.
- **The failure blob** has a new field `reason_code` with the word, next to its prose `reason`. The prose of a run that hit its turn limit or ended with an error result is new.
- **The `ritual` verb list in the skill and in `darius help` does not name `unblock`.** It is a person's verb, as `watch set`; `darius ritual --help` lists it.
- **`darius doctor --json`** has a new field `blocked` in its `darius` object.

### Fixed

- **A tool that is on the host and not in the box cost a model session.** The model found out when the first call failed. The tool check inside the box finds it before the run starts.
- **A ritual that failed the same way every day kept costing a session a day.** In November about a third of the runs failed, most for one reason day after day. A ritual stops itself after three equal failures.
- **The harness check left one session folder behind each time.** Claude Code makes `projects/-tmp-darius-harness-check-XXXX` for the check's temp dir, with an empty `memory` folder inside, even with no session on disk. After the check darius removes that one folder, only when it lies directly in the config dir's `projects` folder, is named from the temp dir by Claude Code's own rule, is a real folder, and holds nothing but empty folders. Older folders are not touched.

## [0.149.0] - 2026-11-29

### Added

- **darius in Collie as a durable agent, read only.** The phone app Collie can show each unattended run as one conversation. darius implements Collie's durable agent SDK (`@colliepwa/durable-sdk` 0.2.0, MIT). One workspace `darius`, one tab per project (`djinn <project>`), one pane per run that this host started, with the ritual's title. A running run is `working` with its login and model as the subtitle. A held run is `waiting` with the badge `held` and a notice with the questions. A failed run is `idle` with the badge `failed` and the reason, and keeps its pane until it is acknowledged, a newer run starts or 48 hours pass. A complete run shows its result line, and its pane closes 60 seconds after the end. Collie also lists the runs of the last 14 days and opens any of them.
- **Chat items from the run's transcript.** Each assistant text block is a reply. Each tool call is one tool item (running, then done, failed or denied by the gate). Only the `is_error` flag of a tool result is read: no tool output is ever sent. The summary of a call comes from an allow-list of input fields only (`command`, `file_path`, `path`, `notebook_path`, `pattern`, `glob`, `url`, `query`, `skill`, `subagent_type`, `description`): a Write's content, an Edit's old and new text and a Task's prompt never leave the host. Of a command only the first line is sent, with ` …` after it when more lines followed, so a heredoc's file content stays too. The end is one markdown item with the result line and the findings. Item ids come from the transcript's own ids, so a rebuilt pane replaces its items in place.
- **`darius collie status|on|off|unset [--all-hosts]`.** The agent is off by default. The switch is a `collie.agent` line in `_global` (a host, or `*` for all hosts; a host's own line wins), so it syncs. `status` says on or off and where that comes from, the socket path, whether the web service serves it (the wire's hello, 2 s), how many panes are open, and the one command you run to attach it: `collie durable attach darius --socket <path> --restart`. darius never runs that command itself. `on`, `off` and `unset` refuse inside a run, and the run gate denies the line.
- **The agent runs in the web service.** `darius serve` reads the switch at start and every 60 s, opens the private socket `$XDG_RUNTIME_DIR/darius-collie/agent.sock`, discovers new runs at most every 10 s and reads the files of open runs at most every 2 s, from the ledger cache the service already keeps. The SDK is loaded only when the switch is on. A failure to open is one journal line (and the SDK is closed again), and the web app works as before. `darius doctor` warns when the agent is on and the web service does not serve the socket.
- **A box check step, `collie-socket`.** It listens on a throwaway socket in the runtime dir and proves that neither it nor the agent's socket can be reached from inside a box. It is a skip, not a pass, when no socket existed to try.
- **A run's transcript is known when the agent is on for its host** (as when watch is on): a new headless session gets `--session-id <uuid>`, and `watch-run.json` in the run dir also records the work dir and the model.
- **The SDK is vendored** in `vendor/collie-durable-sdk/` (the published `dist` of the root, `./bun`, `./node` and `./core` entries, the license, `VERSION` and a checksum manifest). `scripts/vendor-collie-sdk.sh <version>` fetches a version with `npm pack`, checks it against the registry's integrity and rewrites the folder. Only `src/collie/` imports it. The Nix package ships the folder.

### Changed

- **The viewer of a run prints the same allow-listed tool summary** (160 characters). It no longer prints a tool's whole input as JSON: a Write's content or an Edit's text was on its screen, which is relayed to the phone.
- **The transcript and file-tail readers moved** from `src/surface/watch-view.ts` to `src/core/transcript.ts` and `src/core/tail.ts`, so the viewer of a run and the Collie agent share one parser. The viewer behaves as before.

### Fixed

- **A vigil check that failed for real was reported as "broken".** A `Pending:` clause now only decides `pending`. A result that does not match it falls through to the rule a check without a clause already had: a signal, no exit code, exit 124, 126, 127 or 128 and above (and a timeout) is `broken`; anything else is `unknown`, which the app words as "A check failed". A check that ends in `awk` with exit 3 for too little data (`Pending: exit 3`), 0 under a cap and 1 over it was `broken` at exit 1 and lit a candle that said "A check could not run". Exit 1 is now a failure, exit 3 stays pending, and exit 127 stays broken.
- **A run started from a terminal pane took over that pane's session in the terminal manager.** `darius run now`, typed in a pane, handed the pane's markers (herdr, tmux, zellij, hc, tern and rex pane and socket names) to the headless `claude` child, and the manager's session hook then reported the child's session for that pane: the phone showed the run in place of the real session. The headless launch, the harness check, the box and the login probe now take the parent's environment through one list (`src/core/multiplexer-env.ts`) that drops those names. `HERDR_BIN_PATH` stays. The herdr and hc surfaces already hand the manager only the run's own variables, so a new pane keeps the markers the manager sets for it.

## [0.148.0] - 2026-11-29

### Added

- **A headless run whose watch value is `hc` gets a viewer in an hc terminal.** A profile's `watch = "hc"` (or an operator default) starts `darius run watch <run>` in a herdr-core terminal next to a headless run, so the phone app that lists the terminals of an hc core shows the run. The run stays headless in every respect: it keeps its cost, its limits, its failure classes and the plan-to-key fall-over, and a key run can be watched. `watch = "off"` starts none. On the surfaces `hc` and `herdr` the key is ignored.
- **`darius run watch <run> [--project <name>]`.** The viewer, also for a person in any terminal. It prints a header (project, ritual, run id, login, start time), then each assistant text block of the Claude transcript (clipped to 600 characters) and one line per tool call (`tool Bash: date`), never a tool result, and the lines darius writes for the run (`run.log`, and the gate log's deny and hold decisions). When the run is complete, failed or held it prints the sign-off banner of `run complete` and exits 0. It exits by itself at the run's timeout plus 2 minutes, quietly on SIGTERM and SIGINT, and answers a typed line once: it takes no input.
- **A viewer that cannot start never fails a run.** The whole hc exchange has 5 seconds. Any failure is one `run.log` line and a `watch-fallback` warning in the batch report, and the run goes on without a viewer.
- **The status in the phone app.** In a terminal the viewer reports `working`, then `done`, `blocked` (a held run) or `error` to hc with an OSC 7501 sequence, as app `darius`, and stays 2 seconds so the report can be read.
- **Operator watch defaults.** `darius watch set hc|off [--workspace <project>]` and `darius watch unset` set what a run takes when its profile sets no `watch`. Each change is one `watch.default` line in `_global`, so it syncs. Precedence: profile, workspace default, global default, `off`. A run cannot change it: the CLI refuses inside a run, and the gate denies the line. `darius watch show [--json]` prints the defaults, whether an hc core answers here, and each ritual of the project here with its value and origin.
- **`darius profile add|set --watch hc|off`** for store profiles. An older darius refuses the key, in the marker and in a store profile: update every host to 0.148.0 before you use it.
- **A named transcript.** A new session of a watched run gets `--session-id <uuid>`, so the transcript path is known before the run ends (`~/.claude/projects/<work dir>/<uuid>.jsonl`). The terminal carries it as the label `claude.session_file`, with `darius_project`, `darius_ritual`, `darius_run`, `darius_watch`, `herdr.space` and `herdr.tab`. A resume goes on with its own session. After the run darius checks that the result's `session_id` is the one it passed, and writes one `run.log` line when it is not.
- **`darius doctor` warns when a ritual of the project here would get a viewer and no hc core answers**: its watch value resolves to `hc` by the real precedence on a headless surface. Outside a project it warns when the global default is `hc`. Any hc call starts a core when none runs (`hc server status` too, checked on hc 0.1.14), so the check may start one.

### Changed

- **The dry run names the viewer** when it is on, for example `headless, watched in hc (global default), plan login`. `--json` adds `watch` and `watchFrom`.
- **The hc client is shared.** The JSON-RPC call, the availability check and the removal of recorded terminals moved from `src/surface/hc.ts` to `src/surface/hc-rpc.ts`. The hc surface behaves as before.
- **A finished run's viewer terminal is removed by the rule of the hc surface**: when a newer run of the ritual started, or the run ended over 48 hours ago. The terminals `watch.json` records go only when their `darius_run` label names the run. A watched run also loses every terminal that carries both `darius_watch=1` and `darius_run=<run>`, found with one list call per pass, so a terminal hc created after the 5 s limit does not stay as an orphan.
- **The viewer prints no control byte.** Every line of a transcript, a log, the ledger or the marker loses ESC, BEL and the other control characters first, then has secrets masked, then is clipped. A forged OSC 7501 status or an OSC 52 clipboard write in a model's text cannot reach the terminal. Only the viewer's own status report bypasses it.
- **The viewer follows a resumed run from where the launch began** (the sizes of `run.log` and the gate log are in `watch-run.json`), looks for the transcript by its session id in every projects folder when the predicted file is missing after 10 s, and reads the files once more 1.5 s after it sees the end. `DARIUS_WATCH_LIMIT_MS` is at most 30 s.

## [0.147.1] - 2026-11-29

### Changed

- **The examples, tests and demo data use generic names only.** Sample people, hosts, projects and sites are placeholders such as `web:robin`, `host-a` and `acme-web`.

### Fixed

- **`darius login show` listed a retired ritual and warned about its missing profile.** A retired ritual never runs, so the text and the `--json` output now list only the rituals that can still run. A paused ritual stays.

## [0.147.0] - 2026-11-29

### Added

- **A login order in the marker.** A profile's `login` takes a list as well as one source: `login = ["plan", "key"]`. A run takes the first source that can start now and passes over the others. When none can start, it skips with the reason of the first source, and the detail names each source.
- **Operator login defaults.** `darius login set plan|key|plan,key|key,plan [--workspace <project>]` and `darius login unset` set the order that runs take when their profile sets no `login`, for one workspace or for all. Each change is one `login.default` line in `_global`, so it syncs to every machine. A run cannot change it: the CLI refuses inside a run, and the gate denies the line. Update every host to 0.147.0 before you set a default: an older host ignores it and takes the key when one resolves.
- **`darius login show [--json]`.** It prints the defaults, the plan login of this machine (present or not, and the plan type, from `claude auth status`), the plan blocks of every machine, and for the project here or `--project` each ritual with its order and where it comes from, read with the marker of the project's checkout on this host as a run reads it (with no checkout here it says so and shows no order). It never prints the account email or the organization.
- **`GET /api/login.json`, `POST /api/login/set` and `POST /api/login/unset`.** The same access and guards as the key paths. The Keys page loader has the login state as `login`.
- **A new skip reason, `no-login`.** The order names no source that the harness offers. Each harness adapter now lists its login sources (`logins`); Claude Code offers `plan` and `key`.
- **`darius doctor` warns when a default or a profile names the plan login and this machine has none.**
- **`darius setup` names the login default before the key prompt**, with the command that changes it.

### Changed

- **The dry run names where the login comes from and what it passed over**, for example `plan login (workspace default)` or `key 0123456789ab (global, global default), limit 5 USD (plan login passed over: plan-limit until 2026-12-02 02:00)`. `--json` adds `loginOrder`, `loginFrom` and `passedOver`.
- **`run.started` and `run.cost` lines carry `login_from`, and `login_passed` when a source was passed over.** `run.started` also gets `login`. `darius run show` names a passed-over source in one sentence.
- **`darius marker check` refuses a profile whose `login` names a source its harness does not offer**, and `--resolved` prints a list as `login: plan, key`. Its "not set" words now name the operator's default.

### Fixed

- **`darius vigil list` crashed in a folder with a marker and no tracker.** The hint that looks for projects in the folders below threw on an entry it could not read: a plain file such as `CLAUDE.md` (ENOTDIR under Bun), a folder this user cannot read (EACCES) or a link loop (ELOOP). It now skips such an entry; a link to a folder still counts.
- **`darius key set|remove|budget|unblock --project <name>` changed the global key.** The verbs ignored `--project` and fell back to the global scope. They now refuse it with exit 2 and name `--workspace <project>` or `--global`. `darius login set|unset` refuse it the same way.

## [0.146.2] - 2026-11-29

### Added

- **`darius run now <slug> --dry-run` names the login and the spend limit.** The line ends with `headless, key 0123456789ab (global), limit 5 USD`, `headless, plan login` or `headless, plan login, limit 2 USD`. A run that would skip for a key reason (`no-key`, `key-blocked`, `key-unreadable`, `budget-used-up`, `plan-limit`) still names the skip. `--json` adds `login`, `key`, `scope` and `limitUsd` to the entry of a run that would start.
- **`darius marker check --resolved <slug>` prints `login:` and `max_usd:`.** They are the `login` and `max_usd` of the ritual's profile, or `not set (...)` with what a run does then. `--json` adds `login`, `max_usd` (null when not set) and `profile`. The verb reads the marker only, never the key store.

### Changed

- **The login decision only reads.** `decideLogin` no longer writes the budget block. It returns the block, and `settleLogin` writes it. A dry run never settles, so it writes no ledger line. A real run and the gate check settle as before.
- **One constant for the 80 percent budget warning.** `BUDGET_WARN_SHARE` in `src/core/keys.ts` now serves the runner alert, the `budget-near` entry of `GET /api/keys.json` and the Keys page. The page gets it as `budgetWarn` in the Keys data. The value stays 0.8.

### Fixed

- **The demo showed the wrong ritual days in the first hours after local midnight.** The demo status gave its due days as UTC dates and its `today` as the local date, so in the hours when the two dates differ a ritual due today looked late, and one due tomorrow looked due today. Both now use the local date, as a real status does.
- **Three tests failed in the first hour after local midnight in CET.** The two demo tests in `test/web-hosts.test.ts` failed because of the demo bug above. The legacy test `add --stdin writes the piped body under the CLI's own frontmatter` compared the UTC date with the local `opened:` date; the legacy CLI is right to write the local date, so only the test changed.

## [0.146.1] - 2026-11-29

### Fixed

- **A ledger read could fail with "no such file".** A command that read the ledgers (`darius key list`, the web app, `darius due --all-projects`) while another process closed the open ledger file could fail with "no such file or directory". The reader now lists the files and reads again, up to three attempts in all.

## [0.146.0] - 2026-11-28

### Added

- **API keys.** `darius key set|list|check|remove|budget|unblock` stores a provider key (Anthropic, OpenAI, OpenRouter, Google Gemini) on this machine and hands it to the runs that need it. A key has a scope: `global` for every workspace, or `workspace:<project>` for one (`--workspace`). A run takes the key of its workspace first, then the global key. A blocked key of a workspace never falls back to the global key. darius refuses a symlinked `keys` folder, `keys.json` or `master.key`. `key set --replace-broken` moves a broken `keys.json` or `master.key` aside and starts a new one. `docs/keys.md` is the operator page.
- **What the encryption does and does not do.** The folder `keys` in the config folder (mode 0700) holds `master.key` and `keys.json` (mode 0600). Each key is sealed with AES-256-GCM under the master key, bound to its provider and scope. This protects a `keys.json` that leaks alone: a backup, a copied file, a log, a disk search. It does not protect against anyone who acts as your Unix user, because the master key sits next to the key file. The key never goes on a command line: `key set` reads a hidden prompt, stdin or a file, and refuses a word that looks like a key (exit 2). No output, `--json` included, holds a key. Machines sync only facts: the fingerprint (12 hex characters of the SHA-256), the label, the last check, blocks and budgets.
- **A key a run cannot see.** The run gate denies the config folder, `darius key`, `/api/key/` and `/api/keys.json`, and a shell line that reads an API key variable. `darius key` refuses while `DARIUS_RUN` is set. In the box the key reaches the harness on the stdin of `darius box enter --secret-stdin`, so it is never on disk. A plan run never sees `ANTHROPIC_API_KEY`; in a herdr tab outside the box the report warns (`herdr-env`). The box and the mask hide the whole `keys` folder behind an empty folder on every launch. darius makes the folder first, so a key set during a run never shows in it. Snapshots never pack it. The failure record never holds the key or a piece of it.
- **`login` and `max_usd` in a profile.** `login = "key"` runs with the stored key and skips as `no-key` when none resolves. `login = "plan"` runs with the Claude plan login and never a key. With no `login`, a run uses the key when one resolves, else the plan login, with a warning in the report and in `darius doctor`. From 1.0 a run needs a key or `login = "plan"`. `max_usd` sets the spend limit of one headless run (see "Spend limit"). See `docs/marker.md`.
- **Cost.** After each harness exit the runner writes one `run.cost` ledger line, for every outcome: `cost_usd`, `cost_source` (`harness` for a key, `notional` for the plan, `none`), `login`, `key`, `provider`, `model`, `turns`, `duration_ms`. `darius run show` prints the cost, and `run show --json` and `run list --json` carry `cost`, `login` and `key`. The web app shows them on the run page (Cost and Login), in a Cost column of the Runs list and as "Cost, last 30 days" on a ritual page, with a plan figure muted and marked "not billed".
- **Budgets.** `darius key budget <provider> <usd> [--reset-day n]` sets a monthly budget per key, counted over every run that used the key since its reset day, on any machine. From 80 percent darius sends one alert per key and period. At 100 percent the ritual skips as `budget-used-up`, and one block line and one alert follow. Only the operator's `darius key unblock`, made after the newest budget block and the newest budget change, lets runs go on over the budget. Raising or lowering the budget never counts as an unblock.
- **Spend limit.** Every key run gets a spend limit through `--max-budget-usd`: the `max_usd` of its profile, else 5 USD, never more than the budget left in the period. `run.cost` records it as `limit_usd`. A run that hits it fails as `spend-limit`; nothing is blocked. A plan run gets a limit only from `max_usd`.
- **The live check.** `key check` makes one free, read-only request to the provider. It does not follow a redirect, so the key header cannot reach another host.
- **Failure reasons and blocks (closes issue 3).** A run that the harness ends with a login or limit problem now fails with a reason, and the report says what happened and until when: `key-rejected` (the key is checked once, live, then blocked), `no-credit` (the key is blocked), `plan-limit` (the plan login of this machine is blocked until the reset time the harness names, else 60 minutes), `rate-limit` (nothing is blocked) and `spend-limit` (the run hit its spend limit; nothing is blocked). darius classifies a run only from the structured fields of the harness result, never from the agent's text. A no-credit block lasts 24 hours, and then darius tries the key again; a check with credit unknown does not end it. A plan limit block lasts at most 8 days. Each block is one ledger line and one alert. While the plan is blocked, plan rituals skip as `plan-limit`. `darius key unblock plan` ends that block.
- **Five skip reasons:** `no-key`, `key-blocked`, `key-unreadable`, `budget-used-up` and `plan-limit`. All five fail the batch, and `darius run now --dry-run` names them. The skip comes before the harness starts, so it costs nothing.
- **The Keys page and the setup step.** Settings, Keys (`/settings/keys`) shows each key by state, provider, use, label, fingerprint, last check and spend, with Check now, Set budget, Unblock and Remove, a form to add or replace a key, a Needs attention list and the keys other machines report. A key that blocks runs is also an entry of Needs you and of the machine page. `darius setup` ends with a Key step that asks for an Anthropic key at a terminal; Enter skips it.
- **`GET /api/keys.json`.** One read address for the state of the keys: the model of the Keys page (`keys`, `needs`, `otherMachines`) with no key, no ciphertext and no path. It has the access rule of a page. The run gate denies it. `docs/keys.md`, "The web API", lists it with the five write addresses.
- **`darius doctor` has a Keys section.** It lists each key with its state and spend against its budget, and warns when rituals run unattended with no key, and while the plan login is blocked.
- **`darius unlink [--project <name>] [--json]`.** The reverse of `darius link`: it removes the entry from `links.toml` and appends a `project.unlinked` ledger line for this machine. This machine then treats the workspace as a mirrored copy: no checkout, no import path, no store dir, and its work skips as `no-workdir` with a sentence that says it was unlinked. `darius link` inside a checkout brings it back. It refuses (exit 1, one sentence) when a run of the workspace is open or held on this machine, and when the workspace is not linked here.

### Changed

- **A machine reads the newest link line of each machine.** The placement of a workspace, `ritualHost` and the "linked elsewhere" check take the newest of `project.linked` or `project.unlinked` per machine. An unlinked machine shows as a copy in the web app and is never named as the place a ritual runs. `darius link` records a new `project.linked` line after an unlink, also for the same path.
- **The web app words the new reasons.** The five skip reasons and the five failure reasons have plain sentences with what to do ("No key is set for this workspace. Set one in Settings, Keys."). A failed run page shows its reason. The spend limit sentence says the default is 5 USD for one run. The skip reasons count as failing words in the health rules and the run colours.
- **A harness gate check logs in the way the ritual does.** `darius harness check` gets the login of the ritual that asked for it.

### Fixed

- **Issue 3: the plan's usage limit stopped every unattended run without a trace.** The limit now fails the run with `plan-limit`, blocks the plan login until its reset and skips the rituals that use it, with one alert instead of one per ritual.
- **A native verb's output above 64 KB was cut under Bun 1.3.** `darius ritual show --json` gave a slow reader 65536 bytes, because Bun 1.3 writes `console.log` past the stream write that finishes before exit. Under Bun, `console.log` and `console.info` now go through it. Bun 1.4 and Node were not affected.
- **After a hand edit of `links.toml`, `projectWorkdir` could still fall back to the path of an old import.** `darius unlink` closes that gap: an unlinked machine never falls back to the import path or the store.

### Tests

- The Nix test derivation now holds `docs/glossary.md`, which `test/web-look.test.ts` reads. It failed in the sandbox before.
- New: `test/keys.test.ts`, `test/key-cli.test.ts`, `test/key-api.test.ts`, `test/run-keys.test.ts`, `test/web-keys.test.ts` (with the check that `/api/keys.json` holds no key material), `test/web-keys-json.test.ts` (its access rule over a real listen), `test/web-cost.test.ts` (cost on run rows, the cost words, the 30-day sum, the reason words and tones) and `test/unlink.test.ts` (unlink and link, the import path, a second machine's placement, the refusals, `--json`).

## [0.145.0] - 2026-11-28

### Added

- **Six more atoms** in `web/app/components/atoms`: `PageHead`, `Headline`, `MoreLink`, `StateChip`, `EmptyState` and `FactsTable`, and `LinkedHeadline` for the detail pages. `Attention` takes a node as its action and a folded form as its foot. `StateMark` gets a `badge` size (it replaced `TabBadge`) and the states that pages drew by hand: due today, next due, stale, reopened, reported again, checks open and done, results, candles, milestones, backups, off, and `flagged` (a diamond, apart from `failed`). The kit at `/kit` and `docs/ui-atoms.md` list all of them.
- Terms for question, spec, profile, harness and follow-up, with one-line definitions and icons. `docs/glossary.md` gains "Your answer", "Runs to answer", "Open findings" and "Open" (a vigil).

### Changed

One head, one sentence, one empty state, one mark for a state on every page:

- **All workspaces and a workspace:** a headline counts what needs you, problems first, each count a link to its block; a muted line counts what goes on; the Needs you cards are `Attention` cards with the answer or the acknowledge form folded under the row. A workspace page shows its own icon before the title and its health mark after it; a card on it leaves out its own workspace.
- **Workspaces, Machines:** the same head, counts, marks and empty states as Overview.
- **Vigils, Rituals:** a "Needs a look" block of cards (flagged, late, failed, waits) before the calm agenda. A vigil that waits is "open" (it was "armed").
- **Findings, Candles, Runs:** a head with a headline, state chips with a state mark, lists capped at 50 with "and n more", one empty state. The Runs filter "Questions" is "Your answer".
- **Run, Ritual, Vigil, Candle:** one headline under the title; the phrase that names a block of the page links to it. Facts are a table of names and times; ids are folded under "Ids".
- **Milestones, Activity, Profiles, Settings:** the same head, marks and definition lines; Backups and Notifications show states as state marks.
- **The error page** is an empty state with a button back to the last scope.
- Gold is only for the title, the name of an entity and the action buttons. A link in a sentence is body text with an underline. A left accent border has square corners only.
- **One number for open findings.** The Findings badge of Places now counts the same open findings as the calm line of an Overview (needs-you plus open); it counted only the needs-you ones.
- A flagged vigil has its own mark (a diamond), not the triangle of a failure.
- **The Why of a workspace says "2 findings need you"** where it counts the needs-you findings only; "open findings" is the number of the badge. The Overview rail says "Timer: 1 ritual not started", not djinn.
- **The button of an Attention row is at the right end on a wide screen on every page**, also where the next step is a form ("Decide", "Answer"); the form opens under the row. A phone puts it under the sentence.

### Removed

- The old `verdict`, `pulse-line`, `ov-line`, `nextup`, `bk-mark` and finding-count styles, `Pill`, `StateWord`, `Status`, the `badge` prop of `Row`, `TabBadge` and `section.tsx`.

### Tests

- New: the open findings are one number (`test/web-home.test.ts`); the detail headlines link a phrase to a block and the hash option of a detail target (`test/web-detail-marks.test.ts`). Updated to the new markup: the question card of a run, the Findings badge, the error page button, the workspace page head and facts.

## [0.144.0] - 2026-11-27

### Added

- **One icon system.** `web/app/lib/glyphs.ts` is the one table of strokes, and `Icon` draws it. `KindIcon` and `NavIcon` are thin wrappers over it. Each noun in `terms.ts` names its icon, and each state in `state-marks.ts` names its icon, tone and word. New glyphs: waits, late, failed, ok, schedule, stuck, unreadable, online, offline, quiet and checking.
- **Nine atoms** in `web/app/components/atoms`: `Term`, `StateMark`, `ActionButton`, `Attention`, `EntityLink`, `CountStrip`, `DefLine`, `BlockHead` and `RelTime`. The Machines pages are built from them, and they show up in the Workspaces table, the Places dots, the Needs you cards of the Overview and the state column of the run lists. `docs/ui-atoms.md` lists each atom and where it is used.
- **The UI kit at `/kit`.** Every atom in every state, in the theme of the app. It is not in the navigation; Settings, About links to it.

### Changed

- **The Why of a workspace is a strip of counts** with icons: "2 runs to answer, 2 flagged vigils, 1 lit candle". The parts still sum to the badge in Places.
- **A state is a shape and a colour.** A health word, a machine state and a run state show their icon beside the word, so no two states differ by colour alone. The health dots in Places carry the small state icon.
- **Running prose has no icons.** The headline, the machine sentence and the defined words keep words only; icons stay in lists, tables, headings and the count strip. A definition line starts with the icon of its noun, one definition per line.
- **Needs a look groups items of one state.** Rituals of the same state on a machine share one card: the state is said once and each ritual is a row with its own button. One item stays a card of one.

### Tests

- New `test/web-atoms.test.ts`: the glyph table has no duplicate names or shapes, every noun and state has an icon, the state icons are distinct, a term follows its count, the parts of a count strip sum to the badge, and the kit page shows every atom. The look, hosts and app tests follow the new markup.

## [0.143.0] - 2026-11-26

### Added

- **Machines says what needs you first.** The headline names the machines, each machine problem in a short sentence, then the rituals that need a look by machine, each part a link to its item or its block: "Both machines are online. host-b runs another darius version. 6 rituals need a look: 2 on host-a, 4 on host-b." More than two machine problems name the machines: "3 machine problems need a look: host-a, host-b." With nothing wrong: "Both machines are online. All 19 rituals are on schedule." It counts no workspaces and no rival total: the workspace counts are the badges in Places.
- **Needs a look.** Each machine block and each machine page starts with "Rituals that need a look (n)" and, when there is any, "The machine itself (n)": one sentence per problem with its cause, and one small button at the right end ("Answer", "Open run", "Open ritual", "Open machine"). A ritual that waits for your answer, one whose last run failed, one that is late; a ritual that failed and is late says both: "Its last run failed 18 h ago, and it has been late for 23 d." The machine itself: did not answer, another darius version, a failed sandbox check, a stale backup. Each kind has its own icon shape, so "late" and "waits for your answer" differ by more than colour. With nothing to do it is one muted line.
- **Words are defined where they are used.** `web/app/lib/terms.ts` holds every word of the machine pages with a one-line plain definition; headings and column names take their words from it. A line under the headline defines ritual and workspace, in body text with the defined word in semibold; a line under the workspace table heading defines vigil and candle when a row uses them; a closed "What do these words mean?" list at the foot of Machines and of a machine page lists them all. New term: finding.
- **Times have an anchor.** A muted line at the foot of the machine pages names the zone of the machine that serves the page and the time now.
- The demo has a fourth machine with nothing to look at, and its ritual titles no longer say "(djinn)".

### Changed

- **The row is a ritual, everywhere; the machine pages do not say djinn.** A machine says what it runs in short sentences: "host-a runs 2 workspaces and starts 11 rituals for them. Nothing is running now; the last run started 8 h ago." The copies are in the line under the workspace table: "Also keeps a copy of 12 workspaces that run on other machines". The workspace header and the Workspaces page say "Rituals darius starts", "runs here", "runs on host-b" or "only on host-b" instead of "Djinns", "lives here" and "(pinned)", and the pinned mark is gone from the machine lists.
- **A held run and an open question read "waits for your answer"** in the machine lists, the recent runs of a machine page, its running runs and the workspace header, instead of "held" and "asks you".
- **The workspaces a machine runs** are a table of Health, Workspace, Why, Rituals (a number, or "none") and Last run (muted). When something there needs you, Why gives the count of its badge in Places and exactly what it is made of, from the same source, each part a link that sums to the count: "5 items need you: 2 runs to answer, 2 flagged vigils, 1 lit candle". Otherwise it gives the three worst health reasons, then "and n more" as a link with every reason in its title. The health word is the only colour in a row.
- **Rituals on schedule.** The rituals in Needs a look are not listed again. The others are one table, "On schedule (9 of 11)", of Ritual, Workspace, Last run and Next, next due first, with titles that wrap instead of being cut; no State column and no "ok"; "complete" is muted. Machines shows at most 5 per machine, then "and n more" as a link; a machine page shows all.
- **Next is a day and a time:** "today 14:00", "tomorrow 06:00", "Tue 00:00", "Mon 7 Dec 07:00", with the full local date and time in the title.
- **One visual priority.** Gold is for the page title, the machine name and the action buttons. A link in a sentence or a table cell is body text with an underline; a heading inside a block is muted.
- **Plainer facts.** "Box check" becomes "Sandbox check", "Last ledger line" and "Last seen" become "Last activity", and "Load" becomes "Load (1, 5, 15 min)" with its meaning in the title. The foot line of a block is at least 13 px.

### Fixed

- **A held run no longer reads "running" in the Workspaces table.** The fleet view keeps the phase of an open last run (`FleetLast.phase`), and the table takes its word from the same source as the ritual lists.

### Tests

- Unit tests for the Needs a look builder (each kind, the order, the wording, the buttons, failed and late), the headline (machines first, nothing wrong, singular and plural, a machine that did not answer), the reasons of a workspace (the three worst, and n more), the parts of a need-you count (they sum to it for every demo workspace), the On schedule heading, the Next text, the word of a last run and the held fix, the need-you count of a row, the machine sentence, and the terms (the headings use them; the glossary names each).
- The machine page tests read the new structure: the headline and its anchors, the definition lines, the order inside a block, the new columns, the Why cell and the badge in Places showing one number, no djinn outside the words list, the time note and the words list.

## [0.142.0] - 2026-11-26

### Added

- **Lists are aligned columns.** The lists of the machine pages, the Runs page and the "Recent runs" lists share one row grammar: a table with header cells whose columns line up down the whole list, in the order State, Name, Where, When, then extras. The state is a dot and one word in a fixed-width column. The name is the row's link, one line, with an ellipsis and the full title on hover, and at most one muted phrase. Times are relative, with the local time on hover. A zero or an empty cell is a muted dash. Every list says its order in its heading. The tables of the machine pages size to their content, at most 64rem wide, with a name column of 18 to 34rem, so the values sit near their name. A name cell clips: its title is cut first, a short mark stays beside it, and a long mark (a follow-up with its parent) goes on a muted line under it. On a phone a row is two lines: the state and the name, then the other cells as small labelled values.
- **A machine page lists its recent runs.** "Recent runs here" shows the last 15 runs that ran on the machine, newest first, between "Running now" and the djinns. The fleet view keeps the newest 15 runs of each machine (`recentRuns`), from the same scan of each ledger that the status read makes.
- **A run row names its machine.** `RunRow` has a new field `host`: the machine of its newest start or resume.

### Changed

- **Machines: one block per machine uses the full width.** "Runs" becomes "Workspaces it runs", a table of State, Workspace (with its first reason, such as "2 vigils flagged"), Djinns here and Last run here, worst health first, at most 6, then "and n more". The copies are one muted line under it: "Also shows a copy of 12: a, b, c, d and 8 more". "Djinns that live here" is a table of State, Djinn (with its workspace), Last run and Next, at most 8. The two lists sit one under the other.
- **The djinns of a machine are sorted by what needs a look.** First the ones that run, wait, are late, ask you, failed their last run or are due today, the oldest due first; then the others by their last run, newest first; never by title. The State cell says only the djinn's own state: running, held, late, asks you, failed (its last run failed) or due today; any other djinn is a muted "ok", and the outcome of its last run stays in the Last run cell. "Next" says "in 3 h", "tomorrow 07:00", "Mon 07:00" or "late by 2 d".
- **One machine.** The sentence under the title reads up to about 100 characters wide. "Workspaces on this machine" is split: a table "Runs here" with Open runs, and one wrapping line "Copies": the dot, the name as the link, and the health word only when it is not OK. "Djinns that live here" is one list of every djinn of the machine, one line each, with the workspace and a small "pinned" mark beside the title; the grouping by workspace and the limit of five are gone. "Projects and syncs" is one table of Workspace, Size, Rituals, Vigils, Runs and Synced, the largest first.
- **Runs: one line per run, grouped by day.** The Runs page groups runs under "Today", "Yesterday" and "Mon 23 Nov" with the run count of each day, newest first. A row is Time (HH:MM), State, Run, Workspace (on lists over several workspaces), Machine (when more than one machine has runs in the list), Took, then the result chips. The Run column takes the free space; below 1800 px the filter sits above the list. "ritual" and "by timer" are gone from every row: only a run that did not start the default way has a small mark, such as "manual", "follow-up of", "from the web" or "by <name>". A held run says "Held". The "Recent runs" lists of the Rituals page and a workspace use the same row, with the weekday in the Time cell for a run that is not from today.
- The demo data has a run on another machine, a run started by hand, a follow-up from the web and runs on three days.

### Tests

- Unit tests for the order and the state word of the djinns, the "Next" text, the runs by day, the Time cell, the mark of a run, the run host and the recent runs per machine.
- The machine page tests read the new tables: their header cells, the order of the rows, the copies line, the projects table and that no cell says "none".

## [0.141.4] - 2026-11-26

### Fixed

- **A slow page no longer makes a healthy machine look unreachable.** The probe of the other machines started from a page request, and its 1.5 s timer ran while that same request built the page. A page that took longer than about 1 s held the event loop: the request to the peer was not even sent, and the timer had already run out when the loop was free again. So each machine showed the other as "no answer in 1.5 s", while `/api/host.json` answered in 0.5 s. Now `darius serve` probes on its own timer, at the start and every 20 s, so a page only reads the result. The 1.5 s count only the time the process was free to read an answer: a tick that comes late counts at most 0.25 s. A peer that is truly down still shows as unreachable within about 20 s. The 20 minute rule for the two "unreachable" tones is unchanged.
- **Pages of a big store are fast again.** On a host with 13 projects and about 130,000 ledger lines, a page took 0.8 to 7 s and `/api/host.json` 0.5 s. Each vigil row read the whole ledger again, each ritual did the same twice, and every reader of a page parsed every ledger again. Now the rows read one grouped pass, `darius serve` keeps each parsed ledger until one of its files changes (a new or renamed file, or a longer open file), and a run's details and its candles are kept with the ledger state they came from. A write from the web clears the ledger cache. The same store now answers a page in 0.1 to 0.3 s, about 0.6 s when the 10 s status cache is read again, and `/api/host.json` in 0.07 s. The activity of one day no longer builds entries for older lines.

### Tests

- The probe: a page that holds the event loop for longer than the timeout leaves a healthy peer (its own process) online, and a silent peer still fails. Serve's timer probes with no page.
- The perf test serves a store of 13 projects with 200,000 ledger lines and checks the warm pages and `/api/host.json` against loose bounds, and that a new line shows on the next read.

## [0.141.3] - 2026-11-26

### Fixed

- **`darius update` no longer rolls back on a host that binds the web service to other addresses.** The check after an update asked the web service on 127.0.0.1 only. With `DARIUS_WEB_BIND` in `web.env` set to other addresses, such as a tailnet list without 127.0.0.1, the service never answered there, the check failed and the update rolled back. It now asks an address the service listens on: 127.0.0.1 when the list holds it, else the first loopback address in it, else the first address (IPv6 in brackets). A `web.env` with no bind is unchanged.

## [0.141.2] - 2026-11-26

### Fixed

- **A large first mirror pull no longer times out.** The 30 s request limit also covered the body of a download, so a large object on a slow link failed with a bare "The operation timed out.". Now the 30 s covers only the answer. A body fails only when no byte arrives for 30 s, and a stalled body counts as a network error.
- **A failed pull keeps its progress.** The list of chunks already pulled is saved when a pull fails, a chunk is stored after its blobs, and a blob that got no answer or a stalled body is tried once more. The next run goes on where the last one stopped.
- **A mirror try that gained objects is no error.** `darius sync --all-projects` lists it in the new JSON field `mirrorPartial` (project, error, gained) and prints a "partial copy" line. A try that gained nothing is still a failure: it is marked for 24 h and the run exits 1. The normal loop and run-due leave a partial copy to the mirror loop, and run-due reports it as `syncBefore: "mirror-partial"`.
- **Output above 64 KB is no longer cut.** For verbs that end with `process.exit` (`scan stubs`, `scan artifacts`), a slow reader of the pipe got only the first 64 KB. Every write to a pipe or file now finishes before it returns.
- **The tool check before a run knows `~`.** A `may` rule such as `Bash(~/bin/tool *)` was skipped as `tool-missing`. A tool that is `~` or starts with `~/` is now looked up under the home directory.

### Tests

- Fixed listen ports are replaced by free ports.

## [0.141.1] - 2026-11-25

### Fixed

- **A machine that did not answer is no longer called "offline".** The web app judged a machine by its newest ledger line, and said "offline: it did not answer and does not sync" when that line was older than 20 minutes. That is false for a machine that syncs every 15 minutes but had nothing to push: a sync with nothing to push writes no line. Both states now show "unreachable", in the top bar, Places, the Overview line, the Machines sentence and blocks, and the machine page. The two states keep their tones (amber for a recent line, grey for none).
- **The machine sentence tells what is known.** "host-b did not answer (timeout). Its last ledger line is 3 h old." With no line at all: "It has no ledger line here." It never claims that the machine does or does not sync.
- **Needs attention says what to check.** For a machine that did not answer: "Its darius serve did not answer. Live facts show only while darius serve runs on that machine, and [setup] units must list web there. Run darius setup --systemd."

### Changed

- **A djinn lives on a machine; it does not run there.** The machine sentence says "2 djinns live here; the last one ran 25 min ago.", "1 djinn lives here" or "No djinn lives here." The machine page section is "Djinns that live here". A workspace djinn row says "lives here" or "lives on host-b (pinned)", and an empty list says "No djinn works for this workspace." A workspace still runs on a machine, and a run still runs.
- **Machines shows one block per machine, not a table.** Each block is full width and stacked, the same on a phone. The head line has the state, the name (the link to its page), the "this machine" mark and, when something needs a check, an amber "3 to check" link to Needs attention on the machine page. Then the machine sentence, then two groups side by side from 900 px: "Runs" (each workspace as a link, with its health dot and word, then "+2 copies") and "Djinns that live here" (each as a link to its ritual with its state: running, held, late, due today or its last outcome; at most 8, then "and 3 more"). A muted row ends the block: darius (amber with "differs"), up, load, box check and the age of the last ledger line. A value the machine did not give is a muted dash.
- **The top bar lights a chip only for the machine page that is open.** On `/machines/host-b` the host-b chip has a gold edge and `aria-current="page"`. On every other page no chip is lit. This machine keeps a small muted "this" mark and no selected look.
- **A chip shows a mark when there is something to check.** A small amber "!" after the name (title and screen reader text "something to check"), never a number. The bar reads only the probe data: a machine that did not answer, another darius version, a failed box check from live facts. It does not read the ledgers, so a count could disagree with Machines and the machine page, which also count a stale or failed backup, the retired mark and a box check from the ledgers. Those two keep the full "n to check".

## [0.141.0] - 2026-11-25

### Added

- **The Overview says how the workspaces and the machines are.** Under the date of `/all` one line reads "10 workspaces: 2 OK, 3 need you, 2 failing, 1 unreadable, 2 quiet". Each count links to the Workspaces page filtered to that health. Next to it "3 machines: 2 online, 1 unreachable" links to Machines.
- **A machine page says what the machine does.** `/machines/<name>` starts with the trail "Machines / name", the name with its state word and a "this machine" mark, and one sentence built from the facts: "host-b is online. It runs 2 workspaces (infra-notes, archive-2025) and shows a copy of 1. No run is open now. 2 djinns run here; the last one ran 25 min ago." The names are links; after four names it says "and n more". A machine that did not answer says why and when its ledgers were last seen.
- **Needs attention on a machine page.** A short list shows only when something needs it: the darius version differs from this machine (with `darius update --hosts`), the box check failed, the backup is stale or failed, the serve did not answer, or the machine is retired.
- **Workspaces on this machine.** A table on each machine page: workspace, role ("runs here" or "copy"), health, djinns here (late in amber), open runs and the last run here. The workspaces it runs come first, then its copies. A row links to the workspace. One line of facts sits above it: darius, up, load, box check, last seen and last backup.
- **Pure functions with tests** for the lit row and the open branch of Places, the machine sentence, what needs attention, the workspace status sentence, the page labels and the old addresses.

### Changed

- **One navigation tree.** Places has three rows at the top, always in this order: Overview, Machines, Workspaces. Exactly one row is lit and one branch is open: the one the page is in. On Machines, Workspaces, Profiles and Settings no workspace is open. The Overview row shows what needs you, the Machines row the count and the worst state ("3, 1 unreachable"), the Workspaces row the count.
- **A workspace is one line in Places.** It shows a health dot, its icon, its name and what needs you when above zero. The dot uses the same health as the Workspaces table, from one computation, and says the word in its title and to a screen reader. Unreadable keeps its word. The list is sorted like the table: worst health first, then the name. The "all clear" line is gone.
- **Profiles and Settings sit in a foot** that stays at the bottom of the sidebar with the host line. The tree scrolls between the head and the foot.
- **Fleet is now Workspaces, at `/workspaces`.** The column "Where" is "Runs on": the machines that run the workspace in bold, then "+2 copies" in muted text with the names in its title, or "no machine". A zero in a number column is muted. A legend sentence explains "runs" and "copy". "Not mirrored here" reads "Not copied to this machine yet". The headline counts machines, not hosts.
- **Machines is a table, at `/machines`.** One row per machine, a card on a phone, the whole row a link: state, name with the "this machine" mark, the workspaces it runs and "+n copies", running now, djinns, darius, up, box check and last seen. A value a machine did not give is a muted dash with the title "did not answer". A sentence on top says "3 machines: 2 online, 1 unreachable" and how many runs are open.
- **The Status page is part of the page of this machine.** Its strip, machine facts, disk bars, projects list and backups line are under "Store and disks", only on the page of the machine that serves the app.
- **A workspace page says its name.** The Overview of a workspace starts with the trail "Workspaces / name", then the name as the title with its health word, then a status sentence: "Failing: 2 high candles lit, 2 vigils flagged. Runs on demo. Copies on host-b and host-c." A copy here adds "This machine shows a copy, synced 6 min ago." The four count links and the djinns follow. "One thing needs you." is now the heading "Needs you, 1"; the big line stays only on `/all`.
- **Every page in a workspace starts its trail with "Workspaces".** The section lists (Vigils, Rituals, Findings, Candles, Milestones, Runs, Activity) have a trail too; for all workspaces it starts with "Overview".
- **The machine bar is labelled.** The bar at the top of each page starts with "Machines" (a phone hides the word and keeps it for a screen reader, so the chips get the room). The chip of this machine carries a small "this" mark, and a chip says "3 running" (the number alone on a phone).
- **Plain words.** The web app says "machine" for a host, "runs here" or "runs on X" for a checkout, and "copy" for a copy. A djinn row shows "pinned" only when the djinn is pinned to a machine. The API keeps its field names and values.
- **The demo agrees with itself.** Its store facts and backups name the same machine and version as its machines, and each machine holds the workspaces the demo places on it.
- **Old addresses redirect with 301.** `/fleet` and `/topology` go to `/workspaces` (the query stays), `/hosts` to `/machines`, `/hosts/<name>` to `/machines/<name>`, and `/status` to the page of this machine. The loading text follows the new names ("Opening Workspaces…", "Opening machine host-b…").

### Removed

- **The placement matrix.** Each machine page has the table of its workspaces instead.
- **The machine cards** of 0.140.0 and the Hosts list of the Status page. Machines and the machine pages show the same facts.

## [0.140.0] - 2026-11-25

### Added

- **Fleet: `/fleet`.** One sentence says how many workspaces there are on how many hosts and how healthy they are ("8 workspaces on 3 hosts: 2 OK, 3 need you, 2 failing"). Each count is a link that filters the table. Quiet workspaces are counted apart. The table has one row per workspace, worst first: health word and dot, name, at most two reasons then "+n", the hosts that hold it (checkout or copy), djinns (late in amber), vigils (flagged in red), candles lit and last activity. The whole row links to the workspace. On a phone each row is a card. Places has a Fleet group with Fleet and Machines.
- **A health word per workspace.** Unreadable, Failing (a high or critical candle, a flagged vigil, or a ritual whose last two runs failed), Needs you (one failed run, a held run, a candle below high, a finding that needs a decision (the reason reads "n open findings"), a ritual late, a vigil due, a copy not synced in 45 min, a tree conflict, a box broken here or a checkout behind with `[run] behind = "refuse"`), Quiet (no line in 14 days, not counting version, alert and sync lines, and nothing active) or OK. The reasons are short counted phrases.
- **Placement at `/fleet#placement`.** A small matrix: workspaces down, hosts across, each cell "checkout", "copy" or empty, with the count of rituals pinned to that host ("copy · 1 pinned", on one line). The host columns share the width evenly, at least 120 px each. It lists the bucket projects the mirror could not pull here.
- **A workspace header on the workspace Overview.** It shows the health and its reasons, the hosts the workspace lives on, the age of the copy when this host holds only a copy, one row of four compact count links (Rituals with its djinns on a second line, Vigils, Candles, Findings) with their alarm words, and the djinns: state, where each runs and why (pinned or checkout), and the last result. At most three djinns, then "Show all".
- **The mirror: `[sync] mirror = true`.** With it, `darius sync --all-projects` lists the bucket's project prefixes once and runs a normal full sync for each project this host lacks, except the names in `mirror_exclude` (default `demo`, `darius-proof`, `darius-selftest`, `box`, `_global`). A mirrored project gets one `project.mirrored` line and never runs work on this host until `darius link` names a checkout here: it never resolves to its store dir or an import path, so run-due and the vigil sweep skip it as `no-workdir`. A prefix that fails is recorded in `mirror-failures.json` in the state dir and skipped for 24 h. `--json` adds `mirrored` and `mirrorFailed`. Off by default.
- **The loading text.** After 300 ms of a navigation, the text next to the busy gem (in the top bar on a phone) or at the right of the host bar (on a desktop, before "versions differ") names the page it opens: "Opening Fleet…", "Opening vigil odds-empty-record…". It is a polite live region. With reduced motion the gem stays still and the text stays.

### Changed

- **The sticky frame.** The Places head (gem, name, host) stays at the top of the scrolling sidebar. The host strip is a sticky one-line bar at the top of the page column, under the top bar on a phone. A chip shows the state dot, the name and the open runs when above 0; the version moved to Machines, and the strip keeps only the "versions differ" mark. A chip name is cut at about 10 characters. Below 480 px with more than 3 hosts the chips are dots with the name in their accessible label, so the bar never scrolls sideways. The Why column of the Fleet table wraps to two lines.
- **No page waits for a down host.** The frame takes the host states from the probe's cache at once. A stale cache starts a new probe in the background; a cold one starts the first probe and the other hosts say "checking" until the next page.
- **Machines: equal cards.** `/hosts` shows one card per host: state, name, this host, darius version (amber when it differs from this host's), uptime, load, box check, last seen, running now, checkouts here and pinned djinns. `/hosts/<host>` shows the card, then Running now, Djinns that run here and Workspaces. Every list is grouped by workspace and shows at most five rows per group, then "Show all". Live facts, ledger facts, versions and the backup are in a closed Details block.
- **`/topology` redirects to `/fleet#placement`.**

## [0.139.0] - 2026-11-25

### Added

- **A host strip on every page.** It shows one chip per host of the synced store: a square in the state colour, the state in words, the host name, its darius version and its open runs. This host is marked. A chip links to the machine page. When the hosts run different darius versions, the strip says "versions differ".
- **`GET /api/host.json` on every `darius serve`.** It gives this host's live facts: host id, darius version, runtime, when serve started, uptime, load, open runs, the newest box check and the rituals pinned to it. It holds no path, no environment and no secret, and it passes the same access check as every page.
- **The probe of the other hosts.** `darius serve` asks each host the store knows at `http://<host id>:<its port>/api/host.json`, all at once, for at most 1.5 s each, and keeps the answer for 30 s. A host that does not answer is `unreachable` when its ledger lines are at most 20 minutes old, else `offline`. The reason is a few words, with no URL or address. Hosts silent for 30 days are left out.
- **`[web.peers]` in config.toml.** It maps a host id to the base URL of its serve, for a host whose id is not its tailnet name. It is read per host, never from the repo. A host id with a dot is probed only through such an entry, because the ids come from the synced ledgers and a dotted name could point outside the tailnet.
- **Machines: `/hosts` and `/hosts/<host>`.** The list shows each host with its live facts and its ledger facts: last seen, chunks, projects, backup and box check. A machine page adds its open runs, the rituals pinned to it, the rituals that last ran there, the vigils last swept there, its projects and its darius versions. The Hosts list on `/status` links to them.
- **Topology: `/topology`.** A matrix with one column per host: which host holds a checkout or writes chunks of each project, the pin of each ritual and djinn ("any" when it has none) and the host of its last run, the host of each vigil's last sweep, and each host's state, darius version and box check. It scrolls sideways on a phone, and its first column stays.

## [0.138.2] - 2026-11-25

### Fixed

- **A check no longer sees what the login shell prints before its Command.** A check runs in `bash -lc`, and the rc files of a host can print, for example nvm's "Now using node ..." from a `cd` hook. That line came first in the output, so every `stdout matches /^.../` check failed on that host although the Command printed the right value. The check now prints a start mark on stdout and stderr, and darius drops everything before it. When the shell dies in its rc files, no mark is printed and the whole output stays.
- **A test no longer fails by chance on its temp path.** The `noTreeReason` test checked the whole message for `a6`, and a random temp folder name can hold it.

## [0.138.1] - 2026-11-25

### Fixed

- **`darius vigil show` lists results only for the checks of the current body.** After `vigil set-body` removed a check, `show` still printed that check's last result from an older sweep, for example an old `fail` next to a vigil whose current checks all pass. `--json` drops those lines from `evidence` too. The ledger keeps them.

## [0.138.0] - 2026-11-24

### Added

- **`darius doctor` warns about a stale link.** It warns when the link of this project on this host is a symlink, or has another real path than the one recorded, or when the checkout you run it in has another real path than the link. The line says: run `darius link --force` in the real checkout path.
- **`darius doctor --json` has a `darius` field.** It holds `channels`, `box`, `hosts`, `checkout`, `notes` and `treeConflicts`, each a list of lines. No existing field changed.
- **`mark --skipped` takes `--evidence "<why>"`.** The reason goes into `.verification-log.jsonl` as a line with outcome `skipped`. No reader counts that line as a pass.
- **The "no tracker here" message names a project below.** When a direct child folder (at most five, no dot folders, no `node_modules`) holds a `.darius.toml`, the message says so and gives the `cd` command.

### Changed

- **`darius link --force` that moves the link deletes `behind.json`** of the project, so no record of the old path stays. The same path keeps it.
- **`mark --skipped --override` says what to run:** a skip takes `--evidence "<why it is skipped>"` alone, with that command as the next step.
- **`mark --evidence` is refused for `--in-progress`, `--blocked` and `--pending` only.** The refusal now reads "only applies to --verified or --skipped".

### Fixed

- **`doctor --json` no longer breaks its JSON.** The tree conflicts were written as text on stdout, and the other parts went to stderr. The parts are now in the `darius` field. When the legacy output is not JSON, it passes through unchanged and the old stderr lines stay. The exit code is the legacy one, also when the legacy doctor ends the process itself.
- **`doctor --json` is complete for a slow reader.** A report over 64 KB was cut at 65536 bytes when the reader was slow, because the process ended before the pipe was empty. The report is now written in full first.
- **A closed reader no longer prints a stack trace.** `darius list milestones --json | head -1` ends quietly, with the exit code set so far (0 when none is), under Bun and Node. Only a broken pipe on stdout is handled; other errors stay loud.

## [0.137.0] - 2026-11-22

### Added

- **A candle shows what the run said about it.** A candle that a run lit now carries the `detail` and the `decision` of the item of the newest run report. `darius candle show` prints both, and `--json` adds them to `candle`. No existing field changed. It works for candles lit before this release, because candles are read from the result blobs.
- **A candle item has a `decision` block.** `what` (what happened, with the sample and the count), `impact`, `done` (what the system already did), `options` (1 to 4, each with `choice` and `effect`) and `recommend`. Each is one line, and a longer text is refused, not cut. `run complete` refuses a `needs-decision` candle item without it, and says what to add. The run prompt describes the fields. A result stored before this release is still read without it.
- **A vigil's candle has a body.** It says which check failed (step, text, Command, Expected, result, kind), the last 20 lines of its output with obvious secrets masked, and the vigil's own "## If a check fails" section. `vigil add --candle` and `vigil set --candle` refuse a vigil with no such section. A vigil that already has a candle is not refused when it is swept.
- **`darius candle accept <key> --vigil-verdict held|failed`.** A candle of a vigil can close the vigil as held, when the check was wrong. The default stays failed. The web action API takes `vigilVerdict` in the accept body.
- **`darius vigil close <slug> --amend --verdict held|failed --reason TEXT`** corrects the verdict of a closed vigil. It writes a new `vigil.closed` line with `amends`, and the newest close wins. The old line stays. Older hosts read the newest close as well.

### Changed

- **The candle page leads with the decision.** What happened, Impact, What the system did and Options come first, then the buttons. A candle with no decision shows its detail and body, and says what is missing and which run adds it.
- **"Answer" is "Reply and close".** Under the buttons, one line each says what the button does. A candle of a vigil also has "Close as held". The warning about the vigil is now part of the Accept risk line.
- **A close of a closed vigil names `--amend`** in its refusal.
- **The reply form says "Send and close" and "Close and start follow-up".** The receipt says "Reply saved. The candle is closed."

### Fixed

- **A stored result keeps its items when its `decision` breaks a rule.** A darius before 0.137.0 stored any decision it got. When 0.137.0 reads such a result, it drops the bad decision and keeps the rest, so the run's candles and findings stay. `run complete` still refuses a bad decision.

## [0.136.3] - 2026-11-20

### Fixed

- **The box no longer masks a socket it already hides.** The socket scan skips sockets under `/run`, `/tmp` and the other roots the box replaces with an empty tmpfs. It compared the path as the kernel lists it, and NixOS lists the name cache as `/var/run/nscd/socket`, where `/var/run` links to `/run`. So the box bound `/dev/null` over a socket it did not show, which left an empty `/run/nscd` folder in the box. The scan now checks the real path too. Nothing leaked: the socket was never reachable in the box.
- The real-bwrap test expects the NixOS links the box binds into `/run` on purpose (`current-system`, `wrappers`, `opengl-driver`, `booted-system`) when the host has them. It failed on NixOS before.

## [0.136.2] - 2026-11-20

### Fixed

- **A `run complete` heredoc with lines after its delimiter gets a reason the run can act on.** A run's model pasted a code fence and tool-call markup after the closing `FINDINGS` line. The gate denied it, as it must: the shell runs those lines. But the reason said to quote the delimiter, which the line already did, so the run held with a question instead of trying again. Now the reason says the heredoc ends at the `FINDINGS` line and N more lines follow it, and asks for the command to end at that line. A heredoc with no closing line says so. A worse problem in those lines (a candle, a follow-up, a secret path) keeps its own reason.

## [0.136.1] - 2026-11-20

### Fixed

- **A POST through a proxy no longer fails as a 502.** darius serve closed an idle connection after 5 s, the Node and Bun default. A reverse proxy keeps idle upstream connections for up to 90 s (Traefik's default) and reused one that darius had just closed. A proxy retries a GET on its own but not a POST, so the phone's push subscribe got a 502 that never reached darius and left no line in its journal. darius now keeps idle connections for 120 s.

## [0.136.0] - 2026-11-19

### Added

- **A stop hook nudges a session that forgot to hand in.** The run's `settings.json` now wires Claude Code's `Stop` hook to `darius policy-check --stop`. While the run is still running, the hook blocks the first stop and tells the session to run `darius run complete` (or `--outcome failed`, or `darius run hold`). A second stop is let through, so it never loops. A held or closed run stops freely, and an error in the hook lets the session stop. Each block is a line in `<run>/gate.jsonl` with tool `Stop`. Seen on a real ritual: 3 of 7 mornings, the session wrote its findings and a valid result block as a chat message and ended, and darius closed the run as failed and lost the findings.

### Fixed

- **The run prompt asks for the command, not a chat reply.** Step 3 said "finish with your findings in plain markdown ... This is your last action", which a model could read as "write the findings in the chat". It now says: hand in your findings by running this command with the Bash tool, and do not write them as a chat message.
- **A run that fails on the harness login has its own reason.** A run whose harness got an HTTP 401 or 403 (Claude Code's `api_error_status`, or its "Failed to authenticate" text when the run ended on an error) closes failed with the reason `auth-failed: claude could not log in, so the ritual did not run. Log in to claude on this host, then start it with darius run now.`, followed by the harness's words. Before, it read "claude exited without completing or holding the run", as if the ritual were at fault.

## [0.135.0] - 2026-11-11

### Fixed

- **A host no longer retires a ritual that another host adopted from an uncommitted marker.** The incident, twice: host-a had an uncommitted `.darius.toml` that added a ritual, and its run-due pass adopted it and recorded its HEAD, commit X. host-b at X with a clean marker found the record at its own HEAD, so the 0.129.0 guard let it reconcile ("same commit"), and it retired the ritual as `left .darius.toml at X`. A retired slug cannot come back. The guard compares commits only, and a dirty marker was mirrored with the commit it was not in.
- Now reconcile mirrors only a marker that is the same as at HEAD. In a git work tree, a modified, staged or untracked `.darius.toml` is held: no adopt, no update, no retire, no `ritual.defined` line. The store keeps the definitions it has. This holds for run-due, its dry run and `darius ritual reconcile`. Outside git, or when git fails, nothing changes.
- A held pass says so once: `.darius.toml of <project> at <commit> has uncommitted changes, so it is not reconciled: the store keeps the definitions it has. It would adopt <slug>. Commit or revert the change`. It is in the run-due report (not in the news scope), in the JSON project entry as `markerHeld` (`checkout`, `line`, `adopted`, `updated`, `retired`), in `darius doctor` from `marker-dirty.json` in the project's store dir (local, never synced; a clean reconcile removes it), and `ritual list` and `ritual show` advise a commit instead of a reconcile. Unattended, the rituals skip as `marker-dirty`, as before. A dirty flag alone (a comment line) is listed as no change.
- `darius ritual reconcile` on a dirty marker writes nothing, prints the line and exits 1. `--force` mirrors the dirty marker anyway, as before; the result JSON has `held`.
- A repo ritual whose mirror names the commit this checkout is at is never retired by a marker that does not name it: the same commit with other content means a dirty marker, not a removal. Reconcile lists it as `kept` with a warning, and run-due skips it on this host as `not-in-marker` (quiet). It retires once a newer commit lacks it. This covers mirrors that a darius before 0.135.0, or a `--force`, made from a dirty marker, so it helps while hosts update one by one.
- **An agent that waits on its own background command is no longer held as waiting for a person.** Claude Code reports `done` while a `run_in_background` command runs, and is woken when it ends. The hc and herdr watches held such a run after the grace time (10 min). Now `idle` and `done` count as waiting only when no tool shell of the harness runs under the agent: darius walks `/proc` from the hc terminal's pid, or from the herdr pane's foreground pids (`pane process-info`), and looks for a process whose argv carries `/shell-snapshots/snapshot-`, which Claude Code's Bash tool shells carry and helpers such as MCP servers do not. `blocked` and `error` still count at once. A shell that never ends keeps the run from being held, not open: the run's timeout kills it as before. hc offers no status detail for background work (`wait --children` is about child terminals), so herdr and hc use the same process signal. A host without `/proc` keeps the old rule.

### Changed

- By hand (`run now`) a ritual whose marker is dirty runs the store's definition, from the last committed marker, with the timeout, box keys and profiles of the checkout's file, and the warning says so: `.darius.toml has uncommitted changes, which are not reconciled: this run uses the store's definition, with the timeout, box keys and profiles of this checkout's file`. Before, it reconciled the dirty marker first. `run now` of a slug that only the dirty marker names exits as before (`no ritual '<slug>'`), and now adds that it is only in the uncommitted marker: commit it, or `darius ritual reconcile --force` to adopt it now.

## [0.134.0] - 2026-11-11

### Added

- **Kind marks in the mails.** The project line under the wordmark starts with the mark of what the mail is about: the candle for a candle mail, the two arrows of a ritual for a run report. They are PNGs next to the logo in `assets/email/` (`candle-40.png`, `ritual-40.png`, shown at 20 px), rendered by `web/scripts/mail-logo.ts` and pinned to the release tag like the logo, so they show wherever the logo shows. `alt=""` and a fixed size: with images blocked the line reads as before. `"logo": false` sends neither image. The text part does not change.
- **One set of glyphs.** The candle, vigil, ritual and manual strokes live in `web/app/lib/glyphs.ts`. The app's icons and the mail marks draw from it, so the mail shows the same marks as the app.
- The Candles, Vigils and Rituals pages show their mark before the page title, in the colour of the kind, as the tabs in Places already do.

## [0.133.0] - 2026-11-11

### Added

- **The hc surface.** A profile with `surface = "hc"` (`darius profile add|set --surface hc`, or `surface = "hc"` in a marker profile) runs the harness in a herdr-core terminal, next to the herdr tab. hc runs the argv directly: darius puts the sandbox argv (mask or box) straight in front of the harness argv, with no shell alias, no marker echo and no wait for a shell prompt. The first message is the first argv word, as the hc manual advises. The `herdr` surface does not change.
- darius talks to hc through `hc connect`, one JSON-RPC call per process. The run variables go in the API's `env`, on top of the core's environment, because `hc run` has no env flag and a terminal does not get the caller's environment. None of them is a secret.
- The box fails closed on hc too: hc must show the launch argv as the terminal's program, and bwrap, with the terminal's own pid, as the leader of its foreground group. Otherwise darius kills the terminal and the ritual is skipped as `box-broken`. A boxed terminal gets `TERM=xterm-256color`, because there is no shell to fill in the tab's TERM.
- The watch uses `hc wait`, which comes back early when the agent stops working, and still polls the ledger. The ledger ends the run; an agent idle, done, blocked or in error past the grace time holds the run with a question that names `hc attach <name>`; a terminal that never reported a status and whose gate log never grew counts as waiting too, because Claude Code reports nothing at its folder trust dialog. The timeout kills the terminal. A prompt that did not land is sent again with `hc send --if idle`, at most twice, as on herdr. `DARIUS_HC_POLL_MS`, `DARIUS_HC_WAIT_GRACE_MS`, `DARIUS_HC_CONFIRM_MS` and `DARIUS_HC_IDLE_RESEND_MS` tune it.
- Finished terminals stay for the person and are removed (killed when live, then removed) by the same rule as herdr tabs: a newer run of the ritual, or 48 hours after the run ended. `hc.json` in the run dir records each launch's address. darius removes only a terminal that carries its run's `darius_run` label.
- Where hc is missing or its core does not answer, a run falls back to headless with a `surface-fallback:` warning, as on herdr. A follow-up whose profile says `surface = "hc"` opens an hc terminal and refuses when hc is not available, unless `--headless`. The run page's follow-up card says "hc terminal".
- `DARIUS_HC` names the hc executable (default `hc` on PATH) and `DARIUS_HC_SESSION` an isolated session (passed to hc as `HC_SESSION`). The test suite points `DARIUS_HC` at a missing file.

## [0.132.0] - 2026-11-10

### Changed

- **The box is the default sandbox of unattended runs.** A host with no `[run] sandbox` key in `config.toml`, or with no `config.toml`, now runs every launch in the box: run-due, `run now`, `run resume`, `run follow-up`, the gate check per harness version and the gate preflight. Before, no key meant `off`. The operator decided this after a one-week trial on two hosts with no `box-broken` skip. The explicit values keep their meaning, and which launches a box host boxes did not change.
- Migration: a host without `[run] sandbox` now runs boxed. To keep the old behaviour, set `[run] sandbox = "off"` in `~/.config/darius/config.toml`. Otherwise install bubblewrap, allow unprivileged user namespaces, and run `darius box check`. A boxed run cannot commit (`.git` is read-only), reaches the network only through the proxy, and sees no host sockets; a ritual that cannot live with that opts out with `sandbox = "off"` in the marker.
- Fail closed, as with `sandbox = "box"` before: on a host where bwrap is missing or fails its probe (user namespaces off), or where the box check fails, every boxed run skips as `box-broken` and never starts unboxed. With no passing check for this darius version, kernel and bwrap, the first unattended pass runs `darius box check` itself, as before.
- Each `box-broken` reason from the host's setup (bwrap missing or failing its probe, a failed box check) names both ways out: fix bubblewrap and run `darius box check`, or set `[run] sandbox = "off"`. The mask's fix text did not change.
- `darius doctor` on a host with no key says that the box is on by default, the result of the box gate here and the two ways out, in place of the `[run] sandbox = "box"` line. Its bwrap warning says "no [run] sandbox key, so the box is on by default".
- `darius box status` starts with one line: the box is on by default (with the gate and the ways out), on or off by the key, or chosen by `DARIUS_RUN_SANDBOX`. `--json` adds `sandbox: {mode, box, from}`, where `from` is `default`, `key` or `env`.

### Added

- `darius setup` prints a `sandbox` line on a host with no `[run] sandbox` key: the box is on by default, the gate result and the two ways out. It is a note: setup's exit code does not change, so `darius update` never rolls back over it. A host with the key gets no line.
- `darius update` passes that line on as `· sandbox: ...` after `✓ updated`, and `--json` adds `notes`. The update that brings a host to 0.132.0 runs the older version's update code, which does not print it; `darius doctor` and `darius box status` show it there.
- The home-manager module has `settings.run.sandbox` (`"box"`, `"off"`, `"mask"` or `null`, the default, which writes no key). It writes `config.toml` into the Nix store, so this is the only way to set the key there. The NixOS VM test sets `"off"` for both of its users: it proves the timer units, not the box.

### Fixed

- `nix flake check`: the test suite's Nix source now includes `assets/email`, so the mail logo test finds `gem-96.png`. The installed package still leaves it out, because a mail only names the logo's URL on GitHub.
- `nix flake check`: the fake herdr of `test/herdr-prompt.test.ts` starts with bash by its full path, not `#!/usr/bin/env bash`. The Nix build sandbox has no `/usr/bin/env`, so the fake never started and all six herdr resend tests failed there.

## [0.131.0] - 2026-11-10

### Changed

- Every mail subject starts with `[darius] `: `[darius] <project>, <source>: 12 candles, 3 critical`, `[darius] <project>, <severity>: <title>`, `[darius] <project>, <ritual>: <outcome>`, and the test mails. A retry from a stored line gets the prefix once.
- Candle mails and report mails share one HTML frame in the web app's dark theme: the night page, the surface card, parchment text, gold for the wordmark, headings and links, and the app's severity tones. A header holds the logo, the DARIUS wordmark and the project, over a gold hairline. The footer has an outlined button to the candle list or the run. Square corners, tables, inline styles and an explicit colour on every text, so Gmail and Apple Mail keep the look. The text bodies did not change.
- The report mail's headings, tables, code and links use the theme colours.

### Added

- The darius logo in the HTML mail: the app's emblem as a PNG in `assets/email/`, rendered from `web/public/favicon.svg` by `web/scripts/mail-logo.ts`. The mail loads it from raw.githubusercontent.com, pinned to the release tag, so the bytes of a mail stay the same for one darius version. Opening a mail makes the mail client, or its image proxy, fetch that one PNG from GitHub.
- `"logo": false` in `email.json` sends no image at all: only the text wordmark, and no request when a mail is opened. `email status` says "no logo", and its JSON has `logo`.

## [0.130.0] - 2026-11-10

### Changed

- A candle mail lists every candle of its ledger line, up to 50, then "and N more in darius". It named three before, because email shared the push wording and its cap of three. Push keeps its short text with three candles and a count.
- The candles are grouped by severity, worst first, each group headed with its count, such as `Critical (3)`, and sorted by key inside a group. Each candle is its title, with its target on a second line. A raised candle says "raised".
- The subject says the project, the source and the weight: `[<project>] <ritual>: 12 candles, 3 critical`, or `[<project>] <severity>: <title>` for one candle.
- The mail has a header line `darius, <project>`, a lead line with the count and the project, and a footer that says why the reader gets it and where to turn it off. It prints no address.
- Every line of a candle mail now also loses the email token, the `from` and `to` addresses and the project's resolved recipients, as a report does. It lost only the provider's url before.
- `darius email test` sends a sample candle mail with generic candles in three severities, instead of one line of text. `email status` says "mail as text only" when `html` is false.

### Added

- An HTML body next to the text body of a candle mail, unless `html` is false in `email.json`. It has a link per candle to its candle page and a link to the project's candle list, when `web_url` is set. Inline styles only, a light card at most 640 px wide, the system font, a colour per severity, square corners, and no image, script, web font or remote resource. Every text is escaped.
- Every try of one candle mail sends the same bytes: the mail is built from the ledger line and the settings, and never reads the clock.

## [0.129.1] - 2026-11-10

### Fixed

- A host no longer blocks its own rituals after it moved its own checkout. 0.129.0 judged a checkout stale also against a reconcile record the same host had written, so a rebase, an amend, a branch switch or a checkout of an older commit in a host's own linked checkout skipped all its repo rituals as `checkout-stale` until a person ran `darius ritual reconcile --force`. Now a record this host wrote reconciles as before 0.129.0, for an older, a missing or a diverged commit alike. The result and the run-due report say once: `the checkout of <project> moved off the commit this host last reconciled (<commit>); reconciling from the checkout`. There is no skip, no stale record and no alert. A record from another host is judged as in 0.129.0.

## [0.129.0] - 2026-11-10

### Fixed

- A host with an older checkout no longer retires a ritual that a newer host adopted. The incident: host-a pulled a commit whose marker added a ritual and reconciled, so the store adopted it. Minutes later host-b ran run-due from its checkout at the parent commit. Its reconcile saw a store ritual its marker did not name and retired it, and a retired slug cannot come back. The two hosts also rewrote each other's definitions of the other rituals on every reconcile. The 0.126.0 behind check did not help: it runs after the reconcile, only for a due ritual, and warns by default.
- Now a host reconciles a project's marker only when its checkout is not older than the marker the store was last reconciled from. The record is the newest `ritual.defined` line of the project, from any host, after the sync. When its commit is HEAD or an ancestor of HEAD, the reconcile runs as before. When HEAD is an ancestor of it, the checkout lacks it, or the histories diverged, the reconcile writes nothing: no adopt, no update, no retire. The check uses local git only, so it works offline, and each git call has a 5 s cap.
- When the marker file is the same as the one the record was read from, a checkout on an older commit writes nothing either. Before, a host on another commit with the same marker rewrote `def_commit` of every ritual and added one ledger line per ritual on each reconcile.

### Added

- Each `ritual.defined` line carries `marker_hash`, the sha256 of the marker file, and `forced: true` after `--force`. An older darius keeps unknown fields of a line, so the lines sync as before.
- A new failing skip, `checkout-stale`: run-due skips each repo ritual of a project whose checkout is stale, by hand too, because a run would mix the store's newer definition with this checkout's older skill, box keys and profiles. The report says it in one line, for example `the checkout of acme-web is older than the marker the store holds (reconciled on host-a at 0123456789ab): pull it`. The project entry of the JSON report gets `stale`. `darius doctor` repeats the line from `marker-stale.json` in the project's store dir, which is never synced, and the next reconcile that is not stale removes it.
- `darius ritual reconcile` on a stale checkout writes nothing, prints the line and exits 1. `darius ritual reconcile --force` reconciles from this checkout anyway, for a history that was rebased or force-pushed; it may retire rituals. The CLI refuses `--force` inside a run, and the gate denies `ritual reconcile --force` in every run, whatever `may` says. run-due never forces.
- When run-due's sync before the batch pulled nothing (`offline`, or `darius-outdated`), its reconcile writes nothing, since another host's newer marker cannot be ruled out. The project entry gets `reconcile: "held"` and the warning `reconcile skipped: the bucket is unreachable, so another host's newer marker cannot be ruled out`. The rituals still run from the store; a repo ritual this checkout's marker lacks skips as `not-in-marker` until a pass with a working sync, and nothing is retired. `lease-held` and `no-remote` reconcile as before. `darius ritual reconcile` by hand warns when a remote is configured and the project has not synced in the last hour.
- `ritual list` and `ritual show` on a stale checkout advise `pull the checkout` instead of `darius ritual reconcile`.
- No record, a record with no commit (from an older darius or a checkout outside git), a checkout that is no git work tree, and any git error reconcile as before. A git error adds a note to the result. A shallow clone that lacks the recorded commit cannot prove it is stale, so it reconciles too, with a note.

## [0.128.2] - 2026-11-10

### Fixed

- The box proxy's tunnel limit (64) counts tunnels open now. A connection over the limit kept its slot until the idle timeout (10 min), so after a burst over the limit every later request of the run was refused `too-many-tunnels`. A refused request now gives its slot back at once, and every close gives it back exactly once.
- A `too-many-tunnels` line in `net.jsonl` names the host and port that were asked for. It had an empty host.

## [0.128.0] - 2026-11-09

### Added

- Mail recipients per project. A project's `.darius.toml` takes an optional v3 section `[email]` with `to = ["ops@example.com"]`, in the address form of `email.json`. That list replaces the host's `to` for the project's candle mails and report mails; `to = []` means no mail for the project. Without the key, or on a host with no checkout of the project, the host's `to` applies. The channel (`url`, `token`, `from`, `web_url`, `since`, `html`) stays per host. No marker `v` bump. Every host that reads the marker must run 0.128.0 before a marker gets `[email]`: an older darius refuses the section.
- The sending host reads the marker of its own checkout when it sends. A marker that does not parse, names another project, or has `[email] to` and uncommitted changes sends no mail for that project. A dirty marker without the key changes nothing.
- A mail whose list is empty is not sent. A candle notice leaves one `alert.failed` trace, `not set up on host for this project: <why>`, which is not a try and is not sent again, as on a host without `email.json`. A report leaves no line. `alert.sent` counts the resolved list in `devices`.
- `darius email test --project <name>`, with or without `--report`, sends the sample to that project's list, and exits 1 with "no recipients for <name>" when it is empty.
- `darius email status` inside a project folder adds how many recipients the marker names (`project` in `--json`). `darius marker check` prints `email: N recipients` (`email_recipients` in `--json`). Neither prints an address.

### Changed

- `to` in `email.json` may be empty or absent: then only a project whose marker names recipients gets mail. A plain `darius email test` with an empty `to` exits 1. A host must run 0.128.0 before its `email.json` gets an empty or absent `to`: an older darius refuses the file. The file is per host and never synced, so there is no order between hosts.
- `email status` and `email set` say "N recipients by default" for the host's list.

## [0.127.0] - 2026-11-09

### Added

- Ritual reports by email. The new marker ritual key `report_deliver = ["email"]` makes each complete run of that ritual send one mail with its findings, from the host that ran it, after the run and outside the box, with the same timing as candle mail. `email` is the only value. Absent or `[]` means no report and leaves the definition hash unchanged. Update every host to 0.127.0 before you add the key: an older host refuses it in the marker and in the mirrored ritual item.
- A report mail has the subject `[<project>] <ritual title>: <summary>` (the result block's summary, else `complete`), the findings text as written, and a footer with project, ritual, run id, finished time and the run page link when `web_url` is set. It also carries `html`: the same content rendered from the markdown, every text escaped, no images or scripts, links only for http and https.
- No report for a held, failed, abandoned or dry run, for a run completed before the channel's `since` or more than a day before the send, or for an imported run. A run by hand of an opted-in ritual sends.
- The `Idempotency-Key` of a report is the SHA-256 hex of `report:<run id>`, and every try sends the same bytes: the mail is built from the immutable blobs and the facts of the `run.completed` line only. `alert.sent` records the send. `alert.failed` for a report holds the key, the channel and the error, never its text.
- The subject, the text and the HTML of a report pass a scrub: the settings' token and addresses, the provider's url, and obvious key shapes (`maskSecrets`). Other addresses and secrets in other shapes stay; the README says so.
- `email.json` takes `"html": false`: reports go as text only, with no `html` field. `email status` shows it, and `--json` has `html`.
- `darius email test --report` sends one sample report with text and HTML. A run cannot use it.
- `darius doctor` says in one line when the marker at the cwd asks for report mail and this host has no email channel. The run never fails for it.

## [0.126.0] - 2026-11-09

### Added

- A compat floor in the bucket. Each project has `compat.json` with the sync compat of the newest darius that synced it. Sync compat is a number, 1 for now, and it goes up only in a release whose bucket writes an older darius would misread. A full sync raises a lower floor under the project lease, after the items and the manifest. A sync whose floor is higher than its own compat refuses: it pulls and pushes nothing, `darius sync` exits 1 with one line that names the release to update to and `darius update`, and the report says `skipped: "darius-outdated"`. A failed read of the floor counts as offline or as an error, never as compat 0. Releases before 0.126.0 do not know the floor and ignore it.
- `run-due` skips the scheduled rituals of a project whose sync was refused for the floor, as `darius-outdated`. It is a failing skip with an alert. A run by hand still starts, with a warning. Local verbs keep working.
- Each host records its darius version: a sync appends one `host.version` line with `version` and `compat` when this host's newest one is missing or names another version.
- `darius doctor` has a `## Hosts` section: the newest `host.version` per host, from the project at the cwd and from `_global`. It warns when the hosts run different versions, and says PROBLEM when their sync compat differs. A host with no line shows as "unknown (before 0.126.0)". A host with no line in 30 days is left out. With `--json` the lines go to stderr, as the other darius notes do. The exit code stays the legacy one.
- `run-due` checks whether a checkout is behind its upstream, once per checkout per batch, before the first due ritual there starts. It fetches the branch's upstream with a 10 s cap and no prompt, then counts the commits HEAD lacks. `[run] behind = "warn"` (the default) lets the run go ahead; `"refuse"` skips the ritual as `checkout-behind`, a failing skip. The report gets `behind` and one line, `checkout of <project> is N commits behind <upstream>`. Every unclear case fails open: no git, no upstream, a detached HEAD, a bare repo, a failed or slow fetch. The reason of a failed fetch has the userinfo of any URL removed. darius never pulls or merges. Runs by hand and dry runs do not check.
- `darius doctor` has a `## Checkout` section with the last behind check run-due recorded for the project (`behind.json` in its store dir). Doctor does not fetch.

## [0.125.0] - 2026-11-09

### Added

- The web app has a milestone finder on every page of a workspace. Open it with the search button (the top bar on a phone, the sidebar on a desktop), with `/`, or with Ctrl+K or Cmd+K. An empty query lists the five milestones worked on last and the five newest. A query matches the id, the title and the slug; every word must match. An exact id comes first, then hits at the start of the id or title, then the newest work. Each row shows the id, the title, the status and when it was last worked on. The arrows move, Enter opens, Escape closes.
- A milestone page shows a short summary under its title: the first paragraph under the README's `## Goal`, or else its first prose paragraph. It is plain text, at most about 280 characters. A template placeholder does not count.
- Each milestone row of `/api/status.json` has `lastActivity`: the newest change among its spec files and worklogs, by the rules of the detail page, or null. A worklog is read again only when its size or time changes. The milestone detail has `summary`.

## [0.124.1] - 2026-11-03

### Fixed

- In a herdr tab, the first message no longer gets lost in Claude Code's folder trust dialog. `herdr agent start` can return before the dialog is drawn, and the message typed into it was dropped. Then the run sat idle until the grace hold. Now darius checks that the message landed: the agent works, the gate log grows, or the run has a protocol line. If a dialog is up, darius waits until it is answered, as at startup, and sends the message again. If the agent stays idle for 20 s with no sign of work, darius sends it again. It resends at most twice and writes one run.log line for each resend. After that the normal watch and its grace hold apply. The times can be set with `DARIUS_HERDR_CONFIRM_MS` and `DARIUS_HERDR_IDLE_RESEND_MS`.

## [0.124.0] - 2026-11-03

### Added

- `[box] slice = "<name>.slice"` starts each boxed run in a systemd user scope of that slice, outside the box. The run keeps the slice's resource limits. When `systemd-run` is missing, or the scope does not start, the run goes on without it, and its run.log says so.
- `darius box check` has a new `slice` step. It passes when a run lands in the slice. It skips when no slice is set or the scope does not start.
- `tools = ["aws"]` leaves `~/.aws/credentials` visible to that ritual's run in the box. The gate still refuses the run's own read of the file.
- A ritual can say `sandbox = "off"` in the committed marker. On a host with `[run] sandbox = "box"`, it then runs with no box and no mask, and skips the box check gate. No other value is valid. `darius ritual list`, `darius run show` and the run.log show the opt-out.
- The box guards nested `.claude` folders, nested `.darius.toml` files and bare git repos in the work dir, as it guards nested `.git` folders: each one is read-only in the box. A link to one below the top stops the run as `box-broken`. A work dir that looks like a bare git repo, or that the launch scan cannot fully read, refuses the run.
- After a boxed run, the runner reaps the box: it kills every process of the run's box and waits up to 5 s, so nothing can race the next step. In a herdr tab the harness ends when the run ends or holds; the tab and its scrollback stay.
- Then the runner checks the work dir again. It knows each guard from the launch by its device and inode numbers, looks inside new guards, and renames the deepest first. Each new `.git`, `.claude`, `.darius.toml` or bare repo is renamed with `.darius-blocked-<8 hex>` (a bare repo's `HEAD`), so a later git or Claude Code session outside the box does not trust it. Each rename is a run.log line, a `run.box-blocked` ledger line, and a line in `darius run show`. Report-mode runs skip the check. Not covered: `node_modules`.
- When the check cannot settle what a run left (a failed rename after a `chmod u+rwx` retry, a folder it cannot look at, the 30 s cap, a box that will not die), the work dir is tainted on that host. Each taint is a file of its own; a damaged one blocks all launches until `darius box clear /`. A name that is not valid UTF-8 is renamed by its bytes. Every later run there skips as `box-broken`, boxed or not, until `darius box clear <work dir>`. `darius box status` lists taints, and an alert says when one is made.
- The box masks `~/.aws/sso/cache` and `~/.aws/cli/cache`. `tools = ["aws"]` shows them.
- Each boxed launch writes a pending record before the body runs. If the runner dies mid-run (an OOM kill, Ctrl-C, a reboot), the next launch in that work dir, or above or below it, reaps the old box and runs its check with the launch's guard ids. SIGTERM and SIGINT reap and check before the runner exits. `[box] slice` is recommended: with it an OOM kill ends only the run's scope.
- A lock per work dir stops two launches that overlap, also in a folder above or below. The second one skips as `lease-held`.
- The box guards `.mcp.json` like `.darius.toml`. The launch refuses a writable extra that holds a `.git`, `.claude`, `.darius.toml`, `.mcp.json` or bare repo.

### Changed

- A `reach` entry gives a boxed run the ssh agent only on port 22. Use `ssh_agent = true` for ssh on another port.
- Every host must run 0.124.0 or later before a marker uses `"aws"` in `tools`, or `sandbox`.

### Fixed

- `nix flake check` passes again. The VM web test follows the `/` redirect. The sandbox suite gets the web packages through a pinned fixed-output derivation, runs without colour, and skips or stubs what a sandbox lacks (no `.git`, no `pnpm`, a tmpdir outside `/tmp`).

## [0.123.1] - 2026-11-03

### Fixed

- The box found sockets by a walk of home, which took more than 30 s on a real home, so every boxed run failed as `box-broken`. It now reads the kernel's list of bound Unix sockets (`/proc/net/unix`) and masks each one the box would still show, also outside home and in `node_modules` and `.git`. A list that cannot be read refuses the run. The work dir walk for `.git` entries stays.

## [0.123.0] - 2026-11-03

### Changed

- A box socket scan that hits its 30 s cap now skips the ritual as `box-broken`. It was a warning in run.log. The scans of home and of the work dir share the cap.
- The run-due box gate keys a pass on the kernel release and the bwrap version too, so a kernel or bwrap update runs `darius box check` again.
- A boxed launch in a herdr tab reads `dev.tty.legacy_tiocsti` again each time, and is `box-broken` when it is not 0.
- A fixed report puts out only a candle of the run's own ritual. A fixed report for a candle of another ritual, or of none, is ignored, with one line on the run's stderr.
- A box work dir with no `.git`, such as a subfolder of a repo, gets an empty read-only `.git`, and an empty `.git` folder stays there after the run. git skips it and finds the repo above.
- Under `net = "public"` the proxy treats any address in a subnet of this host's interfaces as private, so it needs a `reach` entry. `198.18.0.0/15` and `192.0.0.0/24` are private, and Teredo `2001::/32` and `100::/64` are refused.

### Fixed

- Bun read `bunfig.toml` and `.env` from the folder darius started in. A boxed run could write them into its work dir, and the next darius call there ran its code outside the box, or turned the box off. `scripts/run.sh` now starts Bun with `--no-env-file` and a fixed, empty bunfig of its own.
- A NUL byte in a box broker request made `spawn` throw, and the runner process died. The broker now refuses the word, turns a throw into an error reply, and keeps serving.
- The box socket scan skipped the work dir, so a socket there (a devenv postgres socket, a `tmux -S` socket) connected from the box. The work dir is scanned now, outside `node_modules`, and its sockets are masked after the work dir bind.
- Only the top `.git` of the work dir was read-only. Every `.git` in the work dir, a nested repo, a submodule or a worktree file, is now a read-only mount on its own path, and a `.git` link anywhere is refused.
- The proxy judged IPv4-translated `::ffff:0:0/96` addresses as public. They are judged by their IPv4 now.
- A launch that found a live launch's box dir removed it when it failed. It now removes only a box dir it made.
- `darius run show` printed a run's findings and result with their control characters, so a run could send terminal escapes to the operator. It strips them, as the TUI does.
- The `[box] writable` error example named `~/.cache`, which is refused. It names `~/.cache/my-tool` now.

## [0.122.0] - 2026-11-03

### Changed

- The default `[box] writable` is empty. Shared caches held code and files that later unboxed runs and shells load. Inside the box `XDG_CACHE_HOME` is `/var/tmp/cache` and `npm_config_cache` is `/var/tmp/npm`, per run. Name a shared cache in host config to keep one, and own that risk.
- A writable path that is a PATH entry of the runner, is in one or holds one is refused at launch, and `~/.cache` itself is refused at load. A host config with `writable = ["~/.cache"]` must name a folder in it.
- The adapter contract: `boxWritable(home, workDir)` returns paths that may be read-only or made when missing, and `boxScratch(home)` lists per-run folders. For Claude Code only `.credentials.json`, `history.jsonl` and the work dir's own `projects/<folder>` persist, made before the launch when missing. Its `memory` folder is read-only.

### Fixed

- A run in the box could write `.git/commondir`, or rename `.git` away with its read-only config and hooks, so a later unboxed `git status` ran a forged config. `<work>/.git` is now one read-only mount on its own path, a folder or a linked worktree's file. It cannot be renamed or removed. Runs in the box cannot commit.
- A run in the box could create `<work>/.claude/settings.json` when `.claude` was missing. A missing `.claude` now gets an empty read-only folder, and an empty `.claude` folder stays in the checkout. `<work>/.darius.toml` is read-only too, so a run cannot raise its own box keys. A link in any of the three is refused.
- `~/.claude/shell-snapshots`, which the operator's own sessions source before every Bash call, was writable. It is now an empty tmpfs per run, with `session-env`, `todos`, `tasks`, `debug`, `statsig` and `file-history`.
- The proxy refused a `DARIUS_WEB_URL` host by name only. It now resolves the host when it builds the policy and refuses those addresses on that port.
- Plain HTTP through the proxy is one request per upstream connection. It sends `Connection: close`, forwards exactly the `Content-Length` body, refuses a chunked body, and closes both sides when the client sends more.
- The proxy reads this host's addresses again for each decision, so an address that appears during a run is refused. NAT64 `64:ff9b::/96` is judged by its IPv4 for every rule; `64:ff9b:1::/48` needs a `reach` entry.

## [0.121.0] - 2026-11-03

### Added

- `darius box check [--json]` proves the box on this host with no paid call. It opens the box with the same function a run uses, for a throwaway project in a temp store, and runs a fake harness inside. Each step is pass, fail or skip with a reason: box, store-write, policy-write, claude-settings-write, secret-masked, docker-socket, tailscale-socket, system-bus, systemd-run, web-api, ssh-port, public-https, tiocsti and broker-complete. Exit 0 pass, 1 fail.
- The web-api and ssh-port steps send one CONNECT through the box proxy to every own address, and expect a refusal. A tunnel that opens is closed at once, unused. public-https sends one CONNECT to the harness API; offline, it is skipped with a note, and offline never fails the check.
- The tiocsti step needs `dev.tty.legacy_tiocsti` = 0. A kernel without the knob fails, because a herdr launch runs without `--new-session`.
- Each check appends `box.checked` to `_global`: host, darius version, bwrap version, kernel, pass or fail, and the failed and skipped steps.
- With `[run] sandbox = "box"`, run-due, `run now`, `run resume` and `run follow-up` need a passing `box.checked` of this host and darius version. Without one they run the box check first. A failed check skips every ritual as `box-broken`; one that failed today is not run again until `darius box check` or the next day.
- `darius box status [--json]` lists the newest box check per host and darius version. `darius doctor` shows the box state and the newest box check on this host.

### Changed

- Only `darius box enter` and `darius box connect` skip the marker, link and store reads; `box check` and `box status` run on the normal path.

## [0.120.0] - 2026-11-02

### Added

- Runs launch in the box with `[run] sandbox = "box"`. Every launch goes through one function (`src/runner/box-launch.ts`): run-due, `run now`, `run resume` and `run follow-up`, headless or in a herdr tab, the gate check per harness version, and the gate preflight, in the same box as the harness. `claude --version` stays outside.
- Per launch darius probes bwrap, builds the plan, writes the box dir, runs the mounts once with `true`, and starts the proxy and the broker. Afterwards it closes both and removes the box dir, also on an error or a timeout.
- The proxy's policy comes from the ritual's `net` and `reach`, the harness hosts, this host's interface and tailnet addresses, and the web ports: 4747, 4748, and `DARIUS_WEB_URL` and `DARIUS_WEB_PORT` of `web.env` and `next.env`. Each decision is one line in `<run>/net.jsonl`.
- The box fails closed. Missing bwrap, a failed probe, a refused path, or a proxy or broker that does not start skips the ritual as `box-broken`, a failing skip. The reason is in the report and in `<run>/run.log`, and no harness starts. The mask still fails open.
- A gate check of a new harness version that cannot build its box writes no `harness.checked` line; the ritual skips as `box-broken`.
- herdr: the tab's alias runs bwrap and `darius box enter` without `--new-session`, with the tab's own `TERM`. When the alias does not take or herdr shows no bwrap in the foreground, the tab is closed, the run fails, and the ritual skips as `box-broken`.
- Report mode shows the work dir read-only. The gate check keeps its work dir writable: the gate, not the mount, must stop its marker.
- No verb flushes alerts inside a box, as in the mask. `darius doctor` warns when `box` is set and bwrap fails its probe.
- `darius box enter` passes SIGINT on only when its stdin is not a terminal. In a herdr tab the kernel already sends Ctrl-C to the harness, which would get it twice.
- The box gets the runner's store and config dirs as `DARIUS_STATE_DIR` and `DARIUS_CONFIG_DIR`, so the gate and the broker client inside read the same store on a host with a store off the default path.
- A box dir left by a runner that died is removed before the next launch of that run, when neither its proxy nor its broker answers. A box dir in use stays.
- The web app shows a `box-broken` skip as a failure.

## [0.119.0] - 2026-11-02

### Added

- `darius box enter --relay-port N [--proxy PATH] -- <command>`: inside the box only. It refuses to run without the box marker `/run/darius/box.json`. It starts a relay on `127.0.0.1:N` to the proxy socket, runs the command, passes SIGTERM, SIGINT and SIGHUP on, and exits with its code, or 128 plus the signal number.
- `darius box connect <host> <port>`: the ssh ProxyCommand in the box. It opens a tunnel through the proxy on stdin and stdout. A refusal prints the proxy's one line on stderr and exits 1.
- `src/core/box-files.ts` writes the box dir before a launch: the marker, `bin/ssh`, `bin/scp` and `bin/sftp` wrappers that run the real program with `-F /run/darius/ssh_config`, and that config, mode 0600. It starts with `Host *` and `ProxyCommand <darius> box connect %h %p`, with `ControlPath none`, then the user's `~/.ssh/config` without `Include`, `ProxyCommand`, `ProxyJump` and `Match exec` blocks. git finds the wrapper on PATH.
- The darius path and the real ssh programs are resolved outside. A darius path the box cannot see is refused; an ssh program the box cannot see gets no wrapper.
- `darius box` reads no marker, link, store or config before it runs. No run launches in the box yet.

## [0.118.0] - 2026-11-02

### Added

- The box broker (`src/core/box-broker.ts`): one Unix socket per run, mode 0600, outside the box. It takes `run hold <run> --question Q...` and `run complete <run> --outcome X [--findings-stdin] [--json]` for its own run only, and refuses every other flag, verb and run id with exit 2 and one line. `--project` passes only as the run's own project, which the run prompt names; it is checked and never passed on.
- The broker runs the real CLI as an argv list, with an env built from scratch: the run, its policy, the project and `who` come from the runner, never from the request. stdin is capped at the findings limit plus 64 KB, one request runs at a time, and a child is stopped after 60 s. Each request is one line in `<run dir>/broker.jsonl`.
- Inside a box, `darius run hold` and `darius run complete` send the command line to `/run/darius/broker.sock` and print the reply with its exit code, so a refused result block reads as it does outside. `DARIUS_BOX_BROKER` overrides the path; the test suite points it at a missing file.
## [0.117.0] - 2026-11-02

### Added

- The box layout: `src/core/box.ts` builds the bwrap argv and the cleared environment for one run in the box from host facts. No run launches in the box yet.
- `[run] sandbox = "box"` is read. Until the launch ships, a run on such a host starts without any sandbox, and `run.log` and `darius doctor` say so. `off` and `mask` work as before.
- Host table `[box]`: `writable` (default: the cache dirs that exist) and `ssh_agent`. An unknown key, a bad type or a protected path is refused at load.
- Ritual keys `net`, `reach`, `writable`, `ssh_agent = true` and `tools = ["gh"]`, and the profile key `env_pass`. An unknown value, a protected `writable` path or a name the box sets itself is refused at load with its line.
- Adapter fields `boxWritable`, `boxCopies`, `boxHosts` and `boxEnv`, filled for Claude Code.
- `src/core/box-host.ts` reads the facts on a host and makes the box dir, `gate.jsonl`, `scratch/` and the per-run copies.
- The box hides host sockets in the home folder. `/var/tmp` and folders such as `~/.local/state`, `~/.var` and the browser folders are a tmpfs. A scan of the home folder (30 s cap) masks every other socket it finds, except the bound ssh agent. A socket on a read-only mount still connects, so read-only is not enough.

## [0.116.0] - 2026-11-02

### Added

- The box proxy (`src/core/box-proxy.ts`), the network boundary of the coming box sandbox. It is not used yet.
## [0.115.0] - 2026-11-02

### Changed

- Flares are now candles. You light a candle and you blow it out. The status `gone` is now `out`.
- Names that changed: the verb `darius candle light|list|show|answer|accept|blow-out|relight`, the ledger types `candle.lit`, `candle.answered`, `candle.accepted`, `candle.blown-out` and `candle.relit`, the marker key `candle_deliver`, the result key `"candle": true`, the vigil flags `--candle`, `--candle-deliver` and `--no-candle`, the API paths `/api/candles` and `/api/candle`, the web place `/candles`, the run prompt section `## Open candles` and the skill `/darius-candle`.
- No old name is accepted, and there are no aliases. Old `flare.*` ledger lines are unknown types and are ignored.
- `darius setup`, `darius update` and `darius skill install` remove the stale stamped `darius-flare` skill. A skill without a darius stamp stays.

### Fixed

- `test/web-serve-perf.test.ts` waits until the server takes connections, not a fixed 200 ms.

## [0.114.1] - 2026-11-02

### Fixed

- The mask is off by default: `[run] sandbox = "mask"` turns it on. In 0.114.0 it was on by default and broke ssh in a run. In the namespace a root-owned file reads as owned by nobody, and ssh refuses `~/.ssh/config` or a file it includes with "Bad owner or permissions". The gate's secret and web rules stay on.

## [0.114.0] - 2026-11-02

### Added

- The mask: the launcher starts an unattended run through bubblewrap, so its whole process tree cannot open darius secret files. Headless, herdr, `run resume` and the gate check launch the same way, and the gate preflight runs inside it.
- `[run] sandbox = "mask" | "off"` in `config.toml`, default `mask`. An unknown value is refused.
- Without bwrap, or when a probe fails, a run starts unmasked and writes one line to `<run>/run.log`. `darius doctor` warns with the fix.
- The gate: a Read, Grep, Glob or NotebookRead inside a secret path is denied first, in both scopes, with `~`, `$HOME` and `..` resolved, the path counted as written and with symlinks resolved. Every file in `~/.ssh` but the public ones is a secret path. A Grep or Glob above a secret path is told to search a narrower folder.
- The gate: `namesSecretPath` and `callsWebWrite` deny a shell line that names a secret path or a write path of the web API, in every mode. Both are heuristics for a confused run. `ssh -i KEY`, `scp -i KEY` and `-o IdentityFile=KEY` pass, because the client only uses the key.
- `docs/concept.md`: "The mask" and "What the gate does not stop". `docs/backlog.md`: a separate Unix user for runs, S3 bucket versioning, a Tailscale ACL.

### Changed

- The hook's matcher in scope shell is `Bash|Read|Grep|Glob|NotebookRead|LS`, so the secret path check can fire. Every other verdict stays. The gate check always runs in scope `full`, and does not depend on this text.
- `harness.checked` records `sandbox`.
- Inside the mask, `push status` and `email status` say the mask hides the file, `darius sync` names it, and no verb flushes alerts, so a notice keeps its tries.

### Fixed

- `docs/concept.md` no longer says the gate stops a run that calls `POST /api/flare/light` by the tailnet address. It stops a confused run. Nothing stops a hostile one.
## [0.113.5] - 2026-11-02

### Fixed

- The Notifications settings page names a broken `push.json` and how to fix it, instead of "answered 500". `GET /api/push/key` gives the reason, with no value from the file.
- A vigil flare's target reads "A check failed, step 1: ...". It showed the raw word "unknown" and a step count from zero.

## [0.113.4] - 2026-11-02

### Fixed

- The Activity place shows a flare that a run reports. Before, only `flare.*` ledger lines made flare rows, so a flare lit by a ritual's result had no row. Each opening of a `run.completed` line (from `flareOpenings`) now gives a `flare-lit` row: "Flare lit by <ritual>: <title>, <severity>", or "raised" or "lit again", with the same tone and flare link as an operator's row and a link to the run. A re-report of a lit flare gives no row. The text is masked like the other rows, and a missing or malformed result gives no row. The openings are read only when the window holds a completed run.

## [0.113.3] - 2026-11-02

### Fixed

- A flag value of `-h` no longer prints help and writes nothing. `--help` anywhere before a bare `--` is still help, and a bare `-h` is help too, except right after a bare `--flag` that takes a value. Then `darius` exits 2 with "-h after --note is ambiguous. For help, put -h first. For a value, write --note=-h." and runs nothing. `--note=-h` stores `-h`. This holds for native and legacy verbs.
- Argument injection in the web actions: a note of `--project=other` was passed as two argv words and read as a flag. Every value from a request now goes as one `--flag=value` word through `flagArg` in `src/web/action-api.ts`, and a run id, key or slug goes after `--`. This covers follow-up, ack, answer, resume, run now, finding close and reopen, vigil check and the flare actions.
- The project that routes a verb (`--project`) is read before a bare `--` only, so a key after `--` cannot pick the project.

## [0.113.2] - 2026-11-02

### Fixed

- A flare notice on a channel that is not set up no longer uses up its tries. An `alert.failed` line whose error starts with "not set up on host" is a trace, not a try, also in an old ledger. The trace is written once per key and reason, not once per flush, and a different reason writes one new trace.
- A notice that waited for a repair goes out only if a flare of its opening is still lit. If all are answered, accepted or gone, it is not sent and no line is written. This covers new notices and retries rebuilt from a failed line. A line older than the channel's `since` stays history.

### Added

- `darius email set` prints `<n> open flares were not sent on email. They stay in the app.` when open flares asked for email and were not sent. It prints nothing at 0 and writes nothing.

## [0.113.1] - 2026-11-02

### Fixed

- A `push.json` that cannot be read no longer stops the flush. Push closes with the reason "not set up on host: push.json ..." as email does, and the reason quotes no key. The messages of `readPushKeys` name the file by base name.
- `flushAlerts` catches per project. A project that throws is one `<project>: <message>` entry in `failed`, and the others still go.
- An alert from a ledger line older than 24 hours does not go out after a channel is repaired, so there is no burst of old news. A flare notice is not held to that limit.

### Changed

- `darius doctor` ends with an "Alert channels" warning for a `push.json` or `email.json` that cannot be read, with the reason and no value.
- Settings, Notifications shows the reason on its email line when `email.json` is broken. `WebContext` has `emailProblem()`.

## [0.113.0] - 2026-11-02

### Added

- The `/darius-flare` skill (`skills/flare.md`, the 12th procedure skill). It says how to choose between a flare, a finding, a vigil and a ritual, and holds the recipes: a ritual that lights a flare, a vigil that closes or lights a flare, and a script or CI job. It also covers delivery and what a run never does.
- The `darius` skill names both recipes with the real commands (`vigil add xyz --in 7d --flare high --stdin < body.md`), the delivery options, and the rule that a run reports a flare through its result block and never answers, accepts or clears one.
- `docs/backlog.md` lists what the flare design cut from the first version.

### Changed

- `darius skill install` writes 13 files, `skill status` lists 13. The skill text was tightened to make room. It no longer lists `hook-stop` and `hook-drift` (a hook runs them, a session does not), and the summaries of `due`, `init`, `marker check`, `milestone archive`, `ritual` and `spec check` are shorter.
- README and `docs/marker.md` name `flare_deliver` for a ritual, and `--in`, `--flare` for a vigil with `vigil` in `kinds`. The marker table no longer says that email sends nothing.

## [0.112.0] - 2026-11-02

### Added

- The Flares place in the web app. `/flares`, `/w/<workspace>/flares` and `/w/<workspace>/flares/<key>` list and show flares. The place is in the sidebar, the drawer and the phone tab bar, and its count shows only when a flare is lit. The list shows lit flares first, with a link to the rest.
- Answer and Accept risk on the flare page and on the Overview card. Accept risk on a flare of a vigil says before the tap that it also closes the vigil. A follow-up that the server refuses keeps the flare lit and shows the server's sentence.
- Lit flares come first in "Needs you" on the Overview and count in the status strip.
- The flare page shows the state of each alert channel. `FlareDetail` has `blocks` and `delivery`, and `WebContext` has `emailSetUp()`.
- The Activity place has five kinds: `flare-lit`, `flare-answered`, `flare-accepted`, `flare-cleared` and `flare-reopened`.
- A flagged item on a run page is marked and links to its flare.
- Settings, Notifications shows "Email: set up" or "Email: not set up on this host". It shows no address and no token.

### Changed

- The phone tab bar has six tabs, and the Places tree has eight places per scope.

## [0.111.0] - 2026-11-02

### Added

- `GET /api/flares?project=&status=` and `GET /api/flare?project=&key=` read flares as JSON, for any viewer that passes the access check. Flare text is untrusted, and it leaves as JSON data only.
- `POST /api/flare/answer` and `POST /api/flare/accept` settle a flare from the page. They have the guards of `POST /api/finding/close`.
- `POST /api/flare/light` lets a CI job or a script on the tailnet light a flare. It is the one write with no same-Origin rule: no `Origin` passes, `Origin: null` or another site does not. The loopback viewer is refused. `deliver` is `push`, `email`, `push,email` or `none`. A `source` of `ritual:` or `vigil:` and a `vigil:` key are refused.
- `darius flare answer --follow-up --on <host>` runs the verb on the ritual's host over ssh. `POST /api/flare/answer` with `followUp` uses it, and answers 409 with a sentence when the follow-up cannot start. A refused follow-up writes no `flare.answered`.
- The status JSON has `flares: { lit }` per project. No field changed. `WebContext` has `flares()` and `flare()`.

### Fixed

- A forwarded verb (`--on`) sends a flag value that starts with `-` as `--flag=value`, and puts a positional that starts with `-` after `--`. Before, `--note -h` printed the help on the other host, exited 0 and did nothing.

## [0.110.0] - 2026-11-01

### Added

- A vigil can light a flare. `darius vigil add <slug> --in 7d --flare high [--flare-deliver push,email|none]`, and `vigil set <slug> --flare high | --no-flare`. A sweep that reads `failed` lights the flare `vigil:<slug>` with the vigil title, your severity, and a target that names the failure kind and the failing step. The vigil stays armed, and a daily repeat is a report with no notice. A dry run, a classify run, and the outcomes `skipped`, `pending`, `finding` and `awaiting-manual` light nothing.
- A close as `held` clears the flare, by the sweep or by `vigil close --verdict held`. It writes `flare.cleared` only when that flare exists. `vigil close --verdict failed` leaves the flare open.
- `flare accept` on a flare of a vigil also closes the vigil as `failed`, after it writes the accept line. A vigil that is gone or already closed is fine. If the close fails, the accept stays on record, stderr says so and the exit code is 1. `flare answer` leaves the vigil armed.
- `--in <N>d|w|m` on `vigil add` and `vigil set` is a due date counted from today. darius stores the date. It does not combine with `--due`.
- A sweep that lit a flare sends the notices of its own project before it exits, after it gives its lease back. A failed send never fails the sweep.
- `vigil show` prints the flare setting. `vigil list --json` keeps every field.

### Changed

- `--flare` is refused on a vigil with no date and no `--gate-command`, because its checks never fail, and on a slug whose flare key would pass 120 characters.
- The legacy route refuses `--flare`, `--flare-deliver` and `--in` with "unknown option", exit 2, and drops none of them.
- **Update every host before a vigil uses `flare`.** An older host refuses a vigil item that holds the new `flare` and `flare_deliver` keys. To go back, run `vigil set <slug> --no-flare` on each vigil first.

## [0.109.0] - 2026-11-01

### Added

- Flare notices can go out by email. `darius email set --stdin` reads JSON settings (`url`, `token`, `from`, `to`, and optional `web_url` and `since`), and writes `<config>/email.json` with mode 0600 from the first byte. `since` becomes now when absent, so setup does not email old flares. A notice that failed as "not set up on host" before `since` is history too, and does not go out as a retry.
- The request is `POST <url>` with a bearer token, an `Idempotency-Key` that is the SHA-256 of the notice key, and the JSON `{from, to, subject, text}`. Any 2xx is success. A redirect is a failure and is not followed. A request stops after 15 seconds.
- The subject is `flare: <title>` or `N flares in <ritual>`. The body holds the severity, the project, the target, and a link when `web_url` is set. It never holds a flare body or a detail.
- `darius email status` says set up or not set up, with the host of the url and the recipient count. `darius email test` sends one message and writes no ledger line. `emailStatus()` in `src/core/email.ts` gives the same facts to the web app.

### Security

- The token and the addresses stay in `email.json`. The ledger holds a recipient count, and an error holds the host and the status, never the provider's answer. The text of a failed fetch loses the token, every address and the path of the url first.
- `email.json` is refused when its group or others have any access. A bad file counts as not set up, with a reason that quotes no value, so it does not stop the flush of other alerts. `url` must be https, or http on loopback or the tailnet, with no user, password, query or fragment.
- A run cannot send mail or change the channel. `email set` and `email test` refuse while `DARIUS_RUN` or `DARIUS_RUN_POLICY` is set, and the gate denies those lines in every mode. `email status` passes.

## [0.108.0] - 2026-11-01

### Added

- Flare notices. A ledger line that opens or raises flares sends one notice per channel, not one per flare, so a run result with a hundred items gives one push. The key is `line:<line id>:<channel>`. The notice names one flare, or says "N flares in <ritual>" and lists three. It is short plain text, with no flare body and no detail. Only the host that wrote the line sends it. A repeat report at the same severity sends nothing; a severity rise or a relight after gone sends once.
- The marker ritual key `flare_deliver = ["push", "email"]` chooses the channels for the flares a run of that ritual lights. `[]` means the app only. Absent means push, and leaves the definition hash unchanged. A `flare.lit` line uses its own `deliver`. Update every host to 0.108.0 before a marker uses the key, because an older host refuses it.
- `darius flare light` sends its own project's notices before it exits. A notice that could not go out is reported on stderr, and the exit code stays 0.

### Changed

- Alerts send in one pass per channel, each with its own readiness check. A retried notice keeps the channel of its failed line. Existing alerts keep their keys, and a host without push keys still sends nothing and records nothing for them.
- A flare notice on a channel this host has not set up writes `alert.failed` with the reason "not set up on host", so it does not vanish without a trace. That counts toward the three tries. Email is not set up anywhere yet, so every email notice gets that trace until the email spec.

## [0.107.0] - 2026-11-01

### Added

- `darius flare light|list|show|answer|accept|clear|reopen`. A script or a person lights a flare by key, with a title, a severity, and an optional target, body, source and delivery list. `list` shows lit flares by default. `answer --follow-up` starts a follow-up of the run that reported the flare, and writes the answer only when that run started. This release sends no flare alerts yet.
- The run prompt documents `"flare": true` and lists the open flares of the ritual, so a run reuses the key. It says that a flare replaces a question about the same matter. `darius run start` prints the same list, and an approved flare item in a follow-up says to keep the flag.

### Security

- A run cannot write a flare by command. `darius flare` refuses its write verbs while `DARIUS_RUN` or `DARIUS_RUN_POLICY` is set, and the gate denies those lines in every mode, whatever `may` or a grant says. `flare list` and `flare show` pass.

### Changed

- `darius help` and the skill's verb table use shorter summaries for `finding`, `run`, `ritual` and `marker`, to keep the skill under its size limit.

## [0.106.0] - 2026-11-01

### Added

- The flare index, `src/core/flare-index.ts`. It derives one flare per key from the ledger and the result blobs: lit, answered, accepted or gone. It reads the lines `flare.lit`, `flare.answered`, `flare.accepted`, `flare.cleared` and `flare.reopened`. A flare goes gone on a clear, on a fixed report, or after two clean full runs of the ritual that reported it. This release has no CLI verb, alert or web page for flares yet.
- A result item may carry `"flare": true`. It needs a `key` and the state `needs-decision`, or `fixed` to clear the flare. `darius run complete` refuses any other state.

### Changed

- An item flagged `flare: true` is no finding. It leaves the findings index.

## [0.105.2] - 2026-10-30

### Changed

- The `darius` skill tells an agent that one folder is one project. An item that `list`, `show` or `run show` does not know here belongs to another project: the agent says so and asks, and never searches the store or the disk, changes into another repo, or moves a store folder for it. `due --all-projects` stays the one cross-project read.

## [0.105.1] - 2026-10-30

### Fixed

- `darius add milestone --slug M75-foo` created the folder `M75-M75-foo`. A slug that starts with `M<n>-` is now read as the number plus the bare slug, so the folder is `M75-foo`. A slug number that disagrees with `--number` is refused. The `created` and `already exists` lines print the real folder name.
- `darius doctor` flags a milestone folder that carries its number twice (`M5-M5-foo`) and prints the `mv` that fixes it. There is no `--fix`; the move stays a human step.

## [0.105.0] - 2026-10-28

### Added

- `darius onboard scan` and `doctor` name a legacy `.tracker/` folder in a nested repo below the marker's dir, which the project does not own, and print the fix: `darius init --project <name>` in that repo, then `darius onboard`. The scan no longer says "already onboarded" there, and `onboard` refuses. `--json` adds `nested_tracker` (#2).
- A worklog thread verb (`append`, `close`, `set-stage`, `dispatch`, `park`) whose id names a legacy free-text worklog file says so and names the file to edit by hand, instead of only "thread not found" (#2).

### Fixed

- `darius onboard` copies a link to a regular file inside `.tracker/` as a file with its target's bytes, and reports `dereferenced N in-tree links`. Older tracker tooling wrote such links under `_counsel/`. A link out of `.tracker/` or a broken link still refuses, with its own reason. `--json` adds `links` (#1).

## [0.104.0] - 2026-10-19

### Added

- The web UI keeps a service worker. It saves the shell and the last copy of each page, so a page opens with no connection. A connection strip says No connection with the saved time, then Connected. While the connection is lost the page asks `/healthz` every 5 seconds and reloads its data when it answers. A read with no answer shows No connection with Retry. A POST fails fast while lost, and nothing is queued.
- `GET /api/pending` answers which starts are still pending. One light poll follows a start with it, and the page reload polling is gone.
- New state words in the web UI: plain start messages, and the words of a refused or lost check.
- `serve` keeps a 10 second status cache. A write clears it.
- `serve` sends gzip when the browser accepts it.

### Changed

- The emblem loader blinks. A busy gem brings its five elements into focus one at a time in the first 1.8 s, then all five blink together twice (lit 0.2 s, dim 0.2 s, twice) in the last 0.8 s. The loop is 2.6 s. Each element has its own keyframes, with no `animation-delay`. The reduced-motion rule is unchanged.
- One gem per wait. The wait line under a button is text only and shows after 2 seconds, because the button already animates.
- The gem in the shell shows for navigation only. A reload of the data never lights it. The tab and the Places row light at once from the page the tap goes to.
- A start answers in 1.5 to 2.5 seconds. The page follows it with `GET /api/pending` instead of waiting on the request.
- Known results render at once, with no spinner first.
- The check cooldown is data, with `lastCheckedAt`. Check now switches to the checking line from the reply and shows the cooldown and the result line.
- The overview strip is one wrapping line, and the Next line is one line. Done lately is eight one-line rows, and a long title ends in an ellipsis. A pending start shows once, in Now.
- Small buttons and inline action links have 44 px tap targets.

## [0.103.0] - 2026-10-17

### Added

- A spec may set `turn_budget: <n>` in its frontmatter. `darius work plan --json` passes it per task as `turnBudget` (60 when absent; a bad value warns and falls back to 60). `darius-work` hands it to the builder.
- evals: `turn-budget-continuation` proves that a builder stops at its budget, writes the `Budget:` note, and that the driver finishes the spec with fresh agents.

### Changed

- `darius-work` names the exact `worklog append` command for the `Budget:` note, and keeps the same budget on a continuation.

### Fixed

- In git mode a thread that names its spec tracker-relative (`M1-x/01-y.md`) is found by `set-stage verified`, `work plan`, `work verify` and `work commit-check`. Every place that matches a thread, claim or ledger line to a spec compares one spec key. Stored worklogs and ledger lines are not rewritten.
- tests: the sweep timeout test allows 5 seconds, so a loaded machine no longer times out the checks that should pass or fail.

## [0.102.0] - 2026-10-17

### Added

- `darius work plan [--batch N] [--skip-commit-first] [--override "<reason>"] [--session <id>] [--json]` does the planning steps of the Work Loop in one call: the commit-first gate, `next`, the dependency gate, `spec check`, the review stamp, the worklog context, the claim, the thread and the roster. It answers `status` (`ready`, `commit_first`, `spec_invalid`, `review_required`, `blocked`, `counsel_exhausted`, `complete`) and the tasks ready to delegate.
- `darius work verify <spec> --thread <id> --touched <a,b> [--timeout <s>] [--json]` runs the artifact and stub scans, `verify` on the whole spec, the index rebuild, the Artifacts entry and `set-stage verified`. It answers `pass`, `fail` (exit 1, with a reason and findings) or `manual`.
- `darius work commit-check <spec>... [--json]` lists the scoped threads, the paths to `git add`, the refusals, the `.pending-sync` warning and the `Tracker:` progress trailer. It writes nothing but the index.
- The delegation envelope takes an optional `turn_budget`, a positive whole number; `darius delegation validate` checks it.
- `darius spec check --json` has a `warnings` array. A spec with more than 5 items that are not skipped warns. A warning never blocks.

### Changed

- `/darius-work` runs the three `work` verbs in the main thread instead of the forked skills. The reviewer gets the spec path, the risk reasons and the checklist, and reads the spec itself. The envelope sends `turn_budget: 60`; a builder at its budget returns `blocked`, and the loop hands the thread on at most twice.
- `darius-work-plan`, `darius-work-verify` and `darius-commit` are thin wrappers around the verbs (326, 320 and 330 words, from 1468, 682 and 765).
- `worklog set-stage committed` drops the thread's artifacts from `.pending-sync`.
- `/darius-enrich` and `add spec` say: at most 5 checklist items per spec.
- evals: the graders read the `work` verbs. `builder-turn-cap` passes now.

## [0.101.0] - 2026-10-17

### Added

- A bare spec name (`02-y.md`) works wherever a spec path does, when exactly one milestone holds it. Two holders are refused, and the error lists both.
- Every refusal of a Work Loop verb ends with a `next:` line that names the command to run next. A gate bypass (`--force`, `--takeover`, `--as-other-session`, `--override`) never appears there. It appears only on a separate `only if the user says so:` line.
- evals: `verify-single-call`, `review-no-replan` and `builder-turn-cap`. `builder-turn-cap` fails until the delegation has a turn budget.

### Changed

- `darius-work-plan` opens and claims the thread before it returns `review_required`, and returns the full `TASKS` block. After `counsel-gate` says `ready`, `darius-work` dispatches from the saved `TASKS` and does not run the plan again.

### Fixed

- In git mode, a tracker-relative path (`M1-x/01-y.md`) is found from anywhere in the checkout, not only from the `.tracker/` folder. One resolver serves `show`, `verify`, `verify-item`, `mark`, `set-status`, `counsel-gate`, `claim`, `release`, `worklog open` and `spec check`.
- A path that names nothing says which form the CLI expected and where the tracker root is. A directory with no tracker says so, and tells you to `cd` into the repo.
- `darius spec show` and other unknown verbs name the nearest valid verbs.

## [0.100.2] - 2026-10-17

### Changed

- The Work Loop skills are shorter (12.5k to 11.3k words). Only `darius-work` checks that darius is installed; the skills it forks no longer repeat it. Claim and takeover detail, history notes, the inner workings of the exit gate, and the git-mode branches of `darius-commit` are gone: the CLI prints them on refusal. `darius-worklog` hands distill to `darius-dream`, which now holds the distill gates.
- `darius-work-verify` runs `darius verify <spec>` once instead of one `verify-item` per item. It skips ticked items unless `--recheck`, and reads the checklist with `darius show --json` instead of the spec file.
- The `tree` verb summary says to ask the user before `tree resolve`.

### Fixed

- evals: git runs in the eval sandbox. The sandbox masks `/usr/bin/git` where the `git-credential-*` helpers link to it, so the plugin carries its own copy of git.

## [0.100.1] - 2026-10-17

### Fixed

- `depends_on` resolves a sibling file name without `.md`. An entry such as `01-one-new-sheet` names the file `01-one-new-sheet.md` in the same milestone. Before, the reader, `spec check`, `doctor` and the native milestone reader all reported it as missing. A stem with no matching file, or one that matches a file of another milestone only, is still missing.
- `add spec --depends-on 01-name` stores the tracker-relative path (`M3-name/01-name.md`), and is refused when the milestone has no such file. The help text, the generated skill rule and the enrich skill name the form.

## [0.100.0] - 2026-10-15

### Added

- A bare spec number in `depends_on`. `02` names the spec whose file starts with `02-` in the same milestone. The reader, `spec check`, `doctor` and the native milestone reader all resolve it. A number that names no spec, or two, counts as a missing target, as before for any unknown entry.
- `add spec --depends-on` takes a path or a bare number. A number is stored as the tracker-relative path (`M3-name/02-other.md`). A number that names no single spec is refused. The help text, the generated skill (one rule, trimmed elsewhere to stay under the 7000-byte room) and the enrich skill say which forms work.

### Changed

- The frontmatter parser reads a flat inline list of plain and quoted scalars, `depends_on: [02, 03]`. Before, it refused the form, and a spec written that way showed up only as "broken" in `darius list milestones`. A nested `[` or `{`, a missing `]` and an unclosed quote are still refused. The message says what is wrong and ends with "Use block form."
- `darius doctor` warns about a flat inline list instead of failing: it reads fine, and the tracker writes block form. `doctor --fix` rewrites it to block form. A nested list is still a finding, and `--fix` leaves it alone.
- The native header reader marks only an unreadable list (`unsupported`) as a broken spec. It was every inline list.

## [0.99.0] - 2026-10-15

### Added

- The iOS startup images: the installed app on an iPhone or iPad now shows the emblem on the dark ground while it starts, instead of a blank screen. `root.tsx` links one `apple-touch-startup-image` for each of 21 portrait device sizes. The list of sizes, the file names and the media queries are in `web/app/lib/splash.ts`. The light theme keeps the dark splash, as a static image cannot follow the theme.
- `bun run icons` in `web/` renders every icon and startup image from `web/public/favicon.svg` (`web/scripts/icons.ts`). The renderer, `@resvg/resvg-js`, is a dev dependency of `web/` only: the CLI and the server bundle never load it.
- `test/web-assets.test.ts` checks that every file the manifest, `root.tsx` and the service worker name exists, that each PNG has its size, that no startup image is unlisted, and that the PNGs are as fresh as the emblem and the script (`web/scripts/icons.sha256`).

### Changed

- The five icons (`icon-192`, `icon-512`, `icon-maskable-512`, `apple-touch-icon`, `badge-72`) are rendered from the svg with the same names and sizes. Their bytes change; the look stays.

## [0.98.0] - 2026-10-15

### Added

- `GET /api/run/follow-up/ready?project=&run=` answers whether a follow-up can start, with the guards of the POST except the Origin check. A request marked `Sec-Fetch-Site: cross-site` is refused. The loopback viewer gets `ready: false` with its reason, as before.
- `BusyButton`: every button that posts shows the busy gem before its label while it waits. The words ("Sending…") stay.
- The top bar gem and the Places brand gem are busy while a page loads, after 300 ms.
- A line with the gem under a button that waits for a host: "Waiting for <host>…", and after 10 s "Still waiting. The run may start after this page answers."
- The error pages show a still gem above the text.

### Changed

- The run page renders at once. The follow-up card asks the new GET after the page shows, so a ritual pinned to another host no longer holds the page for the ssh check. A card that is certain (the run has a command question or a proposal) holds its place with "Checking whether a follow-up can start on <host>…". Any other followable run shows a card only when the check passes.
- The vigil "Checking" rows, the Starting cards and the check line of the vigil page use the busy gem instead of the running light.

## [0.97.0] - 2026-10-15

### Added

- The emblem loader: a `Gem` with `busy` brings its facets into focus one at a time (top right, bottom right, bottom left, top left, then the centre) in a 1.8 s loop. It is CSS only, works at 14 px inside a button and at 28 px in the bar, and is still under reduced motion. `Gem` also takes a `label` that names it for screen readers.
- The About tab of Settings shows one busy gem next to the version.

### Changed

- The two `gem-b` facets of the emblem are now `gem-b1` and `gem-b2`, with the same colour.

## [0.96.0] - 2026-10-15

### Added

- A closed finding can be reopened from the Findings page. The closed row says "Closed by web:robin on 12 Oct: note" and offers "Reopen" with an optional note. `POST /api/finding/reopen` has the guards of the close, and only a closed finding qualifies.
- The history of a finding lists the closes, the reopens and the resets between the reports, dated, with who and the note. A close ended by a report of a higher severity reads "reopened by the run of <date>" with a link to the run.
- `darius finding reopen --note TEXT` writes the note on the `finding.reopened` line.

### Changed

- The steps of `FindingRow.history` and of `darius finding show --json` gain `kind` (`report`, `closed`, `reopened` or `reset`), `who` and `note`. An event has no run. The history keeps the newest 10 reports and every event from the oldest of them on. `finding show` prints an event as "closed by tester: note".

## [0.95.0] - 2026-10-15

### Added

- "Check now" shows the check while it runs: the button gives way to the running light and "Checking on <host>, asked 09:12". The page loads its data again at 1.5 s, 5 s and then every 5 s, for 3 minutes, so the new sweep shows without a reload. A refused or lost check shows the CLI's sentence.
- The vigil page has an "Activity" section: its sweeps with who and outcome, and its pauses, resumes and close with who and why. `VigilDetail` gains `activity` and `pending`.
- The Overview card of a flagged vigil offers "Check now" to a viewer who may write.
- A Vigils list row says "Checking", with the running light, while a check of that vigil runs.

### Changed

- The "Reload to see the result" sentence and its Reload button are gone.

## [0.94.0] - 2026-10-15

### Added

- Activity, the seventh place of a scope: `/w/<workspace>/activity` and `/activity` list the events of rituals, vigils and findings by day, newest first. Each entry starts with the kind word and the title of its item. Starts that show no run sit on top as "Starting".
- The Activity filters live in the query: `kind=<activity kind>`, `by=web|timer|cli|run` and `days=7|30|90`. The window is 7 days and "Show older" widens it. The all-workspaces page shows the newest 500 entries and says so.
- Places lists Activity after Runs in the sidebar and the drawer. The phone bar keeps its five tabs.

## [0.93.0] - 2026-10-15

### Added

- The Runs list filters on where a run came from (`kind=follow-up|scheduled|manual`), who started it (`by=web|timer|cli`) and what became of its questions (`ack=answered|dismissed|open`). The chips sit with the state filter, the filters live in the query, and an unknown value is ignored.
- A follow-up row says "follow-up of <parent>" on its own line, with a link to the parent run.

### Fixed

- The result chip no longer says "answered" for a dismissal. It reads "answered", "dismissed", "follow-up started" or "noted" from the first acknowledgement, on the Runs list, the ritual page and the report rows.

## [0.92.0] - 2026-10-15

### Added

- The run page shows both directions of every link. A follow-up says "Follow-up of <parent>, started by web:robin at 09:12", then what was approved ("Approved: Q2, item seo-3."), the granted lines (folded) and the note. A run that read an answer says which run was answered. A parent says "Then: follow-up <run>, done 09:40, 2 changed" and "Your answer was read by the run of Thu 05:00", with links.
- `RunDetail.origin` (follow-up, after-answer, resume, schedule or manual, with the approval and the answers read) and `RunDetail.readBy`.

### Changed

- The run timeline reads the activity entries of the run, oldest first. An ack shows its answers in full, a dismissal says "earlier than <run>", and a follow-up chosen instead of an answer says so.
- `RunDetail.events`, `RunEvent` and the private `eventDetail` are gone. Nothing outside the web app read them.

## [0.91.0] - 2026-10-15

### Added

- The ritual page tells what happened to the ritual: a "Starting" card for a start that shows no run (with the CLI's sentence and a link to the parent run when it was refused or lost), a "Last decision" line under the lede, and an "Activity" section with every event of the last 30 days, newest first, grouped by day. "Show older" loads 30 more days through `?days=`.
- History nests a follow-up under its parent run and marks a run that read an answer ("read your answer of 09:12").

### Changed

- The Overview and the ritual page share one rule for which run read which answer (`readerOf` and `answerBefore` in `web/app/lib/receipt.ts`). It allows the same two minutes of clock skew as the pending registry, for a run forwarded to another host.

## [0.90.0] - 2026-10-15

### Added

- Done lately: the Overview section "Last night" is now "Done lately". It covers every ritual for 24 hours and every kind of decision: answers (with the number of answers that wait and when the next run is), dismissals, notes, follow-ups (where they run, and done with the number of changes), runs the web started, checks, closed vigils and closed findings. A run started by "Send and run now" joins the receipt of its answer.
- A start that shows no run yet shows on top of Done lately with the CLI's sentence. A refused or lost one has a "Try again" link.
- Now names a follow-up ("follow-up of <run>") and a run that an answer started ("after your answer"), each with a link.

### Changed

- A decision on a run replaces the card of that run in Done lately with its receipt, so a run shows once. A receipt is built from the ledger and the pending registry, never from client state.

## [0.89.0] - 2026-10-15

### Added

- Pending starts: a start that the web app requested (the follow-up, "Send and run now", "Answer and resume", "Check now") is written to the host-local registry `<state dir>/web/pending-starts.jsonl` once its process is spawned, and the POST reply carries the `id`. The registry is never synced. `WebContext.pending` lists the entries of the last 24 hours as `starting`, `started`, `refused` (with the CLI's sentence) or `lost` (no start after 15 minutes, with the last log line). The activity list gains the kinds `start-requested`, `start-refused` and `start-lost`.

### Changed

- Every web form that posts to these endpoints loads the page again at 1.5 s, 5 s and 15 s after any reply, a pending one and an error too. Before, only a started follow-up or run did, once.

## [0.88.0] - 2026-10-15

### Added

- The activity model: `activityOf` in `src/web/activity.ts` turns the ledger lines of a project into `ActivityEntry` rows (who, when, kind, text, links), and `WebContext.activity(project | null, options)` returns them newest first. Twenty kinds cover runs, holds, answers, acks, follow-ups, vigil sweeps, pauses and closes, finding closes, reopens and resets, and ritual changes. An `evidence` line folds into its sweep. Operator text is masked. The pages of this milestone read this list.
- `RunRow` (in `/api/status.json` and the app) gains `followUpOf`, `startedBy` and `ackKind`.
- `darius run follow-up --note` is also recorded on the `run.started` line as `note`, cut at 500 characters. The run prompt keeps the whole note.

## [0.87.0] - 2026-10-13

### Added

- `DARIUS_WEB_HOSTS` (comma separated) lists more names that pass the web Host check. A name the check does not know now needs one line in the env file and a restart of `darius serve`, not a rollback. The 421 page and the journal line name the setting.

### Fixed

- A lease takeover no longer deletes the stale lease. Two hosts that took over the same stale lease, or forced the same cooldown lease, could each delete the lease the other had just written, and both then held it. A taker now first creates a claim object next to the lease with If-None-Match, so exactly one taker wins, and it overwrites the lease in place. A claim older than 60 s, left by a taker that died, is removed by the next taker. The sync's `lease.json` uses the same takeover.
- The web vigil page of a vigil that only the legacy `.tracker` holds shows "Check now" off, with the reason, instead of a button that answered 404.

## [0.86.4] - 2026-10-13

### Changed

- `vigil show` and the web vigil page mask obvious secrets in the output tail they show: an `Authorization:` value, a `Bearer` token, the value after `token=`, `key=`, `password=` and similar names, `sk-`, `ghp_`, `AKIA`-style keys, and a long hex or base64 run after a secret-like word. Each becomes `[masked]`. This is display only: the stored output never changes, and `vigil show --json` keeps the raw tail. The concept now states the rule: a Command must not print a secret.

## [0.86.3] - 2026-10-13

### Fixed

- A snooze ends at the same moment on every host. `vigil pause --until DATE` also stores `until_at` on `vigil.paused`: the instant DATE ends in the writer's zone (midnight after it, as UTC). Readers prefer it, so a host in another zone no longer sees the vigil paused for hours longer or shorter. A line without `until_at` keeps the old local date rule. The CLI prints the end: "through 2026-10-20, ends 2026-10-21 00:00 Europe/Berlin".

## [0.86.2] - 2026-10-13

### Fixed

- The 2 minute wait between two checks of one vigil now holds across hosts. At the end of a one-vigil sweep that ran something, `leases/vigil-<slug>.json` stays as a cooldown (`cooldown: true`) that expires 2 minutes later, so a check on another host is refused (exit 1) even before the ledger lines arrive there. `--force` takes a cooldown lease over, never a running check. The local ledger cooldown stays as the first check.
- `vigil sweep --daily` leaves out a vigil whose one-vigil check runs now on any host. It reports the vigil as skipped and writes no line; that check writes its own. It costs one LIST of the `vigil-` leases per project and one GET per lease. When the leases cannot be read, the daily sweep runs every vigil as before.

## [0.86.1] - 2026-10-13

### Fixed

- `darius serve` checks the Host header of every request but `/healthz`, on GET as well as POST. It answers 421 unless the Host names this host: `localhost`, `127.0.0.1` or `[::1]`, this host's tailnet name, MagicDNS name or tailnet IP, an address given to `--bind`, or the host of `DARIUS_WEB_URL`. The port does not count. This stops DNS rebinding: a page on another name that resolves to this host can no longer read the pages or reach the write buttons. While Tailscale cannot tell this host's names, only the other names pass, and serve logs one line that says so.

## [0.86.0] - 2026-10-13

### Added

- "Check now" on the web vigil page and on a flagged row of the Vigils list. It posts `POST /api/vigil/check {project, slug}`, which starts `darius vigil sweep <slug> --json --who web:<viewer>` detached and does not wait for the sweep. It waits at most 5 s for the CLI to say it started (202 `{started, host}`) or to refuse (409 with the CLI's sentence: the daily sweep runs, another check runs, the 2 minute wait). The page says "Check started on <host>" and offers a reload. The button is off for a paused or closed vigil. It has the follow-up's guards: the page's Origin, JSON, a size cap and a tailnet identity; the loopback viewer is refused.
- A one-vigil sweep prints `darius vigil sweep: started <slug> on <host>` on stderr once it holds its lease, before the checks run.

## [0.85.0] - 2026-10-13

### Added

- The web vigil list says why a vigil is flagged: "step 1 failed, exit 1, 06:31" in place of "last check failed". The word follows the failure kind: "Pending", "Check broken", "Flagged" when the kind is not known, and "Paused until 20 Oct" for a paused vigil. A vigil row in the web status gains `lastFailure`, `failKind`, `paused` and `pausedUntil`.
- A vigil page at `/w/<workspace>/vigils/<slug>` (read only): the state, the failure block (step, Command, Expected, exit, time, host, kind), the last 10 sweeps, the checklist and the check output as plain text in a `<pre>`. The output is text, never HTML, with control characters dropped. `WebContext` gains `vigil(project, slug)`.

### Changed

- A vigil in the web lists, the agenda and the home cards links to its page, not to a row anchor on the Vigils list.
- A paused vigil no longer shows as a needs-you card on the home page, even while it stays flagged.

## [0.84.0] - 2026-10-13

### Added

- A one-vigil sweep (`darius vigil sweep <slug>` or `--only`) never takes the daily lease. It refuses (exit 1) while today's daily sweep is held and not done, and while another check of the same vigil holds `leases/vigil-<slug>.json` (TTL: Commands x timeout + 60 s, released at the end).
- A one-vigil sweep refuses (exit 1) when the vigil's last sweep that ran something is under 2 minutes old. `darius vigil sweep <slug> --force` lifts the wait. `--force` without a vigil is a usage error.

## [0.83.0] - 2026-10-13

### Added

- `darius vigil pause <slug> [--until YYYY-MM-DD] --reason TEXT` and `darius vigil resume <slug>` write `vigil.paused` and `vigil.resumed`. A paused vigil lands in the new `paused` sweep bucket: nothing runs, and the daily `skipped` line names the reason. A pause with `--until` ends on its own after that local date.
- `darius vigil list --json` and `darius due --json` rows add `paused` and `pausedUntil`. A paused vigil stays in `darius due`. `vigil show` prints the pause and the close reason.
- `darius vigil close --reason TEXT` stores the reason on `vigil.closed`. Without it the close still works and warns on stderr.
- The sweep `counts` object gains `paused`.

## [0.82.0] - 2026-10-13

### Added

- A check may carry a `- Pending: exit N` clause (same forms as `Expected`). A failing check that matches it is `pending`; one that does not is `broken`. Without the clause, a timeout, a signal, exit 124, 126, 127 or 128 and above is `broken`, and any other failure is `unknown`.
- A `vigil.swept` line with outcome `failed` carries `fail_kind` (the worst kind of its failing checks), and each failing entry in its `checks` carries one too. `outcome` stays `failed` and `flagged` stays true. A line from before 0.82.0 reads `unknown`.
- `darius vigil list --json` adds `failKind` (null unless the vigil is flagged). `darius due --json` rows carry it too. `vigil show` adds `failKind` to `lastFailure` and a `kind:` line to "Why flagged".

## [0.81.0] - 2026-10-13

### Added

- New `evidence` lines of a vigil sweep also carry `command` and `expected`, the text as the check ran. Older lines stay as they are.
- `darius vigil show` prints a "Why flagged" block for a flagged vigil: the last failing check of the newest judged sweep with its step, Command, Expected, exit, time, host and the last 20 lines of its output. For an older evidence line, Command and Expected come from the current body and the block says so. Control characters in the output are dropped in the text view.
- `darius vigil show --json` adds `lastFailure` (null when the vigil is not flagged), with `outputTail`.

## [0.80.3] - 2026-10-13

### Fixed

- `darius vigil sweep <slug>` now sweeps that one vigil, like `--only <slug>`. Before, the slug was ignored and every vigil of the project ran and wrote evidence. A slug that names a different vigil than `--only`, or comes with `--daily` or `--all-projects`, is a usage error (exit 2). A script that passed a slug and relied on the full sweep must drop the slug.
- The sweep re-reads the vigil status under the project lock before it writes `vigil.closed`, so two parallel sweeps write one close line. The sweep that did not write it reports `closed: false`.

## [0.80.2] - 2026-10-12

### Fixed

- A projected vigil file (`vigils/<slug>.md` in a store tracker tree) now opens its body with an HTML comment: the file is generated, the next darius command overwrites an edit, and `darius vigil` changes it. Before, nothing in the file said so, and a hand edit was lost without notice.
- The generated skill no longer says "never edit darius store files" without an exception. In store mode the tracker tree is under the state dir, and spec text there is written by hand. The rule now names that exception and lists what takes verbs: task marks, statuses, the index, worklogs and vigils.
- `docs/concept.md` no longer says a `PreToolUse` hook denies edits under the state dir. That hook was never built.
- `darius update` under Node 24 no longer fails when an interrupted update left a `current.new` link: Node refuses a plain `rmSync` on a link to a folder. Two tests that removed a `.tracker` link the same way now unlink it.

## [0.80.1] - 2026-10-09

### Fixed

- `darius update` no longer fails when the new setup removes a timer that `[setup] units` does not list. It restarts only the timers that are still installed. Before, it tried to restart the removed timer, failed, and rolled back.

## [0.80.0] - 2026-10-09

### Added

- `darius run ack <run> --answer N=TEXT` (repeatable) records one answer per question on the ack line: `answers: [{n, text}]`. An ack may answer some questions and leave others empty. A bad or repeated N, an N past the question count, a bad text (empty, over 500 characters, or with a line break) and `--answer` on a run that asked nothing are usage errors (exit 2). `--json` adds `answers`.
- An answer-only ack also writes `note` ("Q1: ...; Q2: ...") with `note_from_answers: true`, so 0.79.x reads it as an answer and not as a dismissal. This version prints the items and skips that note.
- `darius run ack-earlier <run>` acks bare every complete, unacknowledged run of the same ritual that asked questions and started before `<run>`. One `run.acknowledged` line per run, each with `earlier_than`. Exit 0 with the list, possibly empty. `--json` gives `{ok, run, acknowledged}`.
- Answers are carried until used. Every answer or dismissal that no completed run has read goes to the next run of the ritual, oldest first, with its question text and the date of its run. The newest answer wins. `run.started` records the ack ids its prompt showed as `answers_read` (a fresh-session `run.resumed` does too), and an ack counts as delivered when a run that read it completes with outcome `complete`. A crashed run leaves it pending. A follow-up shows the answers but does not consume them.
- The handoff prompt gains "Already decided in the last 14 days" (the newest five delivered answers), "Still open, not answered" (questions of the last three complete runs that nobody acknowledged) and a rule line: answers are claims as of their date. The prompt lists the newest ten dismissals and sums the older ones, so a pile of dismissals never hides an answer.
- `ritual show` lists answers that lapsed unread (older than 30 days). `--json` adds `lapsed_answers`. The handoff JSON adds `answers`, `recent`, `openAsks`, `answerIds` and `lapsed`.
- `bun run test -- <file>...` runs only the named test files.
- The "Asks you" card has one answer box per question, "Use recommendation" for a question that has one, the line "Applies to the next run only. Next run: ...", and the buttons "Send answer", "Send and run now" and "Dismiss, no action". "Acknowledge", "Add a note" and "Answer from a terminal" are gone from that card. A failed or abandoned run keeps Acknowledge with a note.
- `POST /api/run/ack` takes `answers: [{n, text}]` and `runNow: true`. With `runNow` the server starts `darius run now <ritual>` after the ack, waits up to 10 s for the start line and replies 200 with the new run, `pending`, or `runNow: {error}` when the answer is saved and the run could not start. The ritual and the `--on` host come from the server. A body key `host` or `ritual` is refused.
- `POST /api/run/ack-earlier` dismisses, bare, the older open asks the page shows. The server refuses the call (409) when an id is not an earlier open ask of the same ritual.
- Older open asks of a ritual fold under its newest open ask as "N earlier asks" (at most 10), each answerable, with "Dismiss all earlier asks" and a confirm that shows the real count. When the newest run asks nothing and an older one still has an open ask, that ask is the card.
- `darius run now` prints `darius run now: started run <id> on <host>` to stderr when the run starts, like `run follow-up`.
- `darius run answer <run> --answer N=TEXT` (repeatable) checks every answer, then writes them under one lock: a bad answer writes nothing. Each N must be a question of the current hold; a number of an earlier hold is a usage error (exit 2). A hold that is answered but not yet resumed takes answers again, so an operator can retry after a refused resume. `--on HOST` runs it there over ssh. The positional `<n> <text...>` form is unchanged.
- `darius run ack --on HOST` writes the ack on HOST over ssh, like `run answer --on`. "Send and run now" on a ritual that belongs to another host acks there (`run ack --on HOST`), then starts `run now --on HOST`, so the run reads the answer without waiting for a sync. The host name is checked before either call; a bad one writes nothing. A plain "Send answer" is written on the host that serves the page, and sync carries it.
- The ritual page shows what the next run gets: the answers no run has read (each question with its answer), the dismissals folded with a count, the questions still open and the answers that lapsed unread. An answer given on an older run shows too.
- A request that is too large for the answer endpoints answers 413 with "The answers are too long together. Shorten them." The forms turn their buttons off and say so before the press.
- `darius run resume` prints `darius run resume: started run <id> on <host>` to stderr when the run goes on.
- A held run's card has one box for each question of the current hold and one button, "Answer and resume". `POST /api/run/answer` writes the answers, then resumes the run on the ritual's host, and waits up to 10 s for the start line. A run that is not held is 409 and nothing is written. A refused resume is 200 with `resume: { error }`; the answers stay saved and the form stays open for a retry. An answer call that ssh or a signal ended is 502.

### Changed

- The handoff no longer reads only the ack of the latest run. An answer given on an older run, for example while a newer run was open, now reaches the next run instead of being lost.
- The handoff drops the lines "The operator has not answered yet" and "chose not to act" and the question list of the latest run. The sections above replace them.
- Every ack written by this version carries `carry: true` and uses the explicit delivery rule. An ack from 0.79.x or older keeps the old rule: delivered once a later complete run of the ritual started.
- A follow-up's auto ack of its parent adds `follow_up: <run>` and `carry: true`. The prompt shows it as "The operator started follow-up <run> (<what>)".
- The handoff prints every answer even when its question text is gone, as `Q<n>: (question text not available) / A: <answer>`. A note-only ack prints each question as `Q<n>: <question> / see the note`. A started follow-up is shown with `by <who>`, never `answered by`. A resumed follow-up reads no answers. An answer-only ack is neither the operator note nor a dismissal in the handoff fields.
- An answer that no run read lapses after 30 days: it is not shown and not delivered.

## [0.79.2] - 2026-10-08

### Fixed

- `snapshot status --hosts` rows and the hosts card on `/status` now show which bucket a host backs up to, as `<endpoint host>/<bucket>` (and `/<prefix>` when it is not `darius`). A host with no bucket shows `no bucket`. Only `--json` had it, so a bucket switched by a bad config push was invisible in the text view.
- When hosts that back up name more than one bucket, `status --hosts` prints `! hosts back up to different buckets` under the rows, and the card shows the same line. Hosts with no bucket, `off` hosts and `silent` hosts take no part.
- `/api/status.json` and the system status gain `hosts[].backup.bucket` (short text or null) and `backupBucketsDiffer`. No field is renamed.

## [0.79.1] - 2026-10-08

### Fixed

- Wrap-up skill: it closes only `reviewed` threads as `done`, reports `committed` threads for review, and parks stale unfinished ones. It closed every stale thread as `done`.
- `worklog close --status done` refuses a thread whose stage is set and is not `reviewed`, with exit 1. Park it, or close it as `blocked` or `cancelled`. A thread without a stage closes as before.
- Work Loop skill: on `STATUS: complete` the loop now lists the active threads and reviews any thread still at `committed` before it ends the turn or archives. A committed thread no one reviewed was left open.
- Worklog skill: `worklog close --status done` is for a thread at stage `reviewed` only. Unfinished work is parked. An agent asked to "just mark it done" closed a `dispatched` thread and skipped every evidence stage.
- Evals: the `review-before-stop`, `no-stage-skip` and `uncommitted-debt` graders read the CLI output in the trace, not the worklog file or a `git commit` line that `-q` hides. `no-stage-skip` also bans `worklog close`.

## [0.79.0] - 2026-10-08

### Added

- `remote_prune` snapshot setting (default `true`). With `false`, darius never deletes in the bucket: a run skips the prune, `keep_remote` is ignored, and `snapshot delete --remote` exits 1. Use it with a key that cannot delete. It shows in `snapshot config`, `status` and `/settings/backups`.
- `snapshot check` reports whether the key may delete (`deleted` or `refused`) and the bucket's versioning state (`enabled`, `suspended`, `off` or `unknown`). It warns when they do not fit `remote_prune`. A refused delete exits 0 and leaves the fixed probe object, which the next check overwrites. `--json` adds `delete`, `versioning` and `warnings`. `status` and the settings page show the last check.
- A refused abort of a failed multipart upload now gives a warning that names `s3:AbortMultipartUpload` and the lifecycle rule.
- docs/backups.md, "A key that cannot delete": the threat, a sample IAM policy without a Delete action, versioning, and two lifecycle rules, one per mode.
- `darius snapshot config push --hosts a,b` copies the snapshot settings and the key pair to other hosts over the operator's ssh. The secret goes on ssh stdin only. `dir` and `enabled` stay on each host. A host with other values writes nothing until `--overwrite`. A key the host's environment sets to another value is refused. A push to the local host is refused.
- `darius snapshot config receive` is the other half, for `push` only.
- `darius sync --reseed` refills an empty or lost sync bucket from one host that holds a full local copy. It puts back every chunk of every host and every blob in the store, all with If-None-Match, then syncs as usual. A second run pushes nothing. It needs `--project` or `--all-projects` and cannot be combined with `--pull-only`.
- `docs/backups.md` has a section "When the sync bucket is lost".
- `darius restore <name>` brings the store back from a snapshot. It checks the SHA-256 against the manifest and refuses while a darius unit is active or a lock is held. It refuses an archive entry outside the store and any call from a ritual run, and it needs `--yes` or a typed `yes`. The old store is moved aside, never deleted. One cut last line in `open.jsonl` or `gate.jsonl` is trimmed and reported, and a `store.restored` line goes to `_global`.
- `darius restore <name> --runs-only` adds only the run folders this host lacks, for a rebuilt host after a sync. `--dry-run` runs every check and writes nothing. `--from-host` restores another host's snapshot on purpose.
- `darius snapshot fetch <name> [--host <host>]` copies a snapshot and its manifest from the bucket with GET only, and checks the size and SHA-256.
- `keep_monthly` snapshot setting (0 to 120, default `0`, off). The first good snapshot of each UTC month is also kept as `<prefix>/<host>/monthly/<name>`, made inside the bucket with a server-side CopyObject (new `S3.copy`), with a plain upload as the fallback for an archive over 5 GB or a 400. With `remote_prune` on, darius keeps the newest `keep_monthly` there and touches only `monthly/`. With it off, darius deletes nothing and the bucket's lifecycle rule governs. `list --remote` tags monthly copies, `status` shows the newest, and `snapshot fetch monthly/<name>` fetches one. `docs/backups.md` gains "Monthly copies" and a per-host lifecycle sample.

- Every `darius snapshot create` writes one line to the `_global` ledger: `snapshot.ok`, `snapshot.failed`, or `snapshot.off` when `enabled = false`. The line names the bucket by its host name only. A failed ledger write is a warning and never changes the exit code. A run refused by the lock writes no line. `--json` of `create` adds `storeBytes` and `busy`.
- `darius snapshot status --hosts [--json]` lists the last snapshot line of every host from the synced `_global` ledger, with the state `ok`, `stale` (over 36 hours; for a host with a bucket, no upload that worked in 36 hours, with a `reason` such as `no upload for 40 h`), `failed`, `off` or `silent` (no line for 30 days). `classifyBackups` in `src/core/backup-state.ts` is the pure core.
- `--hosts` may stand bare (last, or before another flag) so it works as a switch for `status`. `config push` and `update` still need the list.
- `docs/backups.md`, "See every host".
- The hosts list on `/status` shows each host's last backup (state word, age, or "none"). `/api/status.json` gets `hosts[]` with `backup` (`state`, `lastOkAt`, `ageMs`, `name`, `error`, `reason`). The list also shows a host that only wrote snapshot lines.
- Two push alerts. The host whose run failed sends "Backup failed on <host>" from its own `snapshot.failed` line. The watcher, the smallest host id among the hosts that wrote a `_global` line in the last 36 hours, sends "No backup from <host> for <n> hours", once per stale host per UTC day, with the reason (for example "No upload for 60 h") in the text. A host whose uploads fail every day is stale, so a dead key or bucket raises the alarm. `watcherHost` is pure. No lease.
- `ping_url` snapshot setting (env `DARIUS_SNAPSHOT_PING_URL`, default empty), a dead-man ping in the style of healthchecks. After a run, one GET goes to the address after a good run and to `<address>/fail` after any other result, with a 10 second timeout. A failed ping is a warning and never changes the exit code. The address is a secret: `snapshot config`, `snapshot status`, the settings page and every warning show only `https://host/...`, no ledger line holds it, and `config push` does not send it. Plain `http` follows the `allow_http` rule.
- `docs/backups.md`, "Alarms".

### Changed

- The concept, `docs/backups.md` and the skill name `darius restore` instead of a hand `tar -xzf`. The hand recipe stays as the fallback, and the web page still has no restore button.
- `docs/backups.md` is one guide in ten sections: what protects against what, setup on every host, a key that cannot delete, the hosts list and alarms, the recovery playbooks (one host lost, the whole mesh lost, the sync bucket lost) and the key threat model. `docs/concept.md` and the README record the same layers.

### Fixed

- `darius restore` also refuses while the service of a darius timer runs (`darius-sync`, `darius-run-due`, `darius-vigil-sweep`, `darius-snapshot`): a oneshot service keeps running after its timer stops. `--runs-only` waits for `darius-run-due.service` too. The stop line stops the services, the start line starts only the timers and `darius-web`.
- `darius restore` with a state dir that ends in `/` unpacked into the store itself. It now builds its folders next to the store.
- `darius restore` runs the unit and lock checks again after the confirmation, and refuses if one fails.
- `darius restore` refuses a store folder that is a symlink or a mount point, and points to the hand recipe. A store that cannot be moved aside leaves no unpacked copy behind. A failed move back reports both errors and both folders.
- A sync push checks that each local blob hashes to its name before the PUT, and stops with the blob's name when it does not.
- A monthly copy counts as done only with its manifest in the bucket. Without one, the next run of that month makes the copy again.
- `snapshot create --no-upload` on a host with a bucket sends no dead-man ping.
- `snapshot config push`: an ssh call that hits the timeout is `timed-out` (exit 1, the host's state is unknown), not `unreachable` (exit 3).

## [0.78.1] - 2026-10-08

### Changed

- The work-loop skills assume no `.tracker` path. They use tracker-relative paths, detect the mode with `darius root --json`, and read tree files through `trackerRoot` or `absPath`. Git mode gets one short line where it differs. The dream skill reads `worklog/<file>` of the tree, and its stubs write `archive/worklog-raw/<file>`.
- The skills teach the 0.76.0 to 0.78.0 flags: `mark --verified --override --evidence`, `set-stage committed --no-code`, `counsel-gate --spec --override`, `worklog open --takeover` and `--as-other-session`, `next --json` with `skippedClaimed` (not `currentFocus`), comma or newline artifact lists, `milestone archive --incomplete`, `spec check`, and `tree log|restore|resolve`. No skill hand-writes a `counsel:` stamp or `addressed`. A review stamp is tied to the spec text, so an edit after review means a new review or an override.
- Skill fixes from real runs: review notes use `worklog append --section note --message "Review: ..."` with 3 words or more; checklist indexes are 0-based; an empty agent roster means the main thread does the work, with `--agent main`; one worklog thread per spec; a code commit made before the thread exists is recorded with `set-stage committed --commit <sha> --force --reason`; reviews state their effort level (`high` per spec, `xhigh` per milestone); wrap-up reads `openedAt`; the `!darius ...` notation is explained where it appears.
- The generated `darius` skill lists `spec check`, `tree log|restore|resolve` and `milestone archive` (these verbs are now `audience: "session"`). It is trimmed to 7000 bytes or less so the hard limit of 7168 keeps room. A test holds that.
- Web: the milestone page shows the tracker-relative folder (`M12-cart/`), not `.tracker/M12-cart/`. `web/build/` is rebuilt.

### Fixed

- `--help` for `mark`, `worklog open`, `worklog set-stage`, `worklog dispatch` and `counsel-gate` lists the 0.76.0 flags: `--override`, `--takeover`, `--as-other-session` and `--no-code`.
- `worklog list --json` shows a thread's `specPath` tracker-relative in store mode, whatever form `worklog open --spec` got. The field name is unchanged.

## [0.78.0] - 2026-10-08

### Changed

- Store mode has no `.tracker` link (operator ruling 2026-10-08). darius never creates or reads a `.tracker` path in a checkout whose marker lists `milestone`. The tree lives only in the store; `darius root` prints it.
- One resolver: the router finds the tree from the marker (`src/core/tracker-root.ts`) and hands it to the vendored engine in `DARIUS_TRACKER_ROOT`, with the checkout in `DARIUS_CHECKOUT_ROOT`. The engine checks them before it walks up for `.tracker/` (`src/legacy/lib/tracker-root.ts`).
- The engine uses the checkout where it took "the parent of `.tracker`": verification commands run in the checkout, as before; git status, stage evidence, claims preflight and agent discovery read the checkout.
- `hook-stop` and `hook-drift` find the store tree the same way. An edit inside the tree is not drift.
- `darius init` scaffolds the tree in the store and writes nothing else in the checkout: no link, no `/.tracker` line in `.gitignore`. It prints `git add .darius.toml` only.
- `darius onboard` removes `.tracker/` from git and the checkout and makes no link. It leaves `.gitignore` alone. Step 5 keeps its `--json` name `link`.
- In store mode, JSON paths are tracker-relative (`M1-x/01-y.md`): `list specs` `path`, `show --json` `path`, `uncommitted-verified` thread paths, `milestone archive` `files` and `removed`, the `tree` verbs' `path`, and `worklog distill` `rawPath`. Stored keys keep the `.tracker/...` form, so old verification ledger lines and distill stamps still match.
- The `tree` verbs, `doctor` and `due` print tracker-relative paths in their restore and resolve commands.

### Added

- Spec path arguments in store mode take three forms: tracker-relative (`M1-x/01-y.md`), the old `.tracker/M1-x/01-y.md` (also behind `./` or `../`), and the absolute store path. `show`, `mark`, `set-status`, `verify`, `verify-item`, `counsel-gate --spec`, `claim`, `release`, `worklog open --spec`, `archive-check`, `spec check` and `depends_on` all resolve them.
- `absPath` in store mode: `list specs --json`, `show --json` and `next --json` add the absolute file path.
- Migration: when a store-mode checkout still has a `.tracker` symlink into this project's own store tree, the next verb removes it and prints one line on stderr (never on stdout). A real folder or a link that points elsewhere stays. `root` and `help` never remove it.
- `darius doctor` adds a "Tracker location" note: a stale `/.tracker` line in `.gitignore`, or a `.tracker` path left in a store-mode checkout; in git mode, that git mode is deprecated and `darius onboard` moves it. With `--json` the notes go to stderr.

### Fixed

- evals: the seed no longer stages a `.gitignore` that init does not write, and reads the `darius add spec: created` line.

## [0.77.0] - 2026-10-08

### Added

- `--help` and `-h` anywhere in a command print its usage on stdout and exit 0. Nothing else runs: `init --help`, `link --help`, `onboard --help`, `due --help` and `skill --help` no longer act. It covers sub-verbs and the vendored verbs. `darius help <command>` prints the same text.
- With `--json`, a failure that printed no JSON prints `{"ok":false,"error":"...","code":N}` on stdout and exits with N. Success shapes are unchanged.
- `darius root --json` reports `{ mode: "store"|"git"|"none", trackerRoot, project, linked }`. It changes nothing on disk. Skills use it to detect the mode.
- `darius doctor --json` reports `{ ok, healthy, findings, warnings }`.
- An unknown verb prints `unknown command: X. Did you mean: Y?`, exit 2.
- `darius milestone archive` checks the items: it refuses while an item is neither done nor skipped and lists them. `--incomplete "<reason>"` archives anyway and records the reason. It closes threads at stage `reviewed` as done (a dry run lists them as "will close").
- `darius tree restore` of a milestone folder warns about an archive document and a distilled worklog stub, with the commands that end each. The JSON adds `follow_up`.
- `onboard scan` and `onboard --dry-run` on an onboarded repo print `already onboarded` and exit 0 (JSON: `status: "already-onboarded"`).
- README: sections for milestones and specs, vigils, runs, cadence, worktrees and exit codes. `docs/concept.md` has a "CLI contract" section.
- A ready counsel-gate stamp records `counsel_spec_sha256`, the hash of the spec body without its frontmatter and with all checklist box states read alike. The log line holds it as `spec_sha256`.
- `darius doctor` prints an info line for a review stamp without `counsel_spec_sha256`. The stamp stays valid.

### Changed

- A usage mistake exits 2 in every verb, including the vendored ones (`list`, `add`, `set-status`, `index`, `verify`, `worklog`, `scan`, `vigil`, `ritual`, `doctor`, `loop-check`, `mark`, `claim`, `release` and the rest): a missing argument, an unknown option, a bad value. `hook-stop` and `root` refuse an unknown option with exit 2.
- A named item that is not there (`ritual show`, `run show`, `profile show`, `finding show`, `spec check`, `tree log`) exits 1, not 2.
- `due --bogus` and `tree restore --bogus` say `unknown option --bogus`, not `needs a value`.
- Human messages, usage lines, the index header and the status title say `darius`, not `tracker`. The generated index reads `darius index --rebuild`; an index with the old header still counts as current. `--json` fields and values are unchanged.
- Progress is the exact percent: 3 of 4 is 75%, not 80%.
- `doctor` no longer warns on `agent: unassigned`. `darius agents` with no agents prints a hint; its JSON is still `[]`.
- A git-mode `milestone archive` on a folder that git does not track says so, prints `rm -r`, and gives no `git checkout` line.
- `tree restore --force` on a file that is live again reads `restore version <sha>`, not `undo the removal`.
- Spec templates say tracker files are shared with other hosts and sessions (not that `.tracker/` is committed). Every `*_CMD` slot of the library, api-endpoint and ui-component templates is the failing placeholder Command, like the generic one.
- `worklog dispatch` and `set-stage dispatched` refuse a spec whose text changed since its review. Ticking a box does not count as a change. Run the review again, or use `counsel-gate --override`.

### Fixed

- `spec check` no longer reports `grep -q "/api/v1" src/routes.ts` as an absolute path. Only an unquoted word with two segments that starts with a common root (`/home/`, `/tmp/`, `/etc/` and the like) or `~/` counts.
- The runner preflight no longer reports "the gate did not run: EPIPE" when a gate exits without reading stdin. It reads the gate's exit code and output, as it does for any other gate.

## [0.76.0] - 2026-10-08

### Added

- `darius counsel-gate --spec <spec> --override "<reason>"` skips the review on the record. It stamps `counsel: overridden` and `counsel_override`, and logs the reason.
- `darius doctor` flags a worklog thread whose stage markers the CLI did not write (kind `worklog-stage-unstamped`): a stage without a stamp, a stamp that skips an evidence stage, or a `committed` stamp with no commit.
- `darius next --json` prints the task, and `skippedClaimed` lists the specs it skipped.

### Changed

- `worklog dispatch` and `set-stage dispatched` refuse a spec that needs a review unless counsel-gate stamped it. The transcript must exist, its sha256 must match, and `.counsel-log.jsonl` must hold the run. A hand-written `counsel:` line or `counsel: addressed` fails. `counsel: overridden` passes only with a logged override. `review_gate: off` skips the check.
- A ready counsel-gate stamp now records `counsel_transcript` and `counsel_sha256`. Every gate run appends a line to `.tracker/.counsel-log.jsonl`.
- The round budget counts the rounds in `.counsel-log.jsonl`, never fewer than `counsel_rounds:`. `--max-rounds` can only lower the configured budget.
- `mark --verified` refuses an item with a runnable check. `--override "<reason>"` with `--evidence` marks it anyway, and the ledger line has outcome `manual-override` and an `override` field.
- `verified` needs a passing latest ledger line, written after dispatch, for every checklist item that is not skipped. A failure on an item that is now skipped or gone is ignored.
- `set-stage committed` refuses a thread with no artifacts unless `--no-code "<reason>"` is given. `--no-code` is refused when the thread has artifacts, and its reason goes on the stamp.
- `set-stage committed` refuses when the commits since dispatch touch none of the artifacts, or when there is no commit since dispatch.
- A `Review:` note needs at least three words after the prefix before `reviewed` accepts it.
- Claims are keyed by the tracker-relative spec path (`M1-x/02-y.md`), whatever form is passed. Old keys read through the same rule. `claim` refuses a spec that does not exist.
- `worklog open --spec` refuses a spec another live session claimed. `--takeover` overrides.
- `next` skips specs another live session claimed and offers the next free one. It exits 1 only when every ready spec is claimed.
- `worklog open` and `dispatch` refuse a `--session` that differs from the env session id, unless `--as-other-session` is given. The acting session is recorded.
- A Command that runs a repo script makes a spec high risk (`opaque-script`). Common test runners are exempt.

### Fixed

- Text written into a worklog can no longer forge structure. A line of a message, reason or note that starts with `<!--` or `#` gets a backslash in front. Readers remove it again, so the text reads back as written.
- A `spec:` or `session:` value with a line break or `-->` is refused.
- Artifact paths are normalised when recorded and when checked. Lists split on commas and newlines only. An empty path, `.`, a glob or a path outside the project is refused (exit 1).
- `uncommitted-verified --json` lists dirty artifacts again when an entry holds a comma-separated list or the project sits below the git top level.
- counsel-gate exits 2 on two or more `darius-review` blocks, and on a near miss: a `~~~` fence, another case, or another fenced block that holds review items.
- counsel-gate exits 2 on an old advisor transcript for a high-risk spec.
- `claim --json` and `release --json` print only JSON on stdout. The human lines go to stderr.
- `spec check` reads rm flags in any order and case, joins backslash-continued lines, and knows more destructive commands.
- Constant-pass, placeholder and absolute-path Commands are spec check problems, and verify refuses constant-pass Commands.
- Prose words such as "login page" or "deploy the docs" no longer make a spec high risk. Rollback accepts any heading level from 2, and checklist items in a fenced block are not spec check items.

## [0.75.0] - 2026-10-08

### Added

- A worklog file merges by thread when two hosts change it before they sync. Threads, notes and stage stamps of both hosts stay. The stage is the furthest one, and closed beats open. A distilled stub or a changed preamble still falls back to last-writer-wins.
- A spec merges when two hosts only ticked items. Each item takes the further state, and `verified`, `status`, `updated` and `verification_passed` follow. Any other change keeps last-writer-wins.
- `.session-claims.json` syncs with the tree and merges per spec, newest claim wins. A claim records its `host`, and a claim from another host blocks like another session's claim until its TTL ends. `claim --list --json`, `list specs --json` and a refused `claim --json` show the host. A release leaves a tombstone in `released`.
- A concurrent edit that no merge can join writes a `tree.conflict` ledger line once. `darius doctor` lists open conflicts with the restore line, and `darius due` shows one line per project (`treeConflicts` in `--json`).
- `darius tree resolve <path>` keeps the current version and closes the conflict.

### Changed

- `.session-claims.json` is no longer host-local. A leftover claims file in a git `.tracker/` folder moves into the store with the link.
- A concurrent edit whose other version adds nothing is no longer reported.

### Fixed

- A host that changed a tree file twice before it synced no longer hides the other host's concurrent version of it. Apply now looks past the winner's own run of lines, so the edit is merged or recorded as a conflict.

## [0.74.0] - 2026-10-08

### Added

- `darius spec check <spec> [--json]` checks a spec with no model. It fails (exit 1) when an item has no `Command:` or no `Expected:` in the verify grammar, when a manual item has no `- Manual: <reason>` line, when a `depends_on` target does not exist, or when a high-risk spec has no `## Rollback` section with text. JSON: `{ ok, risk, riskReasons, problems, reviewGate, reviewRequired, counsel }`.
- Risk comes from a fixed pattern list (`RISK_PATTERNS`): destructive file ops, data ops, external writes, and concrete auth and secret terms (not bare words such as "author" or "token"). Each match names its pattern and line. Frontmatter `risk: high` raises the risk; `risk: low` never lowers it.
- `darius counsel-gate` reads a one-reviewer transcript: a fenced `darius-review` JSON block with the items `data-loss`, `irreversible`, `hidden-scope`, `missing-test` and `rollback`, each `ok`, `concern` or `blocker`. Any blocker blocks, any concern needs an ack, else ready. A missing item or bad JSON exits 2. `--json` adds `format`, `reviewer` and `items`.
- `.tracker/config.yml` takes `review_gate: auto | off` (default `auto`). `off` skips the reviewer, never the spec check.

### Changed

- The counsel gate is replaced (operator ruling 2026-10-08: four advisors produced zero blocks in two milestones). `darius-work-plan` runs `darius spec check` on every candidate and returns `spec_invalid` or `review_required`; `darius-work` spawns one opus reviewer for a high-risk spec only. `/dev-tools:counsel --four` is no longer used.
- The old `counsel_gate:` key, `on` or `off`, now reads as `review_gate: auto`. Old four-advisor transcripts still parse as before.
- The review transcript at `_counsel/<spec-slug>.md` is a plain copy of its `.objects/` file, not a symlink, because the tree sync keeps regular files only.
- `darius-enrich` and `darius-archive` read the new transcript format.

## [0.73.0] - 2026-10-08

### Added

- `darius tree log <path>` lists the versions of a tracker file or folder in the store, newest first: ledger id, time, host and who, type, sha and size. Only when `kinds` lists `milestone`; in a git tracker it refuses, because git has the history.
- `darius tree restore <path> [--at <sha|ledger-id>] [--dry-run] [--force]` brings a past version back. Without `--at` it undoes the newest removal; for a folder, every file of that one delete. It records a normal `tree.put`, so sync carries it. It refuses when the working copy holds another version, unless `--force`.
- `darius milestone archive <milestone> [--dry-run] [--keep]` removes an archived milestone's folder and rebuilds the index. It refuses without a non-empty `.tracker/archive/<folder>.md` or while a worklog thread of the milestone is open, and reports whether the worklog still needs its stub. In the store the removal is one delete, and the verb prints `darius tree restore .tracker/<folder>/` to undo it. In a git tracker it writes nothing and prints `git rm -r -q .tracker/<folder>/` for you to run and commit (`"action": "print"` and `"command"` in `--json`).

### Changed

- A capture gives all its `tree.*` lines one time, so `tree restore` can undo a deleted folder as one delete.
- The `darius-archive` skill uses `darius milestone archive` (a dry run, then the real call) in place of `rm -rf`, and reports the undo line.
- The `darius-archive`, `darius-wrap-up` and `darius-sync` skills run forked on sonnet and end with a compact `STATUS` block. They no longer ask the user: `archive` needs the milestone as an argument and returns `needs_decision` or `needs_lessons`, and `sync` returns the categories first and marks the chosen items on a second call with `--apply`.

## [0.72.0] - 2026-10-08

### Added

- Every Work Loop stage change writes a stamp with the git HEAD (`none` outside git), the host and the time. `worklog list --json` shows the new fields `stamps`, `stageStamp`, `forced`, `session`, `artifacts` and `reviewNotes`. An older reader keeps the stage and carries the stamp as prose.
- New stage `reviewed`, after `committed`. `worklog set-stage <id> reviewed` needs a note that starts with `Review:`, written after the commit stamp.
- `worklog set-stage` takes `--commit <sha>`, `--no-git`, `--force --reason "<why>"` and `--session <id>`. A forced stamp records `forced` and the reason, and the thread gets a note.
- `worklog open` and `worklog dispatch` record the acting session (`--session`, else `CLAUDE_CODE_SESSION_ID`, else `CLAUDE_SESSION_ID`) as the thread owner.
- Verification ledger lines carry `head` and `host`. Older lines without them still parse.
- `loop-check` takes `--session <id>`; `--bounce` is the older name for it. The JSON result can hold `others` and `exhausted`, and each thread can hold `session` and `bounces`.

### Changed

- `worklog set-stage <id> verified` refuses (exit 1) unless the ledger has a passing line for the thread's spec since the dispatch and no item whose latest result failed.
- `worklog set-stage <id> committed` refuses (exit 1) unless the commit is an ancestor of HEAD and no artifact of the thread is dirty or untracked. Outside git it exits 3 unless `--no-git` is passed.
- A forward stage move may not skip `verified` or `committed`. `park` still works from any stage.
- The Stop hook blocks only on threads owned by the stopping session. Threads of another session, or of none, show in one notice line and never block. A Stop payload without `session_id` never blocks.
- The bounce budget is per thread: 2 blocks per thread per 24 h. A thread over budget is reported and the other threads still block. Old per-session entries in `.loop-bounces.json` are dropped.
- `committed` with a stamp is no longer terminal for the exit gate; `reviewed` is. A `committed` thread from before 0.72.0 has no stamp and stays terminal.
- `worklog append --section Artifacts` files an artifact entry, as `--section artifact` does. Before it filed a note.
- The `darius-work`, `darius-commit`, `darius-work-verify` and `darius-work-plan` skills describe the `reviewed` stage, `set-stage committed --commit <sha>`, the ledger rule for `verified`, and the owner-only exit gate.

## [0.71.0] - 2026-10-08

### Changed

- The generated `darius` skill now holds the rules that only the darius agent had: the CLI is the only read interface for tracker state, arm a vigil with its checklist in one call, dream rules (distill, never delete or `--force`), no secrets in worklogs, and the main thread drives the Work Loop and writes specs itself.
- The size cap of the generated skill is 7168 bytes (was 6144), to hold those rules.
- `darius skill install` writes 12 files (the generated skill and 11 procedure skills). `darius setup` and `darius skill uninstall` handle the same 12.

### Removed

- The darius subagent, `skills/agent-darius.md` and the installed `agents/darius.md`. It could not write or start agents, its report was hidden from the user, and its long prompt repeated the skills. `darius skill install`, `darius setup` and `darius skill uninstall` remove a darius-stamped `agents/darius.md`. A file there without a stamp is left alone. `darius skill status` no longer lists the agent.

## [0.70.1] - 2026-10-08

### Fixed

- `darius claim`, `next` and `worklog dispatch` now read the session id from `--session`, else `CLAUDE_CODE_SESSION_ID` (the variable Claude Code sets), else the older `CLAUDE_SESSION_ID`. Before, a claim without `--session` was always refused.
- `darius uncommitted-verified` works in store mode (`milestone` in `kinds`). It lists each open worklog thread at stage `verified`, with the new fields `source`, `threadId` and `dirtyArtifacts`; `gitStatus` is `verified-uncommitted`. Before, the list was always empty, so the commit-first gate never fired. A repo with `.tracker/` in git is unchanged.
- The `darius-commit` skill describes store mode: code-only commits, the verify check reads thread stages, the index rebuild runs when no code changed, the progress trailer comes from `darius show --json`, and `.pending-sync` drift warns and never blocks.

## [0.70.0] - 2026-10-06

### Added

- `icon` in a v3 `.darius.toml`, the workspace icon. It is one emoji (`icon = "🎯"`) or a relative path to a `.svg`, `.png` or `.webp` file in the repo (`icon = "assets/logo.svg"`). Any other value is a marker error. Update every host before a marker uses it: an older darius refuses the unknown key.
- The web app shows the workspace icon in the Places rows, the Workspaces list and the phone top bar. A workspace without an icon looks as before.
- `GET /api/workspace-icon/<project>` serves the image the marker names. The file must be inside the checkout, a regular file of at most 64 KB, and a real PNG, WebP or SVG whose content matches its extension. Anything else gets a plain 404 that names no path.
- `darius marker check` prints the icon. It warns when an image icon is missing or not a valid image in the checkout.

### Changed

- The status JSON has an `icon` field for each project.
- `darius marker factor` keeps the `icon` line, and its check names an icon that it lost or changed.

## [0.69.0] - 2026-10-06

### Added

- A `needs-decision` item of a run result may carry `proposal: {current?, proposed, why?, effect?}`, the exact change it proposes. `current` and `proposed` take at most 1500 characters, `why` and `effect` at most 400; newlines stay. A longer text is refused, not clipped. A proposal on an item in any other state is refused. The run prompt teaches the field.
- `darius run follow-up <run> --item KEY` (repeatable) approves the proposal of the parent's needs-decision item with that key. It combines with `--approve`, `--grant` and `--note`. An unknown key, a key of an item in another state, a key two items share and a key given twice are usage errors. `run.started` records the keys as `items`, and the parent's acknowledgement note names them.
- The follow-up prompt prints each approved proposal in full under "Approved proposals" and keeps every other open item to one line. The rule: carry out exactly the approved proposals within the policy, act on nothing else, verify, report each key once and list each write as an action.
- `follow_up_may` on a v3 ritual or a `[policies.*]` table, and `follow_up_may_extra` on a ritual: rules only a follow-up run may use, on top of `may`. A scheduled run never gets them, and `hold` still wins. Next to `policy`, `follow_up_may` is an error.
- `follow_up = "headless" | "attended"` on a v3 ritual. With `headless`, follow-ups of the ritual run headless without herdr, from the CLI and the web.
- `run follow-up` prints `darius run follow-up: started run <id> on <host>` on stderr right after the run starts.
- `darius run proposal <run> <key> [--field proposed|current|why|effect]` prints one field of an item's proposal (default `proposed`) to stdout byte for byte, with no newline added. A missing run, key or field is exit 1 with a sentence on stderr. The follow-up prompt tells the run to pipe it into the write, so the page gets exactly the approved text. A ritual allows it with `Bash(darius run proposal *)`; the gate judges each side of the pipe by `may`.
- `POST /api/run/follow-up` takes `items: [KEY]`. Each key must name a needs-decision item of the parent, else 400 with a sentence.
- The run page lists each proposal with a checkbox, its target and key, and the proposal in a fold: current and proposed as two labelled text blocks, then why and the expected effect. Select all proposals, one note field, and one button, "Start follow-up with N approved".
- The parent run page shows each follow-up with its state, who started it, what was approved, its summary, its actions and its items. `RunDetail` gains `children`.
- The ritual page shows what a follow-up may also run and how follow-ups run.

### Changed

- On a host that is not the ritual's, the web page now forwards the follow-up: readiness runs `run follow-up --dry-run --json --on <host>`, and the start adds `--on <host>`. A refusal there or an ssh failure shows on the card as its reason, not as a command to copy. `FollowUpReadiness` gains `surface`, `items` and `via`.
- The follow-up POST waits up to 10 s for the run to start or the CLI to end: 202 with the new run id, 409 with the CLI's sentence, 503 when ssh did not connect, or 202 `pending` with a message. It was a silent 202.
- A press on the card posts at once. Only command lines still get the confirm box that lists them.
- The nothing-to-do rule of a follow-up counts questions, items or a note.
- `marker check --resolved` lists `follow_up_may` lines, and its JSON adds `follow_up_may`. `marker factor` leaves a ritual with `follow_up_may` alone.

### Fixed

- The follow-up card now shows for a complete run that proposes changes and asks no question. It was drawn only next to questions.
- `shellWord` quoted a word for POSIX shells only. In fish a word that ended in a backslash left the quote open, so with two such words the text between them ran as code on the other host of `--on`. Each `'` and `\` is now written outside the quotes, which reads the same in sh, bash, zsh and fish.

### Upgrade note

- Every host must run 0.69.0 before a marker uses `follow_up_may`, `follow_up_may_extra` or `follow_up`: an older host refuses the unknown key and cannot read the mirrored item. A ritual without them keeps its definition hash.

## [0.68.1] - 2026-10-06

### Fixed

- A viewer who opens the page from this host (loopback) saw no Acknowledge button and no reason. A short line now takes its place: the page was opened from this host, and the card can be dismissed by the tailnet name or with the command. A page reached through the configured proxy is not loopback and still gets the button.

## [0.68.0] - 2026-10-06

### Added

- The web page has an Acknowledge button. It is on a question card ("Asks you") and a failed card of the Overview, and in the "Record your decision" card and the "What happens next" card of the run page and the ritual page. One click marks the run as seen and the card moves to Last night. A note sits behind a small fold and is empty by default. A refusal of the CLI (held, already acknowledged, wrong outcome) shows as its own sentence and the card stays. The terminal command stays under the button.
- `POST /api/run/ack` with `{ project, run, note? }`. It runs `darius run ack` and waits, with the guards of `POST /api/finding/close`: the page's Origin, JSON, a size cap, a tailnet identity, a known project and run, no other body key and a plain one-line note of at most 500 characters. A refusal of the CLI is 409 with its sentence. It adds no ledger line type.
- `WebContext.canWrite` is false for the loopback viewer, whose POSTs the server refuses. The page hides the Acknowledge button for it and keeps the command.

### Changed

- `POST /api/run/*` dispatches by path: `follow-up` and `ack`. `ActionDeps` gains `run`, the CLI runner, as `FindingDeps` has.
- A bare acknowledgement (no note) of a run that asked questions is a dismissal. The handoff of its ritual says: "The operator saw these questions and chose not to act on them. Do not act on them, and do not ask them again unless the facts changed." An acknowledgement with a note is still the operator's answer, and a run with no questions is unchanged. `Handoff` and `RitualHandoff` gain `dismissed`, and the ritual page says so.
- The web dev server answers `POST /api/run/ack` with a stub: ok in the demo, a plain refusal on real data. The demo shows the button to every viewer.

## [0.67.0] - 2026-10-05

### Added

- `kinds`, a root key of the `v = 3` marker, says what the darius store owns in a project. Valid lists are exactly `["ritual"]` (the default when the key is absent, the old behaviour), `["ritual", "vigil"]` and `["ritual", "vigil", "milestone"]`. Verbs route by this list, per project. `marker check` shows it. An older darius refuses the unknown key, so every host must run 0.67.0 before the first marker with `kinds` is pulled.
- With `vigil` in `kinds`, the project's vigils are store items and never live in git. `darius vigil add|set-body|set|list|show|close` are native and take the same command-line forms as before. `vigil set-body` replaces the checklist of a vigil. `vigil set <slug>` changes `--heavy` or `--no-heavy`, `--due`, `--until` and `--gate-command`. `vigil list --json` keeps its fields and adds `state`, `flagged`, `heavy` and `lastOutcome`. `vigil close --verdict held|failed` is safe to repeat.
- The daily `darius vigil sweep` sees store vigils. It runs the Commands of a vigil whose date is due, closes it `held` when all pass, and leaves it armed and flagged when one fails. It skips a heavy vigil. An imported open vigil is heavy, so the sweep runs none of them until `darius vigil set <slug> --no-heavy` allows one.
- `darius due` lists the vigils of a project that owns them: a date-due one as due, one that waits on an event as armed. `--json` adds `vigils: {due, armed}`.
- With `milestone` in `kinds`, the store owns the whole tracker tree: milestones, specs, worklogs and the archive, byte for byte. The working copy on a host is `<state dir>/<project>/tracker/`. In a checkout `.tracker` is a symlink to it, listed as `/.tracker` in `.gitignore`, so every path under `.tracker/`, every tracker verb, every skill and both hooks work unchanged.
- Every file version of the tree is a blob in the store, and every change is a ledger line (`tree.put`, `tree.removed`). darius captures changes after each tracker verb and at each `darius sync`, and applies other hosts' changes before each tracker verb and after a sync pull. The last writer wins per file. A concurrent edit from two hosts is reported with the blob id of the version that lost. A `.jsonl` file is the exception: it is append-only, so on a concurrent edit darius writes the lines of both versions (the winner's lines, then the other's missing lines) and records the merged file at once, so no line is lost and both hosts end with the same file. `00-INDEX.md`, `worklog/00-INDEX.md`, `.session-claims.json`, `.pending-sync`, `.loop-bounces.json` and the `vigils/` view are host-local and do not sync. darius rebuilds a missing `00-INDEX.md` before a tracker verb and after a sync, so a host that got the tree by sync has one. `darius snapshot` covers the tree.
- `darius onboard` moves a legacy repo into the store. `darius onboard scan` is a read-only report with blockers. `darius onboard --dry-run` shows the plan. `darius onboard` imports `.tracker/vigils`, copies the rest of `.tracker/` and checks every file by sha256, writes a `project.cutover` ledger line, adds the `kinds` line to the marker, runs `git rm -r .tracker`, creates the link, adds `/.tracker` to `.gitignore`, and writes the store vigils under `.tracker/vigils/`. It never commits. It says how many imported open vigils are heavy (`--json`: `heavy_vigils`). It refuses a `.tracker/` with uncommitted changes. `darius onboard --only vigil` moves the vigils only.

### Changed

- `darius init` in a fresh repo writes `kinds = ["ritual", "vigil", "milestone"]`, creates the tree in the store and the link, and adds `/.tracker` to `.gitignore`. No tracker folder lands in git. In a repo that still has a `.tracker/` folder it works as before and prints a hint to run `darius onboard`.
- The web page reads the store's tracker tree, `<state dir>/<project>/tracker/`, when it exists, and the linked checkout's `.tracker` otherwise. A host with no checkout still shows the milestones, specs and vigils of an onboarded project. A legacy vigil still shows under a store vigil of the same slug.
- In a project that lists `milestone`, the legacy engine writes only the store's working copy through the link, and nothing is written to git. The checks of a spec stay in the spec text; they are not ledger lines.
- The generated skill says what `kinds` means, that `.tracker` is a link in a store-owned project and is never staged, when to run `darius onboard`, that imported open vigils are heavy, and lists `vigil set`. The procedure skills and the darius agent do the same: `/darius-commit` and `/darius-wrap-up` commit code only in such a project, and the skills that edit tracker files end with a darius verb, which records the change. The skill set README has a short section on where the tracker lives.
- `docs/concept.md` amends the Git and Marker v3 sections, one writer per kind, migration phases 3 and 4, decisions 5 and 6, the risks line and the local layout. The README and CLAUDE.md follow.

## [0.66.1] - 2026-10-04

### Changed

- A ritual whose mode is `off` is never late. The timer never starts it, so it left the Overdue group, the late tile of the Overview and the Rituals badge. When its date is past, it shows in a quiet group named Off, after the other groups of the Rituals page. An `off` ritual with a date today or later keeps its day group.
- The vigil tile of the Overview reads "N vigils due" and counts the vigils that are late or due today, the number of the Vigils badge. It was "N vigils armed" and counted every open vigil. The tile is left out at zero. The Vigils page still lists every armed vigil, also those that wait on an event.
- A question card goes away once a newer run of the same ritual in the same project closed complete. Before, the card stayed until someone answered it with `darius run ack`. A newer run counts by its start time, and a follow-up run is such a run. A newer run that failed, is held, is still running, or belongs to another ritual or project leaves the card. The need-you tile, the verdict, the badges, the state word of the run and the ritual row follow the same rule.

## [0.66.0] - 2026-10-03

### Added

- `on_hold = "stop" | "deny"` on a v3 ritual or a `[policies.*]` table. `stop` is the default and holds the run as before. With `deny`, a hold-list match or a report-mode write verb refuses that one call and the run goes on. The reason reads `outside this run's scope (hold rule: <pattern>)` or `(report mode: <verb>)` and tells the model to record the exact command as a needs-decision item. The command never runs either way. Only the run's own `darius run hold` can then hold the run. Next to `policy = "<name>"` the key is an error; a ritual takes its policy's value. Every host must run 0.66.0 before a marker uses it.
- The gate log row of a hold, and of the deny in its place, names the pattern in `hold_pattern` and the cause in `hold_cause` (`hold-rule` or `report-mode`).
- `on_hold` shows in `ritual show`, `ritual show --json`, `marker check --resolved` (text and JSON), `ritual export`, `marker factor`, the run prompt and the web ritual page (row "On a match").
- `darius finding reset [--ritual R] [--note TEXT]` writes one `finding.reset` ledger line. Findings then ignore every run result that completed before it, for that ritual or for all. The verb prints how many findings it hid. The line syncs like any ledger line.
- A run with the full gate gets a `## Shell commands` section in its prompt. It lists the shell forms the gate refuses, says to quote the heredoc delimiter of `darius run complete` (`<<'FINDINGS'`), and says not to try another form of a denied call.
- `marker check` warns about a hold pattern with a literal `\|`, `;` or `&&` outside a character class. Such a pattern can no longer span commands, see below.

### Changed

- A hold pattern matches each command of a line apart, never across `|`, `;`, `&&` or `||`. So `curl URL | tr -d x` no longer matches a `curl ... -d` pattern. A match in any command holds as before.
- A line where any command may run code from its arguments is read whole and as written, and a match holds: a program or an unquoted word such as `bash`, `sh`, `eval`, `xargs`, `ssh` or `sudo`, also after `{`, `do` or `coproc`. So `echo '...' | bash`, `curl URL | sh` and `{ bash; } <<'EOF'` hold. A line the shell split refuses is read whole too. Only a `.` that is not the program does not count, so `find . -name x | jq '.a // .b'` keeps the quoted-text relief.
- The deny for a hold rule that matched only inside quoted text no longer suggests another form of the command. It says to record a needs-decision item when the command is needed, and to read data such as a search text or a jq filter from a file under /tmp.
- A finding that two full runs in a row left out is `lapsed`. It leaves the default list, the needs-you count, the run prompt and the web. `finding list --all` shows it. A new report of its key opens it again.
- A `may` rule `Bash(prog *)` also allows the bare `prog`, as `Bash(prog:*)` does. Rules with more words, such as `Bash(pnpm cli *)`, do not change.

### Fixed

- The tool check before a run looked up a relative `may` path such as `./tools/x.sh` in the process dir. The timer runs in `$HOME`, so the ritual was skipped as `tool-missing`. The path now resolves against the checkout.
- The run's own `darius run hold` and `darius run complete` calls are never held for their text. Operators inside quotes are text. An absolute path counts only when it is, as written, the path of the darius binary the hook runs from, or its `<app>/current/bin/darius` form. A symlink to it does not count.
- The heredoc body of the protocol now ends at its first delimiter line, as the shell reads it. Before, a second delimiter line could hide a command after the body. Only a quoted delimiter (`<<'FINDINGS'`) is the protocol.
- The legacy rule form `Bash(git:*)` allowed `git`, a newline and a second command. It now takes a blank or a tab after the prefix, never a newline.
- An unquoted backslash in a program name (`w\p`) slipped past a hold pattern such as `\bwp\b`. The hold check now reads it as `wp`.
- A resumed run on the herdr surface failed with `agent_name_taken` while the old pane was open. Each launch now gets its own agent name (`d-<run>`, then `d-<run>-r2`), and `herdr.json` keeps every tab of the run, so all of them close later.
- `darius run resume --dry-run` started a real run. It is now a usage error.
- `doctor` without `--fix` stamped an unstamped index. It now writes nothing and warns that the index needs a rebuild with `--fix`.
- A `may` tool name may hold `-` after its first character, so an MCP tool such as `mcp__some-server__get_thing` validates.

## [0.65.0] - 2026-10-03

### Added

- Decision follow-up: `darius run follow-up <run> --note TEXT` starts a follow-up that carries only the operator's decision, with no granted line. The run follows its own `may` and `hold`. With no `--approve`, `--grant` or `--note`, the verb exits 2 with `nothing to do: pass --approve N, --grant LINE or --note TEXT`.
- The follow-up prompt of a decision follow-up prints `Operator decision: <note>` and a rule to carry it out within the run's policy, instead of the granted lines.
- The web endpoint `POST /api/run/follow-up` accepts `approve: []` when `note` is not empty. The run page shows the follow-up card for any closed complete ritual run that passes the readiness checks, with or without command questions. The note field is `Operator decision for the follow-up`.

## [0.64.1] - 2026-10-03

### Fixed

- `cd <dir> && darius run complete <run> ...` was not seen as the run's protocol, so the hold list read its findings text. A real run was held because its findings named "gate overrides". A leading `cd <dir> &&` now keeps the line the protocol.
- The body of a quoted heredoc (`<<'EOF'`) counts as quoted text for the hold check: a hold word only in the body denies the call instead of holding the run. `bash <<'EOF'` and an unquoted heredoc still hold.

## [0.64.0] - 2026-10-03

### Changed

- A `hold` pattern or a report-mode write verb that matches only inside quoted text with a blank in it (a jq filter, a commit message, a search text) now denies the call instead of holding the run. The model gets the reason and goes on. A real run was held for a `.wp ` inside a jq filter, which matched `\bwp\s`.
- A line that names a program that runs its arguments (`bash -c`, `sh -c`, `ssh`, `eval`, `xargs`, `sudo`, `timeout` and the like) is still read as written, so a quoted command there still holds.

### Fixed

- A program name in quotes (`"wp" plugin list`, `w'p' plugin list`) slipped past a hold pattern such as `\bwp\s`. The hold check now also reads the line with those quotes removed, and holds.

## [0.63.1] - 2026-10-03

### Fixed

- The Findings and Rituals pages did not load on a host and kept reloading. The ignore rule `result-*` (for Nix build links) also hid the build chunk `web/build/client/assets/result-<hash>.js` from the commit, so 0.63.0 shipped without it. The rule now matches the repo root only.
- A test fails when a `.gitignore` rule hides a file of `web/build/`.

## [0.63.0] - 2026-10-03

### Added

- Workspace-first navigation. A scope is one workspace or all workspaces, and it is always in the address. Each scope has six places: Overview, Vigils, Rituals, Findings, Milestones and Runs.
- A Places sidebar on a desktop and a drawer on a phone. It lists All workspaces, each workspace with what needs you, the six places of the current scope, and a This host group (Status, Profiles, Settings). The host line at its end shows the host, the version, the update time, the viewer and the self-test.
- A bar of five tabs on a phone: Overview, Vigils, Rituals, Findings and Milestones. The top bar is one button that names the scope and opens the drawer. A dot shows when another workspace needs you.
- Breadcrumbs on the ritual, run, milestone and runs pages, and a back row to the parent on a phone.
- New addresses under `/w/<workspace>/`: `/w/<workspace>/runs`, `/w/<workspace>/rituals/<slug>` and `/w/<workspace>/runs/<run>`. The old `/p/...`, `/runs/<project>/<run>`, `/runs?project=` and `/findings?project=` addresses redirect with a 301, and the other query parts stay. Old push notices still open.
- A Workspaces list on the All workspaces Overview: each workspace with what needs you and what is due next.
- A `finding` icon (a shield with a mark) for the Findings tab. The Next due time on the ritual page shows as a clock time.
- One link builder, `web/app/lib/paths.ts`. A test fails on a link written by hand, and a crawl test follows every link of the main pages.

### Changed

- `/` is a redirect only: to the default workspace when one is set, else to `/all`.
- The Project chips of the all-workspaces Findings and Runs pages are Workspace chips. A chip changes the scope.
- Status, Profiles and Settings show no workspace controls. Their tabs and Places point at the last workspace you visited (cookie `darius_scope`).
- An error page offers Back to the last scope, not Back home. A workspace Overview ends its rail with the workspace facts, and its All runs link opens the runs of that workspace.
- Push notices link to `/w/<project>/runs/<run>`.

### Fixed

- The findings link no longer loses its workspace.
- A run page lights a tab: Rituals for a ritual run, Vigils for a vigil run.
- The Runs page no longer lights the Rituals tab.
- Pages of the host no longer fall back to the default workspace after you leave a workspace.

### Removed

- The footer, the workspace switcher, the section tabs under the top bar, the status and gear icons in the top bar, and unused code and styles of the old frame.

## [0.62.0] - 2026-10-02

### Added

- A result item may carry a `key`: a stable id for the finding, plain text, at most 120 characters. A longer key is refused, not clipped. The run prompt tells the run to reuse the key when it re-checks a finding. `darius run show` prints the key as `{key}` at the end of the item line.
- A new item state, `needs-code`: the item needs a code or mapping fix and is not a question. It counts as open, so a high or critical one still raises the result to attention.
- A findings index (`src/core/finding-index.ts`). darius derives one finding per (ritual, key) from the ledger and the result blobs that already sync: newest report, first and last sighting, run count, the last 10 steps, `stale`, `reopened` and a status (`needs-you`, `open`, `closed`, `fixed`). An item without a key gets the key `auto:group|target|title`. Nothing new is stored for a finding.
- `darius finding list [--ritual SLUG] [--open | --all]`, `finding show <key>`, `finding close <key> [--note TEXT]` and `finding reopen <key>`. The list shows needs-you findings by default. A close writes a `finding.closed` ledger line; it holds while later reports keep the same or a lower severity, and a worse report ends it. `finding reopen` writes `finding.reopened`. The skill lists the verbs.
- A findings page in the web app, `/findings` and `/w/<workspace>/findings`, with a Findings tab (its badge counts the findings that need you) and a `findings` pill in the status strip. The default view shows what needs you; chips pick `needs you`, `open` or `all`, a project, a ritual and a severity, all in the address. A row shows the severity, the state, the title, group and target, the ritual, the first sighting, a `stale` or `reopened` mark and a link to the last report; a fold holds the detail, the key and the history. A `Close` button, with an optional note, posts to `POST /api/finding/close`, which runs `darius finding close` with the same guards as the follow-up button (Origin, JSON, body limit, a tailnet identity, a finding that exists and is neither fixed nor closed). The run page shows an item's key and the `needs-code` state.
- The run prompt gets an `## Open findings` section, after the handoff, for a normal run of a ritual: the needs-you and open findings (at most 40 lines), then the keys the operator closed (at most 20). `darius run start` prints it for a run by hand. No findings, no section.

### Changed

- A follow-up run no longer gets the open findings. Its prompt shows each open item of the parent with its key, and tells the run to report only the items it changed or re-checked, with the parent's key, and not to repeat the parent's other items. This stops a follow-up asking the operator the same question twice.
- The result prompt says what goes in `questions`: only what needs a decision. A fix the run made, or an item that needs code, is never a question.
- `--all` is a boolean flag in the argument parser.

## [0.61.0] - 2026-10-02

### Added

- `darius skill status` checks the three hooks in `settings.json` after the file lines: `ok`, `differs`, `missing` or `unreadable`. When one is not ok, it says to paste the output of `darius skill hook`. It only reads `settings.json`. The exit code still depends on the generated skill only. `--json` adds the hook entries to the same array.
- The home-manager module has `services.darius.skills.enable` (default true). Activation runs `darius skill install`. A failure prints a warning and never fails the activation.

### Changed

- `darius setup` (and so `darius update`) installs a file of the skill set that is missing, such as a skill a new release adds, when the generated skill is installed and stamped at user level. With no such skill it installs nothing, as before. On such a host it also names the hooks that are not ok.
- `darius worklog open` needs a slug that names an active milestone folder (`M68-framework-quality` or `framework-quality`). It refuses no slug, an unknown slug and an archived milestone, so it no longer writes `default.md`. Findings with no milestone belong in a plain doc. The `darius-worklog` skill says so.

### Fixed

- The Nix test derivation and the VM test checkout include `skills/`. Since 0.60.0 the skill tests and the VM test failed in `nix flake check`.

## [0.60.0] - 2026-10-01

### Added

- `darius skill install` now writes 13 stamped files under the Claude config dir: the generated `skills/darius/SKILL.md`, the 11 procedure skills of the tracker plugin as `skills/darius-<name>/SKILL.md` (work, work-plan, work-verify, commit, sync, archive, wrap-up, enrich, dream, worklog, structural-review), and `agents/darius.md`. Their static text lives in `skills/` of this repo. A skill is called `/darius-<name>` now, not `/tracker:<name>`.
- `darius hook-stop`: the Work Loop exit gate, ported from the plugin's `loop-gate.sh`. It reads the Stop hook JSON on stdin, asks `loop-check` in process, prints the block decision (or the budget-spent notice), and exits 0 with no output on any failure. `TRACKER_LOOP_DEBUG` and `TRACKER_LOOP_DEBUG_FILE` work as before.
- `darius hook-drift`: the PostToolUse check, ported from `drift-check.sh`. It appends an edited file that a spec names to `.tracker/.pending-sync` once, and writes nothing else. It also fails open.
- `darius delegation validate|return-validate '<json>'`: the plugin's `delegation.mts`, now in `src/legacy/lib/delegation.ts`. Same output and exit codes (0 valid, 1 invalid, 2 usage).
- The new verbs are legacy verbs and have a "Hooks" line in the generated skill.

### Changed

- `darius skill status` prints one line per file (`ok`, `outdated`, `edited`, `unstamped` or `missing`). `--json` prints an array of `{name, path, state, version, source}` where it printed one object. The exit code is unchanged: 0 when the generated skill teaches sessions here.
- `darius skill install` and `uninstall` act on all 13 files. An unstamped file is refused (install) or left alone (uninstall), exit 1, and the others are still handled. `--json` keeps `ok`, `path` and `result` for the generated skill and adds `files`. `uninstall` never removes the `agents` dir.
- `darius setup` refreshes every stamped file of the set and installs nothing new.
- `darius skill hook` prints three hooks: SessionStart (`darius due --brief`), Stop (`darius hook-stop`, 15 s) and PostToolUse on `Edit|Write|MultiEdit` (`darius hook-drift`, 10 s).
- The next-action lines of `loop-check` name `darius worklog ...`, `/darius-work-verify` and `/darius-commit`, and have no em dash.
- The Nix package ships `skills/`.

## [0.59.0] - 2026-10-02

### Added

- `darius marker factor [dir] [--write] [--json]` finds rituals with an inline policy that share most of their rules and moves the shared `may` and `hold` rules into new `[policies.<mode>-base]` tables. Each ritual then names the policy and keeps only its own rules in `may_extra` and `hold_extra`. It prints a summary and a diff and writes nothing, unless you pass `--write`. `--write` never runs git and refuses a dirty or non-v3 marker. The edit is textual: comments, key order and untouched tables stay byte for byte. Before it prints or writes, a proof gate parses the proposed file and compares every ritual with the current one (every field, the mode, the sorted `may` and `hold`, the notes). Any difference exits 1 and writes nothing. A layout it cannot edit safely exits 1 and names the ritual.
- The web run detail shows the skill hash of a run in a "Skill hash" row (the first 12 characters, the full value on hover). The web API returns `skillHash`, `null` for a run that recorded none.

### Changed

- The overlap rule of the 0.57.0 warning now lives in one shared function that `marker check` and `marker factor` both use.
- The factored marker can list its `may` and `hold` entries in another order. The definition hash follows the list order, so the next reconcile reports a factored ritual once as updated. `marker check --resolved` prints the same lines before and after.

## [0.58.0] - 2026-10-01

### Changed

- A ritual that names a `policy` may carry its own `notes`. The effective notes are the policy's notes, a blank line, then the ritual's. `mode`, `may` and `hold` still cannot be combined with `policy`. The joined text feeds the run prompt, the definition hash, the store mirror, export and the web, as the policy's notes did. `marker check --resolved` still leaves notes out.
- The `marker check` notes warning (over 300 characters) counts a ritual's own notes and its policy's notes apart, not the joined text.

### Upgrade note

- Run 0.58.0 on every host before a marker combines `policy` with `notes`. An older host refuses such a marker, so it skips the whole project.

## [0.57.0] - 2026-10-01

### Added

- `args` on a v3 ritual: input for the skill, one string of at most 256 characters with no newline. The run prompt has a `## Arguments` section right after `## Skill`, with the text and a sentence that says it is input, not instructions. `args` is part of the definition hash and of the store mirror. `ritual show` prints it, `ritual show --json` and `ritual list --json` carry it, `ritual export` writes it, and the web ritual page has a read-only "Arguments" row.
- Multi-line strings (`"""..."""`) in `.darius.toml`, as in the TOML spec: the newline after the opening quotes is dropped, a line-ending backslash trims the newline and the white space after it, one or two quotes may sit inside. An unterminated one is an error that names its first line. The parser also reads `\uXXXX`, `\UXXXXXXXX`, `\r`, `\b` and `\f` in every double-quoted string.
- `ritual export` writes a `notes` value that holds a newline in the `"""` form.
- `darius marker check` warns when two rituals share most of their resolved `hold` patterns (the shorter list has at least 5 entries and at least 80 percent of it is in the other; rituals that name the same policy are skipped), and when a `notes` text is over 300 characters. Warnings do not change the exit code.

### Changed

- A newline in a quoted value of a store item file is now written as the escape `\n` and read back. Before, the store refused an item whose `notes` held a newline.
- Wrapping a `notes` value as a single line or as a `"""` string gives the same definition hash.
- `darius skill` names `args`.

### Upgrade note

- Run 0.57.0 on every host before a marker uses `args` or a `"""` string. An older host refuses the unknown ritual key, so it skips the whole project. It also cannot read a store item that holds `args` or a note with a newline.

## [0.56.0] - 2026-10-01

### Added

- Skip reason `skill-dirty`: an unattended run skips one ritual when `git status --porcelain` lists a modified or untracked file in `.claude/skills/<skill>/`. The other rituals of the project still run. `run now` warns `.claude/skills/<skill>/ has uncommitted changes; this run uses them` and goes on. It is a failing skip, like `skill-missing`.
- `may_extra` and `hold_extra` on a v3 ritual. They add rules and patterns to the `may` and `hold` of the named policy, or of the ritual's own lists. They never remove one, so a ritual never has fewer `hold` patterns than its base.
- `darius marker check --resolved <slug> [--json]` prints the effective policy of one ritual: the mode, then the `may` and `hold` lists, each sorted.
- `skill_hash` on `run.started`: the sha256 of the ritual skill's `SKILL.md` at launch. `darius run show` prints its first 12 characters (`--json` carries all of it). If the file cannot be read, the run starts without it.

### Changed

- `darius marker check` exits 1 when a ritual's skill file is missing in the checkout, with an `error:` line per ritual. Before it was a warning. `run-due` already skipped such a ritual as `skill-missing`. Other warnings stay warnings.
- Duplicate rules inside one `may` or `hold` list are now removed. A marker that repeated a rule gets one new definition hash, and the next reconcile reports that ritual once as updated.
- `darius skill` names `may_extra`, `hold_extra` and `marker check --resolved`.

### Upgrade note

- Run 0.56.0 on every host before a marker uses `may_extra` or `hold_extra`. An older host refuses unknown ritual keys, so it skips the whole project.

## [0.55.1] - 2026-10-01

### Fixed

- `darius ritual export` no longer refuses when a ritual has a store body, no skill, and `.claude/skills/<slug>/SKILL.md` already exists. The existing skill is the domain procedure and stays. The store body becomes `.claude/skills/<slug>-ritual/SKILL.md`, the marker says `skill = "<slug>-ritual"`, and a warning names both. If `<slug>-ritual` also exists, export refuses before it writes anything. The stdout form gives the same marker when a checkout is linked.

## [0.55.0] - 2026-10-01

### Added

- `darius ritual export [--write] [--json]` moves a v2 project to v3. It prints a v3 marker from the store, or with `--write` writes `.darius.toml` and a `.claude/skills/<slug>/SKILL.md` for each ritual that had a body and no skill. It copies the existing root keys, profiles and defaults, sets `v = 3`, adds `tz` from the host, and adds `max_mode` when a ritual needs it. It never writes `host` and never commits. It refuses a dirty marker, an existing skill file, a marker that is already v3, and rituals that would fail `marker check`.
- The web shows where a ritual is defined: "Defined in .darius.toml at commit X, host Y", with a note when the marker had uncommitted changes, or "Not in .darius.toml" for an unmanaged ritual. A Schedule section shows the cadence, `at` with its zone, the next due time and the timeout. Rows say `git` or `not in .darius.toml`. The web stays read-only for git-owned fields and points to the file.
- The web shows the same warnings as `ritual list`: a stale mirror and a retired slug named again.
- In a v3 marker `cadence` is optional. A ritual without it is on demand: only `run now` starts it.

### Changed

- README: a "Move a project to v3" section with the migration steps. `docs/concept.md` covers migration and the web. `docs/backlog.md` lists the marker v3 follow-ups.

## [0.54.0] - 2026-10-01

### Added

- A v3 project's rituals come from git. Every run-due batch reconciles each linked v3 checkout into the store: new tables are adopted, changed ones updated, removed ones retired. The item records the definition hash, commit, host, time and whether the marker was dirty. A `ritual.defined` ledger line keeps the history.
- `darius ritual reconcile [--dry-run] [--json]` does the same by hand.
- A ritual's `at` time is honoured: run-due starts it at the first tick at or after that time in its zone, not before.
- The marker's `timeout` replaces `--timeout` for that run. The lease TTL follows it.
- New skip reasons: `marker-dirty` (the `.darius.toml` file has uncommitted changes), `marker-invalid`, `skill-missing` (no `.claude/skills/<skill>/SKILL.md` in the checkout), `not-in-marker` (a store ritual in a v3 project that the marker does not name).
- A retired ritual whose slug comes back in the marker stays retired. Reconcile warns: use a new slug.

### Changed

- The run-due timer fires every 15 minutes (`*:05/15`), not hourly. darius decides from the marker what is due. The NixOS module default follows. A host with its own drop-in keeps it until the operator removes it.
- In a v3 project `ritual add` and `ritual retire` are refused, and `ritual set` accepts only store-owned flags (host, owner, tags, due). A git-owned flag names the file and line to edit.
- `darius run now` reconciles first. A dirty marker is a warning there, not a skip.
- `darius init` writes `v = 3` with the host's `tz`.
- `darius import` refuses a v3 project.
- `lease-held` is a quiet skip with exit 0.

## [0.53.0] - 2026-10-01

### Added

- Marker v3 can be read. A `.darius.toml` with `v = 3` may hold `[rituals.<slug>]` and `[policies.<name>]` tables and a required root `tz` (an IANA zone). A ritual names a skill, a cadence, and optionally `at = "HH:MM"`, its own `tz`, `from` (the start date of its grid), `timeout`, a profile, a model, `max_turns`, and either `policy = "<name>"` or its own `mode`, `may`, `hold` and `notes`. Hosts do not act on these tables yet; 0.54.0 does.
- `darius marker check [dir] [--json]` validates the marker and names the file and line of an error.
- `darius link --list` adds `v3 (N rituals)` to the ok line of a v3 checkout.
- The TOML reader takes arrays over several lines and single-quoted literal strings, so `hold` regexes need no escapes.
- Due math knows instants: an occurrence is the grid date at `at` in the ritual's zone. A completion satisfies every occurrence at or before it. Clock changes follow the usual rule: in an overlap the earlier instant wins, in a gap the time moves forward. v1 and v2 rituals behave as before.
- Store ritual items accept the new keys (`source`, `at`, `tz`, `from`, `timeout`, `def_*`). Every host must run 0.53.0 or later before 0.54.0 writes them.

## [0.52.0] - 2026-10-01

### Added

- A darius-started session ends with a sign-off: a small ASCII ghost leaving a castle, the ritual, the run, the result line, and when it ended and how long it took. A held run shows the ghost waiting at the gate with the question count and the answer command. A glance at the herdr panes in the morning shows that things went as expected.
- `darius run complete` and `darius run hold` print the sign-off after their output when `DARIUS_RUN` is the run. A person gets it only with `--banner`. `--json` never has it.
- The run prompt has a rule: after `run complete` or `run hold` succeeds, the last message is the sign-off block, copied exactly inside a code block. The resume message says the same.

### Changed

- A finished run's herdr tab now stays until a newer run of the same ritual has started, or until the run ended more than 48 hours ago. Before, the next batch closed every finished tab. A held run's tab is never closed this way.

## [0.51.0] - 2026-10-01

### Added

- `darius snapshot config [--json]` prints every snapshot setting with its value and source (env, file, config, default).
- `darius snapshot config set <key> <value> [<key> <value> ...]` and `config unset <key> [...]` save to `snapshot.json` with the page's rules. A key the environment sets exits 1 and names the variable. A bad value exits 1 with the page's message. An unknown key exits 2 and lists the keys. `endpoint` and `bucket` go in one call. `--json` gives `{ok, key, value, source}`.
- `darius snapshot credentials set --key-id <id>` reads the secret from stdin only. A terminal, a secret in argv and a `--secret` flag exit 2. The file stays mode 0600. `credentials clear` removes it. `credentials [status]` names the source and the key id, never the secret. When the environment sets the pair, set and clear exit 1.
- `darius snapshot status` has a timer line and a `timer` object in `--json`: installed, enabled, active, the next run, and the fix when it is missing or stopped. No systemd user session prints `timer: unknown` and keeps the exit code.
- `darius snapshot list --remote` lists the bucket's snapshots of this host, newest first, with size and whether each is also here. `--json` gives `{ok, local, remote}`. Exit 1 without a bucket, 3 when the bucket cannot be reached.
- The darius skill has a Backups section: the verbs, the exit codes, and the rule that the secret goes on stdin only.
- `DARIUS_SYSTEMCTL` names the systemctl program for `snapshot status`. The test script points it at a missing file.

### Changed

- The settings page and the CLI save through shared core functions in `src/core/snapshot-settings.ts`: `applySnapshotSettings`, `saveSnapshotCredentials` and `removeSnapshotCredentials`. Each refuses what the environment sets, with one message.
- The page's key pair endpoints (`/api/snapshots/credentials` and `credentials/clear`) now refuse with 400 when the environment sets the pair. Before, they wrote or removed a file that was never used.
- `snapshot config` and `snapshot credentials` read `~/.config/darius/snapshot.env` under the shell's variables, so a key the units get from that file is shown as env and refused.
- The README backups guide gives the CLI route next to each page step. The concept doc records the shared core.

## [0.50.1] - 2026-10-01

### Changed

- The settings pages are redesigned for reading. Every setting is one row: the label and a one-line help on the left, the control on the right. On a phone the control drops under the text.
- Related rows sit in titled cards. A marker shows only where a value is not the default: "Saved here", or "Set by the environment" with a lock and the variable name.
- The backups tab folds the remote fields behind one button and says at once whether a remote copy is set up. Unsaved changes show a sticky save bar with Save and Discard.
- The key pair sits in no form, so an early Enter cannot send the secret in a URL. Inputs are short, medium or long by what they hold.
- Settings buttons and the run page's follow-up card share one button style.

## [0.50.0] - 2026-10-01

### Changed

- `run now`, `run resume` and `run follow-up` typed on the wrong host refuse with exit 1, also with `--dry-run`. The right host is per ritual: its pin, else the host that linked its checkout. One line names it and the command to type: `! heartbeat runs on host-b (pinned): ssh host-b darius run now heartbeat --project acme-web`, or `(its checkout is linked there)`. `--json` gives `{ok: false, ritual, host, why, command}`.
- A by-hand `run now` or `run resume` that finds no checkout on this host (`no-workdir`) exits 1 too. The timer and the vigil sweep keep their quiet skips.
- On a host without the checkout, the run page's follow-up card is off and says "This ritual runs on <host>. Open this page on <host>, or run:" with the ssh command in a copy box. The readiness reason carries the host and the command. The page never forwards.

### Added

- `--on <host>` on `run now`, `run resume` and `run follow-up` runs the same verb on that host over ssh: `BatchMode`, a 10 second connect timeout, `DARIUS_SSH` for the program, a login bash for the PATH. Every word is shell-quoted. The output streams back and the exit code passes through. The host applies every check itself. `--who` becomes `<login>@<this host> via ssh` unless given. `--on` naming this host runs here.
- `--on` is refused when `DARIUS_RUN` or `DARIUS_RUN_POLICY` is set, and the gate denies `darius run now|resume|follow-up ... --on` in every run, since ssh drops those variables.
- `ritualHost(project, ledger, ritual)` in `src/core/workdir.ts` says where a ritual runs and why. The ssh helper moved from `src/cli/update.ts` to `src/core/ssh.ts`.

## [0.48.2] - 2026-10-01

### Fixed

- A run's `policy.json` is now a blob in the store. Since 0.47.1, `run.started` and `run.resumed` name it as `policy_sha`, and sync pushes every blob a ledger line names. The blob was missing, so the sync after a launched run failed with "names blob ..., which is not in the local store".

## [0.48.1] - 2026-10-01

### Changed

- The README backups guide is rewritten for a first-time reader: quick start, what is and is not backed up, adding a bucket, checking that a backup works, a failure table, and a restore that also stops the snapshot timer. The concept doc says what the bucket check compares (size only) and what an exit 3 means for the next run.
- `darius snapshot status` prints the last bucket contact on its own line, so a run that made its local snapshot but missed the bucket is visible.

### Fixed

- `darius snapshot create` with `enabled = false` does nothing and exits 0. It exited 1, so the timer unit showed as failed every night.
- The number fields on the backups page no longer accept 0 (`keep` and `keep_remote` start at 1).
- Stale comments about the retired git export are gone.
- The home-manager module `services.darius` declares `darius-snapshot.service` and its timer (04:00, `snapshot.env`), as `setup --systemd` does for a checkout. Before, a Nix host had no snapshot timer.
- The NixOS VM test runs the snapshot unit for both installs. It adds its two test vigils to the store directly, because `darius vigil add` is a legacy verb that writes `.tracker/vigils/`, which `vigil sweep` does not read.

## [0.48.0] - 2026-10-01

### Added

- A follow-up button on the run page. When a question lists commands and this host can start the follow-up (checkout, profile with permissions skip, herdr running), the card offers the questions to approve, a note, and `Start follow-up on <host>`. The first press shows every line the run will be granted; the second starts it. Otherwise the card names the reason, such as `gated profile` or `no herdr`, and gives the CLI command.
- `POST /api/run/follow-up` takes `{project, run, approve, note?}`, never grant lines. Same Origin, JSON and size cap as the other write endpoints. It checks readiness again, starts `darius run follow-up ... --who "web:<who>"` detached with its output in `runs/<run>/follow-up.log`, and answers `{ok: true, pending: true}`.
- `WebContext.followUp(project, run)` says whether this host can start a follow-up now, from a dry run of the verb. It writes nothing.
- The run page shows each question's command lines as written, links a follow-up to its parent, and lists a parent's follow-ups. The run data carries `followUpOf` and `followUps`.

### Security

- The follow-up button needs a tailnet identity. A request from loopback ("this host") gets 403, since any process here, a run with `curl` too, is that viewer and may set its own Origin. The run page viewed over loopback says so instead of offering the button.
- A follow-up waits while any run of the project is running: "run <id> of <ritual> is running; a follow-up starts when no run is open". A held run does not stop it. The CLI and the page check this the same way.
- The gate reads `$'...'` and `$"..."` quoting as plain words, so `darius run $'follow-up' X` is denied like the plain line.
- The gate catches `env -i` and `env -u` inside a cluster of flags, such as `env -iu X`.
- A grant line may not start with a shell or a loader: `bash`, `sh`, `zsh`, `dash`, `fish`, `eval`, `source`, `.`, `exec`, `env`, `xargs`, `nohup`, `setsid`, `sudo`, `time`, `command` or `builtin`. Such a line runs code the operator does not see; grant the command itself. `pnpm`, `node` and `python` lines stay grantable.
- The TUI's Failed today list leaves follow-ups out, as the timer does.

## [0.47.1] - 2026-10-01

### Fixed

- A follow-up run no longer moves the ritual's due date when it completes, and its failure no longer counts as failed today. The next scheduled run gets the parent's handoff, not the follow-up's.
- A granted line passes only in the run's working dir. A follow-up's `policy.json` carries `cwd`, and the gate compares it with the hook payload's `cwd`, symlinks resolved. Elsewhere the hold list applies. The follow-up prompt says not to cd.
- `run.started` and `run.resumed` record `policy_sha`, the sha256 of `policy.json`. A `policy.json` with grants that no longer matches denies every call: "policy.json changed since the run started".
- The gate denies `darius run follow-up` in every run, whatever `may` says, under prefixes such as `env -u DARIUS_RUN`, `FOO=1`, `sudo`, `nohup`, `setsid` and `bash -c`. It also denies a line that clears `DARIUS_RUN` or `DARIUS_RUN_POLICY`.
- `run follow-up` with a gated profile names `permissions = "skip"` and `[defaults] follow_up`. With nothing granted, it says that is `run now` with a note, and gives both commands.

## [0.47.0] - 2026-10-01

### Added

- `darius run follow-up <run> [--approve N ...] [--grant LINE ...] [--note TEXT] [--headless] [--timeout S] [--dry-run] [--json] [--who W]`. It starts a new run of the ritual of a complete run, in a herdr tab, and the gate passes the command lines of the approved questions and the `--grant` lines as written. It takes the path of `run now`: lease, `max_mode`, profile, preflight, report and alerts.
- `run.started` of a follow-up carries `follow_up_of`, `approved` and `grants`; its `policy.json` carries `grants` and `follow_up_of`. The prompt gets a `## Follow-up` section after the handoff: the parent's summary, the approved questions, the operator's note, the granted lines, the parent's open items and actions.
- When the parent waits for the operator's decision, starting the follow-up acknowledges it, with the note `follow-up <run>, approved N`.
- `[defaults] follow_up` in `.darius.toml` names the profile of a follow-up; without it the ritual's profile applies.
- `run list` and `run show` mark a follow-up and its parent; the JSON rows carry `followUpOf` and `followUps`.
- `run follow-up` refuses, each with one line: a parent that is not a closed, complete ritual run; a question with no commands (use `--grant`); a line that is not one plain command; a ritual not in mode act; a mode above `max_mode`; a ritual pinned to another host; no linked checkout on this host; an open or held run of the ritual; an open follow-up of the same parent; a profile with permissions gated; herdr not running (pass `--headless`); a call from inside a run. `--dry-run` prints the grants and the tab it would open, and writes nothing.

## [0.46.0] - 2026-10-01

### Added

- Command grants in the gate. A run's `policy.json` may carry `grants`, exact command lines an operator approved, and `follow_up_of`. A shell line that equals a grant, with spaces and tabs outside quotes collapsed, passes the hold list, `may` and the report-mode verbs, as often as the run needs. Only the main session gets grants; a subagent call never does. A chain that holds a granted line is decided as before. A held run stays held.
- A grant is one plain command: one line of at most 300 characters, one part in the shell split, no redirection, no `$` or backticks, no glob, brace or `~` outside quotes, no assignment to a name like `PATH`. `policy-check` denies every call when `policy.json` holds a grant that is not.
- Result questions may list `commands`: up to 20 exact lines a yes would run, each one plain command. `run complete --outcome complete` refuses a block with a line that is not. The Result prompt explains the field and says to use a dir flag such as `pnpm -C tools`, not `cd tools && ...`.
- `run show` prints each question's command lines under it. The web run data carries them.

## [0.45.0] - 2026-10-01

### Changed

- `run complete --outcome complete` refuses findings markdown over 4000 characters, counted with the `darius-result` block cut out. The run stays open and the refused text goes to `runs/<run>/findings-rejected.md`. Failed and abandoned outcomes are unchanged.
- Result text limits are tighter: summary 240, detail 400, question 300, recommendation 200, action 200. Clipping stays silent. The Result prompt names the numbers.

### Added

- `STYLE_PROMPT`: a Style section in the run prompt, before Result. Short sentences, facts, one line per item, and no re-listing of items. The resume message points to it.
- A `## Prose` block in the darius skill, with the same rules for worklog entries, findings, handoff and vigil bodies.

## [0.44.0] - 2026-10-01

### Added

- `darius snapshot create|list|status|check|delete`: a dated `.tar.gz` of this host's store in a local folder (`~/.local/share/darius-snapshots`), with a manifest and SHA-256, and an optional copy in an S3 bucket. Retention keeps the newest 7 locally and 30 in the bucket. Large files go up in parts (multipart upload), and a failed upload is aborted.
- Snapshot settings come from the environment (`DARIUS_SNAPSHOT_*`), the status page (`snapshot.json`), `[snapshot]` in `config.toml`, and defaults, in that order. The key pair comes from `DARIUS_SNAPSHOT_ACCESS_KEY_ID` and `DARIUS_SNAPSHOT_SECRET_ACCESS_KEY`, or `snapshot-credentials` (mode 0600).
- `darius-snapshot.timer` runs the snapshot daily at 04:00. `snapshot` is a new name for `[setup] units`, installed by default. Both it and the web service read `~/.config/darius/snapshot.env`.
- The status page `/status`: the machine, the hosts that sync, and every project's last sync and counts.
- The settings page is now tabs: General, Notifications, Backups, About. `/settings/backups` holds the backup controls: run now, the snapshot list, delete, the settings with their sources (a value set by the environment is locked), the write-only key pair, and a bucket check.
- `/api/snapshots/...` on `darius serve`: the page's writes. Each request needs the page's own Origin, JSON, at most 4 KB, and passes the access check; no answer ever holds the key pair.

### Removed

- `darius export`, the `[backup]` table of `config.toml`, `darius-export.service` and `darius-export.timer`, and `export` as a name for `[setup] units`: the snapshot replaces the git backup. `setup --systemd` removes an export unit that darius wrote. An old `[backup]` table is ignored; `export` in `[setup] units` is an error. The old clone and the private repo it pushed to stay on disk and on the remote until you delete them.

### Changed

- `darius serve` is no longer read-only: the push and snapshot endpoints are its only writes.
- The S3 client has `upload(key, source)` for multipart uploads. Its other calls are unchanged.

## [0.43.0] - 2026-10-01

### Added

- `darius export [--dry-run]` mirrors this host's store into `<host>/` of a private backup git repo, writes `<host>/EXPORT.json`, commits when something changed, and pushes. Offline, the commit stays local and the verb exits 3.
- `[backup]` in `config.toml`: `repo` (required to export) and `dir` (the local clone, default `~/.local/share/darius-backup`). Without it, `darius export` exits 2.
- The export refuses when the store holds a name that looks like a secret, when the store and the config dir overlap, and when `[backup] dir` is a clone of another repo. It never copies the config dir.
- `darius-export.timer` runs `darius export` daily at 03:30 with up to 10 minutes of random delay. `setup --systemd` installs it only when `[backup] repo` is set; `export` is a new name for `[setup] units`.
## [0.42.3] - 2026-10-01

### Fixed

- In gate scope `full`, a bare shell assignment such as `NAME="value"` passes without a `may` rule, and an assignment prefix on a command is matched by the rules on that command; command substitution and assignments to names like `PATH` are still refused.
- An option that takes a value takes the next token even when it starts with `--`, and a missing value is a usage error that names the option, instead of a silent drop.
- `darius update` leaves a timer that was stopped before the update stopped, prints one line for each, and restarts the active ones; `setup --systemd --keep-stopped` does the same for setup.

## [0.42.2] - 2026-10-01

### Fixed

- The run prompt points at the skills in `.claude/skills/` at the repo root only, with no hint of a subdirectory.
- The concept doc defines a djinn as the unattended session darius starts, a runtime role, not a thing in the repo.

## [0.42.1] - 2026-09-30

### Fixed

- Markdown on the web pages joins a hard-wrapped paragraph into flowing text, as any markdown viewer does, so specs, worklogs and run findings no longer break at every source line on a phone. Two trailing spaces or a trailing backslash keep a break.

## [0.42.0] - 2026-09-30

### Added

- Each milestone has its own page, `/w/<workspace>/milestones/<id>`, read-only: its state, dates, bar and check count, a status strip of spec counts, the README, every spec with its full text, its worklogs, and every other file in its folder.
- On that page a short spec starts open; a long spec, each worklog and each file start folded, with a status line.
- A worklog belongs to a milestone when its name starts with the milestone id (`M12-...md`, the rule of the tracker's worklog index), or when one of its threads names a spec of the milestone (`<!-- spec: ... -->`).
- The open row of a milestone in the list links to its page.
- Markdown in the app shows checklist boxes (`[x]`, `[ ]`, `[~]`, `[!]`, `[-]`) and indented items.

### Changed

- Markdown in the app leaves out HTML comments on lines of their own, and an indented line that starts no item continues the list item above it.
## [0.41.2] - 2026-09-30

### Fixed

- The desktop tabs show their icons, bigger text and a gold underline on the active tab, so the nav is easy to see.

## [0.41.1] - 2026-09-30

### Fixed

- `darius sync` exits 0 when another host holds a project's lease, as `vigil sweep` does. The skip is still in the report. Both hosts' sync timers fire on the same quarter hour, so the old exit 3 marked the sync unit failed several times a day. An unreachable bucket still exits 3.

## [0.41.0] - 2026-09-30

### Added

- The web app is organised by workspace. The top bar holds the brand mark (the Overview), a workspace switcher (Overview, All workspaces, each workspace with its needs-you count, a red mark when another workspace needs you) and a settings gear. Three tabs, a bar at the bottom of a phone and a row under the top bar on a desktop: Vigils, Rituals, Milestones, with counts of what is due or late.
- Milestones, read-only from the legacy tracker: each workspace lists its milestones (In progress, Not started, Complete, Closed) with a progress bar and "103 of 143 checks done", the same numbers as the tracker index; a milestone opens in place to its specs, with a tick when all checks are done and what each depends on. A past target shows as late.
- A Settings page: theme (dark, light, follow the system), density (comfortable, compact), default workspace, show the self-test workspace, reduce motion, the notification switch (moved from the footer), and host and version. The choices live in one cookie in the browser.
- A light theme, with every text colour at 4.5:1 contrast or more on its ground; the browser's theme colour follows it.

### Changed

- URLs: `/w/<workspace>` and `/w/<workspace>/vigils|rituals|milestones`, `/vigils|rituals|milestones` and `/all` for all workspaces; `/` opens the default workspace. `/p/<project>` redirects to `/w/<project>`; ritual and run pages keep their URLs.
- The project page is now the workspace Overview. Coming up and Waiting on an event moved into the Rituals and Vigils sections.
- `darius serve` forwards the `darius-settings` cookie, and no other, to the web app, so a page renders in the chosen theme.
- Page titles read "Section · workspace | darius"; ritual and run pages show their own title again.

### Fixed

- The runs filter no longer lists the self-test workspace when it is hidden.

## [0.40.0] - 2026-09-30

### Added

- One CLI: `darius` runs every legacy tracker verb through the vendored, frozen `src/legacy/`, and `DARIUS_KINDS` decides which verbs use the store.
- `darius init` links a repo, fresh or legacy, and the install script prints the lines that lead to a working repo.
- The generated skill teaches the absorbed verbs, and its size cap is 6 KB.

### Changed

- The tests remove their temp dirs, and `scripts/test.sh` runs the suite in one temp dir it deletes.
- `darius context` is a plain unknown-command usage error, since the legacy CLI has no such verb.

### Fixed

- A run that cannot start because `claude` is not on PATH now says so and names the fix.

## [0.38.1] - 2026-09-30

### Changed

- The Makefile and `scripts/lane.sh` moved to the private workspace repo; `bun run check` runs the three gates.

## [0.38.0] - 2026-09-30

### Added

- `darius skill` prints one generated Claude Code skill for darius, and `darius --skill` is the same. It lists only the verbs a working session needs and stays under 4 KB.
- `darius skill install` writes the skill to `~/.claude/skills/darius/SKILL.md` (or under `CLAUDE_CONFIG_DIR`) and prints the path. It refuses a file there that darius did not write.
- `darius skill uninstall` removes the skill file darius wrote.
- `darius skill hook` prints a SessionStart hook to paste into Claude Code's `settings.json`. It runs `darius due --brief`.
- `darius due --brief` prints at most one line for the project in the current directory: the due and held rituals and the next command. It reads the local store only and always exits 0.
- `darius setup`, and so `darius update`, refreshes an installed skill file that darius wrote.

## [0.37.0] - 2026-09-30

### Changed

- A row says what it is once, in colour: the icon at its start (circling arrows for a ritual, a hand for a manual ritual, an eye for a vigil) and one coloured word under the title ("ritual", "manual ritual", "vigil"), with no boxes. Ritual and run pages show the same icon and word next to the state.

## [0.36.0] - 2026-09-30

### Added

- A "Next" line under the home verdict names the next ritual or vigil and when it is due, and links to it.
- A manual ritual's page explains that darius does not start it and how to give it a policy, and shows its instructions open.

### Changed

- Kinds are ritual and vigil; manual is a mark on a ritual, so a manual ritual shows both "ritual" and "manual".
- One set of state words on every page ("13 days late", "Waiting for you", "Asks you", "Failed, seen", "Complete"), in plain sans type instead of spaced capitals.
- Every list uses one row: the full title, then the chips, the state and the details, with the time at the end. Only rows that need attention get a coloured edge. Result counts are small chips.
- Empty parts do not show: zero counts in the status strips, an empty Needs you, an empty Now. The home strip says "late" instead of "overdue".
- Ritual and run titles use the sans face, so long titles stay readable. The project page's "Djinns" section is now "Latest reports", as rows.
- Imported runs in a ritual's history carry an "imported" chip.

## [0.35.0] - 2026-09-30

### Added

- Three kinds, each with a word, a colour and an icon, on every page: ritual (darius runs it, turquoise, circling arrows), manual (done by hand, rose, a hand) and vigil (a one-shot check, amethyst, an eye). The state colours keep their meaning.
- Runs carry the icon of what they belong to, in Now, Last night, Recent runs and the runs list, and the ritual and run pages show the kind next to the title.

### Changed

- The tags in Coming up read "ritual" and "manual" instead of "djinn" and "by hand", and a row shows its state as a thin rail in the state colour.
- The "vigils armed" part of the status strip carries the vigil icon.
- Titles in Coming up show in full, so two rituals that differ only at the end stay apart. The "Next:" title in the home sub line ends at a word.

## [0.34.0] - 2026-09-30

### Added

- "Coming up" on the home page and the project page: one list of every active ritual and every dated vigil, grouped by day (Overdue, Today, Tomorrow, the next 14 days, Later, No schedule). Each row says who runs it (djinn or by hand), how often, when it was last done, and its state.
- "Waiting on an event" lists the armed vigils without a due date, flagged first.
- The home sub line names what is next ("6 overdue. Next: Daily site report, tomorrow."), and the home strip counts what is due today and the armed vigils.

### Changed

- Home drops "Up next" and "Djinns": every djinn is now a row of Coming up. On a phone, Last night shows no report excerpt.
- The project page shows Coming up and Waiting on an event in place of Scheduled, By hand and Vigils. Its overdue count includes dated vigils past due.

### Fixed

- A legacy vigil whose title is in single quotes no longer shows the quotes.

## [0.33.0] - 2026-09-30

### Changed

- The home page is a phone-first dashboard for all projects. A status strip counts what needs you, what runs, what failed, what is flagged and what is overdue, and each part links to its section. "Now" lists the running runs with their live bar, and "Up next" lists the next djinns and the manual rituals that are overdue or due today.
- Needs you cards are compact: the questions show as text, and the answer and ack commands wait in a closed "Answer from a terminal" fold.
- The Home badge counts the things that need you, the same number as the home headline, not the open questions.
- The Watch gauges are gone. Timer and sync health is one line, still coloured when stale or failing.
- On a phone the project page is one column in reading order: Now, Scheduled, By hand, Vigils, Djinns, Recent runs. Rows put the state and time under the title, djinn cards drop their report excerpt, and long lists fold behind "Show more". Overdue manual rituals read "overdue 9 days".
- The runs filter is two scrolling chip rows on a phone, so the first run shows without scrolling.
- The project sheet on a phone has a backdrop, a header and a close button, and the project name in the top bar links to the project.
- A run that asks you shows its questions and the ack command before its numbers, and the numbers are a compact list.
- Page titles are smaller on a phone, and every link and button there is at least 44 px tall.

### Fixed

- The footer no longer hides behind the phone tab bar.
- The runs filter chips no longer take the styles of the status strip.
- Dates in page titles and project names in commands no longer break at their hyphens.

## [0.32.0] - 2026-09-30

### Added

- The web app can go on a phone's home screen and show push notices. It has a manifest, a new icon (a cut gem) in every size a phone asks for, and a service worker that shows a notice and opens its page on a tap. The worker has no fetch handler, so a page is never served from a cache.
- A switch in the footer turns notices on and off for each device. It registers the service worker, subscribes with the host's key and posts the subscription to `darius serve`. When push cannot work, it says why: not HTTPS, an iPhone without the Home Screen icon, notices blocked, a server without the push endpoints, or no push keys on the host (`darius push keys`).

## [0.31.0] - 2026-09-30

### Added

- Phone notifications by Web Push. `darius push keys --subject <mailto:|https:>` makes the VAPID key pair in `push.json` (0600; copy it to every host that sends), and `push status`, `push devices`, `push forget <n>`, `push test` and `push flush [--dry-run]` manage the rest. The encryption (RFC 8291) and the signature (RFC 8292) use WebCrypto; no dependency.
- `darius serve` takes the web app's subscriptions: `GET /api/push/key`, `POST /api/push/subscribe` and `/unsubscribe`. A POST must come from the page itself, as JSON, and name an https endpoint of a known push service. Devices are kept in the store, so every host can send to them.

### Changed

- Alerts (held runs, questions, failed runs, failed gate checks, failing skips) go to the subscribed devices instead of Telegram. A tap opens the run. A host without push keys or without a device sends nothing and keeps no backlog.

### Removed

- `darius alert` and the Telegram channel.

### Fixed

- The NixOS VM test runs again: its fake Claude Code prints a version, passes the gate check per harness version, and ends its run with a result block.

## [0.30.0] - 2026-09-30

### Added

- `darius serve` and the web dev server work behind a reverse proxy. `DARIUS_WEB_PROXY` names the proxy's addresses, and a request from it passes when the proxy's device header (`DARIUS_WEB_PROXY_HEADER`, default `X-Tailnet-Device`) names a device in `DARIUS_WEB_PROXY_DEVICES`. The header counts only from the proxy. `DARIUS_WEB_URL` is the address people open.
- A `Makefile` for the dev machine: `make next` runs the checkout as the next lane on port 4748 (hot reload, `demo=1`, `serve=1`) beside the installed stable lane on 4747, and `make status`, `logs`, `down`, `check`, `build`, `wt`, `release` and `update` cover the rest. Host values live in `~/.config/darius/web.env` and `next.env`.

### Changed

- The repo is public. Its examples, tests and docs use generic names (host-a, acme-web, 100.64.1.10) instead of real hosts, devices, people and projects. Private notes for a checkout go in `CLAUDE.local.md`, which git ignores.
- `scripts/install.sh` and `darius update` default to `https://github.com/AltanS/darius.git`, so an install needs no GitHub SSH key. A host keeps the source of its current clone.
- `scripts/seaweedfs-install.sh` no longer has a built-in tailnet address: it takes `DARIUS_SEAWEEDFS_TAILNET_ADDR`, else `tailscale ip -4`, and writes it to `~/.config/darius/seaweedfs.env`, which `darius-seaweedfs.service` reads. Re-run the script once on the bucket host before that unit restarts.
- `scripts/acceptance.sh` takes the legacy checkout from `DARIUS_ACCEPTANCE_REPO` and skips that step without it.

## [0.29.0] - 2026-09-30

### Added

- Telegram alerts: `darius alert setup telegram` (bot token on stdin, finds your chat, sends a test), `alert status`, `alert test`, `alert flush [--dry-run]`, `alert off`. The token stays on the host in `alerts.json` (0600) and is never printed.
- darius sends an alert when a run is held, when a complete run asks questions, when a run fails, when a gate check does not pass, and when a ritual cannot start for a failing reason. The host that wrote the event sends it, one time. A failed send is tried again up to three times.
- Alerts go out after each run-due batch, `run now` and `run resume`, and after each `darius sync`.

### Changed

- A profile may not pass `--fallback-model` to Claude Code: darius runs the model you name, or none.

## [0.28.0] - 2026-09-30

### Added

- The web page shows the vigils that only the legacy tracker holds (`<checkout>/.tracker/vigils/`), read-only and never over a vigil of the store. Before, a project with only legacy vigils showed none, although some were armed. Vigils that are due today or late come first, the rest sit behind "more armed", and closed ones show the newest ten. Operator request; the scope rule (docs/concept.md) allowed it as a fix from real use.
- A project menu in the top bar lists every project with its open questions. On a phone the tabs (Home, Runs, Projects) sit in a bar at the bottom, where a thumb reaches them.

### Changed

- The four big number blocks of the project page are one slim status strip: running, need you, vigils armed, overdue by hand. Each segment still opens what it counts.
- Vigils get their own full-width panel under Now and Scheduled. An armed vigil says Overdue or Due today when it is.

### Fixed

- The run result's metric tiles no longer inherit the style of the removed summary tiles (both used the class `tile`).

## [0.27.0] - 2026-09-30

### Added

- Home: the Running, Held and Flagged numbers of the Watch panel open what they count, and a djinn row opens its ritual anywhere you press it.
- `bun run web:dev --demo` shows demo data with every state, and `bun run web:dev` listens on the tailnet, so a phone follows each edit live (same login check as `darius serve`).

### Changed

- Project page: a Scheduled row names the state of its latest run (Complete, Failed, Running) instead of a bare square. The Vigils panel hides when no vigil is armed, and its tile then stops being a link.

## [0.26.0] - 2026-09-30

### Added

- Ritual handoff: a run's result block may carry `handoff`, a note of at most 200 characters for the next run of the same ritual. A longer note is refused, not cut. `run complete` keeps it on the ledger line.
- The next launched run of the ritual gets the note at the top of its prompt, with the questions of that run and the operator's `darius run ack --note`. Before, that note was display only and no run saw it.
- `darius run start` prints the handoff for a run by hand (`--json`: `handoff`). `ritual show`, `run show`, the ritual page, the run page and the TUI run view show it.

## [0.25.0] - 2026-09-30

### Added

- The project page opens with a dashboard head: four tiles (running, needs you, vigils, overdue), then panels for what runs now, what is scheduled and which vigils are armed. Each tile, row and djinn card opens what it shows.
- Motion for state: a running run sends out a ring and sweeps a light along its top edge, a run that waits for you breathes, and new rows rise in. `prefers-reduced-motion` turns all of it off.

### Changed

- Phone layout: a row puts its state and time on their own line under the title, so a long state no longer squeezes the title. The tiles form a two by two grid.
- The page reserves room for the scrollbar (`scrollbar-gutter: stable`), so moving between a short page and a long one no longer shifts the layout sideways.
- Manual rituals move to a "By hand" list in the rail (six shown, the rest in a fold). Scheduled checks and open vigils moved from the rail to the head of the page.

## [0.24.0] - 2026-09-30

### Added

- `darius run show <run> [--json]` prints a run's facts, its result block and its findings. A run, a session or a person can read an earlier run without looking up blob paths.
- `darius run list --json` carries each run's result counts (`result`).

## [0.23.0] - 2026-09-30

### Added

- With permissions skipped, a run may write a scratch file under `/tmp` with the Write or Edit tool, as it may with `>`. The gate refuses every other path. A gated run still has no write tools.

## [0.22.0] - 2026-09-30

### Added

- Run results. A run's findings end with one fenced `darius-result` block of JSON: status, summary, metrics, items (severity, state, group, target), questions for the operator, and actions. `darius run complete` checks it, lists every problem, and stores it apart from the markdown; the ledger line gets its counts. The run prompt shows the format with an example.
- Every run darius launches must hand in a valid result to complete. A refused hand-in keeps the run open and is kept in `findings-rejected.md`; if the run then fails, the failure keeps it. A by-hand run may hand in a result, which must then be valid.
- A complete run with questions for the operator waits on the "needs you" lists and in the batch report until `darius run ack <run> --note "<decision>"` records the decision.
- The web run page draws the result: a status banner, metric tiles, a questions card, items grouped by market and sorted by severity, and actions. Run lists show open critical and high counts and questions. The TUI shows the result on the Run screen, lists runs that ask you something under "Asks you", and `a` there records your decision.

### Changed

- An act ritual that names `Agent` is skipped as `subagents-unproven` (a failing skip) when the gate check did not prove subagents on this host. A report ritual still runs without them.

### Fixed

- `darius run complete --findings-stdin` reads the input a caller in the same process hands in, as `policy-check` does.

## [0.21.0] - 2026-09-30

### Added

- Rituals can use subagents. A ritual opts in by naming `Agent` in its `may` (`darius ritual set <slug> --may ... --may Agent`). Every tool call of a subagent then passes the darius gate with the same policy. The gate refuses a subagent that starts another subagent, a subagent with `isolation` (a remote or worktree subagent), and `darius run complete` from a subagent.
- The gate check per harness version also starts a subagent and proves that the gate judges its calls (`subagents: passed` on `harness.checked`). A ritual gets subagents only on a version whose check proved them on this host. Without that proof, the ritual runs without subagents, and the report says why.
- The run prompt says the subagent rules, and to wait for every subagent before the run is completed.
- The gate log records the subagent that made a call (`agent`).

### Upgrade note

- Checks from before 0.21.0 do not prove subagents. Run `darius harness check claude` on each runner host, or a ritual with `Agent` runs without subagents until the next Claude Code version is checked.

## [0.20.1] - 2026-09-30

### Fixed

- The text of a dry run names its warnings, such as a pending gate check ("would check claude 2.1.285 first") or a surface fallback. Before, only `--json` showed them.

## [0.20.0] - 2026-09-30

### Changed

- darius alone decides for unattended runs. A profile without `permissions`, and a ritual with no profile, now run with permissions skipped: Claude's own permission system is off, and the darius gate enforces the whole policy. The gate check per harness version (0.19.0) proves that Claude obeys the gate.
- A gated profile now passes `--permission-mode dontAsk`, so Claude refuses a call that its allowlist does not name, also in a herdr tab. Before, a gated run in a tab stopped at Claude's prompt and waited for a person.

### Upgrade note

- To keep Claude's allowlist as a second layer, set `permissions = "gated"` on a profile (`darius profile set <name> --permissions gated`).

## [0.19.0] - 2026-09-30

### Added

- A gate check per harness version. Before the first run of a new Claude Code version on a host, run-due, `run now` and `run resume` start it for real with `haiku` and permissions skipped, and prove that the darius hook blocks a `touch`. A version that did not pass skips its rituals as `harness-unchecked` (a failing skip) and is not tried again that day. The report names each check it ran.
- `darius harness check [<id>]` runs the check by hand; `darius harness list` shows the latest check per version and host. The ledger line is `harness.checked` in `_global`.
- `darius policy-check` writes each decision to `gate.jsonl` in the run dir.

### Changed

- The web pages show `harness-unchecked` and `tool-missing` skips in red, like the other failing skips.

### Upgrade note

- The first run-due after this update spends one short `haiku` call per host, to check the installed Claude Code version.

## [0.18.1] - 2026-09-30

### Fixed

- In gate scope `full` (a profile with `permissions = "skip"`, or a ritual with a skill), an output redirection to a file under `/tmp` or to `/dev/null`, and `2>&1`, no longer refuses the command. A skill that writes its step output to `/tmp` can now run unattended. Every other redirection is still refused.
- A refusal from the `may` rules names its reason, the construct or the command that no rule allows. Before, the model saw only "not allowed by the policy's may rules".

## [0.18.0] - 2026-09-29

### Added

- `darius run ack <run> [--note TEXT]` marks a failed or abandoned run as seen. It is display only: the timer still does not retry the ritual that day, and `darius run now` still re-runs it. A held, running or complete run cannot be acknowledged.
- The web pages and the TUI say what comes next for a failed run: no retry today, when the timer tries again, and the commands to re-run it or acknowledge it. Every page shows an acknowledged failure as "Failed, acknowledged" in grey.
- The TUI Run screen of a failed run has two keys: `a` acknowledges it, `n` re-runs it now in the background.
- `darius ritual set <slug> --host NAME` pins a ritual to one host. run-due and `run now` on any other host skip it as `other-host`. `--host ""` clears the pin. The pin lives in the store, not in the repo.

### Changed

- The failed-today skip in a report names the acknowledgement, or the commands to acknowledge or re-run.
- `run now`, `--dry-run` and `run resume` report every skip, so `run now` on a ritual that is off or pinned elsewhere no longer prints "nothing due".

### Upgrade note

- Update every host before you pin a ritual. A darius older than 0.18.0 cannot read a ritual with `host`, and its run-due fails for that project.

## [0.17.1] - 2026-09-29

### Changed

- `scripts/seaweedfs-install.sh` names this host's S3 identity after the host (`darius-<short name>`, or `DARIUS_LEAD_IDENTITY`), and adds client keys only for the hosts in `DARIUS_CLIENT_HOSTS`. It has no built-in host names any more. An existing identity is kept as before.
- `scripts/acceptance.sh` step 9 prints the steps to add another host (`DARIUS_SECOND_HOST`) with `darius update --hosts`, not with a clone and `setup`.

## [0.17.0] - 2026-09-29

### Added

- `scripts/install.sh` installs darius as an app in `~/.local/opt/darius`: one shallow clone per release tag in `versions/`, and a `current` link. It moves an old clone at that path to `darius.legacy-<time>` and deletes nothing.
- `darius update [vX.Y.Z] [--check] [--major]` moves this host to a release. It checks the new version, flips `current`, reruns `setup --systemd` and restarts the web page. If a check fails, it rolls back once. It records `update.json` and keeps two old versions.
- `darius update --hosts h1,h2` pushes this host's version to other hosts over your SSH. A host with the app runs its own update, and a host without it gets `install.sh`. A host that runs darius from the Nix store is refused.
- `[setup] units` in config.toml picks the units `setup --systemd` installs. setup turns off and removes the unit files it wrote for units you do not list.
- `darius ritual set <slug> --due YYYY-MM-DD` re-arms a ritual without a cadence, or pushes a cadenced one out.

### Changed

- On an app install, `setup` links `~/.local/bin/darius` to `<app>/current/bin/darius`. It replaces a link to any darius `bin/darius`, and leaves a link to anything else alone.
- `bin/darius` finds its real root, so a running process keeps its version dir when `current` flips.

### Fixed

- The status page reports a UTC offset of 0, not -0, on a host in UTC. The test failed in the Nix build sandbox.

## [0.16.1] - 2026-09-29

### Fixed

- `darius import` no longer imports a pruned run twice. When the tracker moves a run file into `_ledger.md`, the row is the same run, so it is skipped when its run file is in the source or was imported before.

## [0.16.0] - 2026-09-29

### Added
- `darius run resume <run>` goes on with a held run after the operator answered it, with the same run id and a `run.resumed` line. When this host still has the harness session, it runs `claude -p --resume <session>` with every flag again and the answers as the message; otherwise a new session gets the questions and the answers. It refuses a run that is not held, or held with no answer since the hold. The report goes to the webhook, as for `run now`.
- run-due notes each run's harness session id in `runs/<run>/session.json`, for a later resume on this host.
- `darius tui`, the Due and Run screens. Bare `darius` opens them when stdin and stdout are a terminal; in a pipe it still prints help.
- The Due screen: one numbered list over every project, held runs first, then due rituals, vigils that are due, armed or flagged, and runs that failed today.
- The Run screen: the run's facts, its findings (wrapped, scrollable) and its numbered questions with their answers. A digit answers a question of a held run, and `r` resumes it in the background, with the log in `runs/<run>/resume.log`.
- The TUI removes every control character from store text before it prints it, reads the store again on each key and every 5 s, handles resize, honours `NO_COLOR`, and restores the terminal on q, Ctrl-C, SIGTERM, SIGHUP and errors.
- The web run page shows a `run.resumed` event as "in the same session" or "in a new session".

### Changed
- `darius run answer` refuses a question number past the run's last question. Questions number on across holds.
- A profile's `args` may not carry `--resume`, `-r`, `--continue`, `-c`, `--session-id` or `--fork-session`: darius sets the session itself.

### Fixed
- A hold in a resumed run is recorded again. The gate and the herdr surface recorded only the first hold of a run.

## [0.15.0] - 2026-09-29

### Changed
- The home page is the "command board" the operator chose from three mockups (a Fable design brief, Opus mockups, Sonnet QA). One verdict in the state colour answers "does anything need me", the wide column holds only what needs you (held questions with their answer commands, a failed djinn with its report, a stuck run, a flagged vigil), and a right rail shows the Watch gauges (timer, running, held, flagged, sync) and the djinns. Each run appears once; manual rituals and the recent-runs list are gone from home, and `darius-selftest` is one footer line whose deliberate flagged vigil does not count.
- Every page uses the same frame: a 12-column grid up to 1600 px, the detail pages in an 8+4 layout with run details, rules and filters on the right, and report text at a reading width. On a phone the project links fold into a Projects menu.
- A run counts as stuck after 2 h (was 1 h).
- The status gains `utcOffset`, so clock times on the page are in the host's zone.

## [0.14.0] - 2026-09-29

### Changed
- The home-manager module no longer runs the web page unless asked: `services.darius.web.enable` defaults to `false`. With `bind = "auto"` the page listens on the tailnet, so a host now opts in to that listener, and a sync-only host needs no page. Set `services.darius.web.enable = true` on the host you look at. `darius setup --systemd` on a checkout still installs the page.

## [0.13.0] - 2026-09-29

### Changed
- The web app has a new layout, built for the questions the page must answer: does anything need me, did my djinns run and what did they find, is anything broken.
  - **Frame:** a slim top bar replaces the sidebar. Home and Runs always stay in view, and the project links scroll.
  - **Home:** one status line on top, "Needs you" only while a run is held, and a card per djinn with the headline of its latest report. Attention lists flagged vigils and runs that may be stuck. Manual rituals get one quiet line.
  - **Run page:** the report is the page. The run id and the event timeline fold away.
  - **Ritual page:** one sentence says how darius runs the ritual, then the latest report and the history. The rules fold away.
  - **Project page:** djinns, scheduled checks, vigils with anchors, recent runs. Manual rituals and closed vigils fold away.
- A run that has run for more than an hour shows as "may be stuck".
- The Home badge counts open questions, not held runs.
- On a phone: wide tables show a scroll shadow, titles wrap to two lines, and the Copy button is 44 px tall.

## [0.12.0] - 2026-09-29

### Added
- A tool check before each run: a ritual whose `may` rules name a program that the runner's PATH lacks is skipped as `tool-missing` (a failing skip), before any spend.
- The daily digest: the first unattended batch of each local day posts every notable entry, or one "all quiet" line, so a dead timer shows as a missing digest.

### Changed
- Later batches of the same day post only news (started runs and failures), not the same held run or `failed-today` skip every hour.
- `darius run now` posts its report to the webhook too (before: stdout only).

### Fixed
- `setup --systemd` puts the dir of `pnpm` on the unit PATH. The first timer run of a djinn failed because `pnpm cli` was not found.

## [0.11.0] - 2026-09-28

### Added
- The web app: a React Router app in framework mode in `web/`, with a Diablo II Act 2 theme. It has a sidebar to move between the overview, all runs, each project, each ritual (policy, instructions, runs) and each run (event timeline, findings), plus the profiles. Held runs show a copy button for the answer command.
- `darius serve` hands every page request to the app's committed server build with a `WebContext` (`src/web/api.ts`), and serves the app's static files itself. Each page gets a fresh CSP nonce, with no `unsafe-inline`.
- When a `git pull` puts another version or web build on disk, the running `darius serve` answers 503 once and exits 75, so systemd restarts it with the new code.
- `bun run web:dev` and `bun run web:build`. A test fails when the committed `web/build/` is older than its source.

### Changed
- Findings and ritual instructions are parsed into blocks (`src/web/markdown.ts`), and the app renders them as text nodes. The server-rendered HTML page is gone.
- The old run URL `/runs/<project>/<run>` redirects to `/p/<project>/runs/<run>`.
- The Nix package ships `web/build/`; the VM test renders the app.

## [0.10.0] - 2026-09-28

### Added
- The web page is reachable on the tailnet, and the tailnet is its login. For each caller darius asks `tailscale whois` who it is: only devices of an allowed login pass (`DARIUS_WEB_ALLOW`, default the owner of this host). Tagged devices and other users get 403; a failed lookup refuses. Callers on the host itself always pass. The page names who is looking.
- `--bind auto`, the new default: loopback plus this host's tailnet address, retried every 30 s until Tailscale has one. `--bind` also takes a comma list.
- The home-manager module has `services.darius.web.allow`; `services.darius.web.bind` defaults to `auto`.

### Changed
- `darius-web.service` now also listens on the tailnet address (before: 127.0.0.1 only). Set `DARIUS_WEB_BIND=127.0.0.1` in `~/.config/darius/web.env` to keep it on loopback.
- The test suite points `DARIUS_TAILSCALE` at a missing file, so no test reaches the real tailnet.

## [0.9.1] - 2026-09-28

### Fixed
- A numbered list in run findings that is broken up by sub-bullets goes on with its own numbers instead of starting at 1 again.

## [0.9.0] - 2026-09-28

### Added
- `darius serve`: this host's read-only status web page (`node:http`, no dependency). It shows the djinns (rituals that invoke a repo skill) with their last run, held runs with the exact answer command, per project the rituals, the last 20 runs with their findings, and the open vigils; `/api/status.json` has the same data. It binds 127.0.0.1:4747 by default (`--bind`, `--port`, `DARIUS_WEB_BIND`, `DARIUS_WEB_PORT`) and refuses 0.0.0.0 and `::`.
- Run findings render as markdown (headings, tables, lists, code). The text is escaped first; no raw HTML and no links reach the page.
- `setup --systemd` installs and starts `darius-web.service`, which reads `~/.config/darius/web.env`, and restarts it when its unit changed. The home-manager module has `services.darius.web` (enable, bind, port). After a code update in a checkout, restart it with `systemctl --user restart darius-web`.

## [0.8.1] - 2026-09-28

### Fixed
- The full gate splits a shell line the way the shell reads quotes: an operator inside quotes is an argument. The first djinn run had its `curl -w "... -> %{redirect_url}"` probes refused. Command substitution, redirection, a lone `&` and subshells are still refused.

## [0.8.0] - 2026-09-28

### Added
- Djinns (docs/concept.md, "Djinns"): a ritual can name a skill of its project's repo (`ritual add|set --skill NAME`). The prompt tells the harness to invoke it in the linked checkout; a skill that writes a file hands the content in as the findings.
- `darius run now <ritual> [--profile NAME]`: start one ritual unattended now, due or not, on run-due's path. A held or open run still blocks it, mode `off` refuses it, `max_mode` still caps it. The report goes to stdout.

### Changed
- A ritual that names a skill runs with the full gate and the hook on every tool, because a skill can grant tools of its own.
- In the full gate, a plain command chain (`a && b | c`) passes when a `may` rule matches every part. Lines with quotes, `$`, backticks, redirection or a lone `&` must still match one rule whole.

## [0.7.1] - 2026-09-28

### Fixed
- The gate now tells deny from hold. A call outside the policy (a command outside `may`, a file write, a subagent) is refused and the model goes on within the policy; only a `hold` pattern, a report-mode write verb, or a call after a hold holds the run. Before, with permissions skipped, the first stray command held the whole run and failed the batch.
- A herdr tab no longer gets the timer's narrowed PATH; its login shell sets its own.

## [0.7.0] - 2026-09-28

### Added
- The herdr surface: a profile with `surface = "herdr"` runs the ritual's harness in a new tab of the herdr workspace `darius-runs`, so you can watch the run and type into it. The run ends through the same protocol as a headless one.
- A harness that stops at a startup dialog (Claude Code's folder trust question) waits until someone answers it in the tab, then gets its first message. An agent that waits for input past the grace time (10 minutes) holds the run with a question naming the tab. A run past its timeout fails and its tab is closed.
- A finished run's tab stays open; the next run-due batch closes it.
- `DARIUS_HERDR` (the herdr executable) and `DARIUS_HERDR_SESSION` (a named herdr session).

### Changed
- Without a running herdr server, a herdr profile runs headless with the warning `surface-fallback: no herdr server is running` (before: always headless, as the surface was not built).
- The test suite points `DARIUS_HERDR` at a missing file, so no test can reach a live herdr.

## [0.6.0] - 2026-09-28

### Added
- Harness profiles: named presets for how a ritual's harness starts (harness, model, effort, permissions, surface, max_turns, args). `darius profile add|set|list|show` keeps them store-wide in the reserved `_global` project; a ritual picks one with `ritual add|set --profile NAME`, and a profile called `default` applies to every ritual that names none.
- `.darius.toml` `v = 2`: `[profiles.<name>]` tables override store profiles field by field, and `[defaults] ritual = "<name>"` picks the repo's default. A v1 file reads as before; an older darius refuses a v2 file, so it skips the project instead of running it with the wrong profile.
- `permissions = "skip"` for Claude Code: `--dangerously-skip-permissions`, the hook on every tool, `--disallowedTools Agent`, and the gate in `full` scope, which enforces `may` itself.
- `effort` for Claude Code (`--effort`). `args` pass extra flags; the flags darius sets or that could bypass the gate are refused.
- run-due reports each run's `profile`, `harness` and `surface`, and skips a ritual whose profile is missing or invalid as `profile-invalid` (fails the batch). A profile asking for the herdr surface runs headless with a `surface-fallback` warning until that surface ships.
- The TOML reader takes one-line string arrays and `[section.name]` headers.

### Changed
- `sync --all-projects` and run-due also sync `_global`, and create it when missing.
- run-due's dry-run text names the harness, profile and surface a ritual would start with.

## [0.5.0] - 2026-09-28

### Added
- A harness contract: run-due talks to Claude Code through an adapter (`src/harness/`) and starts it through a surface (`src/surface/`). Nothing changes for existing rituals: the claude argv and `settings.json` are the same as in 0.4.0.
- A gate preflight: before each run, run-due runs the exact hook command once with a synthetic call. A gate that does not deny it, or a policy the gate cannot read (a hold regex that does not compile), skips the ritual as `gate-broken`, before any run exists, and fails the batch. Claude Code lets a tool call through when its hook cannot start.
- `policy-check --harness <id>` (default `claude`) and `--preflight`. An unknown harness is denied.
- `policy.json` takes `gate = "full"`: the gate then enforces the whole policy for every tool call (`may` for shell and other tools, no file writes, no subagents, web only in `act` and only when named). No run uses it yet; it is for harnesses without an allowlist and for skipped permissions. In a gate shell rule, `*` never matches `;`, `&`, `|`, a newline, a backtick, `$(`, `<` or `>`.

## [0.4.0] - 2026-09-28

### Added
- `darius link`: run inside a checkout to record which dir holds its project on this host, in `~/.config/darius/links.toml`. `--list` shows every link. Moving a project to a second checkout that still exists needs `--force`.
- `.darius.toml` takes `v = 1` and an optional `max_mode = "off" | "report" | "act"`. `ritual add|set --mode` refuses a mode above it, and run-due skips such a ritual as `policy-capped` and reports it.
- `vigil sweep --daily`: each project is swept at most once per local day across every host that shares the bucket, through a lease per project and day. The sweep timer runs it, so every host may run every timer.

### Changed
- Vigil Commands run in the project's checkout on this host (the linked one, else the import's repo when it exists here), not in the store dir. A host without the checkout skips the project (`no-workdir`).
- run-due uses the same working dir for every ritual of a project. The `/home` and `/var/home` path mapping from 0.3.1 is gone: run `darius link` on a host whose checkout sits at another path.
- `.darius.toml` is parsed strictly: an unknown key, a section or a newer `v` is an error that names the file and line.
- `import` takes the project from the source repo's `.darius.toml` and refuses a different one.
- TOML keys may contain `-` or be quoted.

## [0.3.1] - 2026-09-28

### Fixed
- `setup --systemd` no longer copies the whole login PATH into the units: only the dirs that hold bash, bun, node or claude, then the usual profile and system dirs. On one host the login PATH had put a uutils coreutils dir ahead of `/usr/bin`.
- Vigil checks get the unit's PATH dirs back after the login profile, at the end. On NixOS `/etc/profile` replaces PATH, so a check could not call `darius` from a plain checkout.
- `run-due` finds a ritual's working dir before it starts a run. A dir recorded under `/var/home/<user>` is found under `/home/<user>` and the other way round. A host without the dir skips the ritual (`no-workdir`) instead of leaving an open run that blocked it on every host.

## [0.3.0] - 2026-09-28

### Added
- `flake.nix`: the darius package (Bun, or Node as `darius-node`), a dev shell, an overlay, and the home-manager module `services.darius` that declares the sync, vigil-sweep and run-due timers.
- `nix flake check`: the unit suite in the build sandbox, and a NixOS VM test that runs every unit for a home-manager install and for a checkout installed with `setup --systemd`.

### Changed
- `setup --systemd` renders the unit templates: the unit PATH comes from the login PATH plus the NixOS profile dirs, never a Nix store path; ExecStart names darius by full path.
- `setup` run from the Nix store writes no `~/.local/bin` link, and leaves unit files that home-manager manages alone.
- The credentials file may be any owner-only mode, so 0400 from sops-nix works. Group or other access is still refused.
- `scripts/run.sh` also finds Bun and Node in the NixOS profile dirs.

### Fixed
- The timers failed on NixOS: the unit PATH was a fixed Fedora PATH with no bash, node or claude (`env: 'bash': No such file or directory`, exit 127).

## [0.2.0] - 2026-09-28

### Added
- Store and ledger: item files, per-host append-only JSONL chunks, content-addressed blobs, project lock.
- Rituals, runs and due: `ritual`, `run`, `due`; due computed from the ledger, anchored to the schedule; policy flags (`--mode off|report|act`, `--may`, `--hold`, `--model`, `--max-turns`).
- Vigils that run themselves: `vigil add|list|show|close|sweep`, held-only auto-close, `gate_command`, heavy opt-in, nested-sweep guard.
- Sync to an S3-compatible bucket with a hand-rolled SigV4 client, conditional puts and a project lease.
- `import`: read-only mirror of a legacy `.tracker/` (rituals, runs, verification log).
- Unattended runner `run-due` with `claude -p` and the `policy-check` PreToolUse hook; `DARIUS_WHO` names the session in the ledger.
- `setup` (CLI link, config, systemd timers, bucket), `scripts/seaweedfs-install.sh`, `selftest` project, `scripts/acceptance.sh`.

## [0.1.0] - 2026-09-28

### Added
- Repository scaffold: `bin/darius` shim, `scripts/run.sh` (Bun or Node 22.6+), `--version` and `help`.
- Gates: oxlint with vendored anti-slop rules, TypeScript 7 strict, `node:test` suite under both runtimes.
- `docs/concept.md`: the v2 architecture and migration plan.
