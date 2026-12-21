# darius v2 Cutover and Legacy Removal Guide

This checklist covers migrating an existing v0/v1 setup to the v2 Control Plane and removing legacy modules after verification. Legacy v0/v1 code stays intact until the operator explicitly approves cutover.

## 1. Pre-flight Checks

1. Verify all unit, contract, E2E, lint, and typecheck gates pass:
   ```bash
   bash scripts/check-version.sh
   bun run check
   bun run test:legacy
   ```
2. Validate the Bay deployment manifest template:
   ```bash
   bay toml validate deploy/bay.toml.example --json
   ```
3. Run the public docs leak scanner and static site build:
   ```bash
   python3 scripts/build_docs_site.py --check-leaks --out site
   ```

## 2. Database and Tracker Migration

1. Provision PostgreSQL 17 with nightly backups (`[needs.postgres]` in `bay.toml`).
2. Apply numbered SQL migrations from `sql/v2/` (`001_initial.sql` through `006_job_instructions.sql`) using `bun src/v2/migrate.ts` (configured as the Bay `release` hook).
3. Migrate each workspace's tracker tree losslessly:
   - MCP guided workflow: call `darius_skill_get` with `skill: "migrate-v2"` (or MCP prompt `migrate-v1-to-v2` / resource `darius://skills/migrate-v2`), then inspect with `darius_root` and push with `darius_v2_push_tracker` (`dryRun: true` first, then live push).
   - CLI push (works directly for both v1 store-mode checkouts and legacy git-mode `.tracker/` repos, without running `darius onboard` or `darius migrate` first):
     ```bash
     darius v2 push-tracker --dry-run
     darius v2 push-tracker --project <slug>
     darius v2 push-tracker --all-projects
     ```
     Pass `--as <valid-slug>` when the repo has no `.darius.toml` or its v1 project name does not match the v2 slug rule. When `REQUIRE_PASSKEY_APPROVE=1` is enabled and the workspace does not exist on the Control Plane yet, the CLI exits `3` with a direct `/v2/ui?adopt=<slug>` link; click **Adopt with Passkey** in Lut Gholein `/v2/ui` (or enroll your first passkey under `/v2/ui/settings/models#passkeys`), then re-run `darius v2 push-tracker --project <slug>`. During coexistence, v1 stays the writer for a migrated workspace until cutover: re-pushing overwrites v2 rows for matching slugs with local v1 state and verifies full milestone slug-set parity.
   - Programmatic push: `pushTrackerTreeToControlPlane` (`src/v2/tracker/push-to-remote.ts`) validates local parity before network calls, looks up `GET /v2/workspaces/:ws` (preserving existing workspace settings), uploads atomically (`POST /v2/workspaces/:ws/tracker/import`), and checks milestone slug-set parity (`GET /v2/workspaces/:ws/milestones`).
   - Local store check: `importTrackerTree` and `verifyTrackerMigrationParity` in `src/v2/tracker/migrate-from-tree.ts` verify zero mismatches across active milestones, archived milestones, specs, checks, and worklog threads.
4. Export markdown backup snapshots for every workspace before switching active writers:
   ```bash
   darius v2 export-markdown --all-workspaces --out ./tracker-backup
   ```
5. Switch global stdio MCP clients to `--remote-only` (`darius mcp --url https://darius.example.internal --remote-only`) so the Control Plane becomes the sole active tracker writer.

## 3. Control Plane, Model Routing, and Worker Rollout

1. Configure `PROXY_IPS`, `ALLOWED_HOSTS`, `ALLOWED_DEVICES`, and the `VAULT_MASTER_KEY_HEX` secret on the Bay Control Plane.
2. Verify `GET /healthcheck` returns HTTP 200 and unauthenticated requests to `/v2/dashboard` fail closed (HTTP 401 without credentials, HTTP 403 for disallowed host or device).
3. Point `darius console` at the Control Plane (`/db remote https://darius.example.internal`), store workspace or global provider API keys via `/auth` or `POST /v2/keys`, and verify live upstream catalog discovery via `GET /v2/models` or `/model available`.
4. Approve any needed trusted model overrides via `/model` or `POST /v2/workspaces/:ws/model-overrides`, and verify resolution with `/model resolve` or `POST /v2/workspaces/:ws/model-resolve`.
5. Start Machine Workers (`bun src/v2/worker/main.ts`), confirm they appear online with expected drivers in `GET /v2/workers` and `/workers`, and verify one idle worker WebSocket stays connected past 10 minutes through the tailnet ingress with 25-second heartbeats.
6. Connect the Collie v2 bridge (`src/v2/collie/`) and confirm first-answer-wins parity between `/v2/ui` and Collie Hill.

## 4. Pre-Cutover Readiness Note

Machine Workers (`src/v2/worker/main.ts`) execute Task Djinn runs through the Control Plane LLM proxy (`POST /v2/worker/llm-step`, zero raw keys on workers), advertise discovered local repositories for per-worker repo-affinity routing (`004_worker_repos.sql`), enforce fail-closed `container`/`microvm` sandboxes, and record AAD-encrypted Run Journals (`005_m4_membrane.sql`).

Keep v2 scheduled jobs at `0` for active v1 rituals during coexistence until you begin the 48-hour shadow soak.

## 5. Operator Approval Gate

Before deleting any v0/v1 code or retiring legacy cron units, confirm:

- All scheduled rituals and vigils run on v2 workers for at least 48 hours without unexpected Candles or double-runs.
- DuckDB Parquet event flushes land cleanly in object storage and `POST /v2/memory/query` returns expected rows across `v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, and `v_vigil_latest`.
- Operator explicitly approves legacy removal.

## 6. Post-Approval Legacy v0/v1 Removal Checklist

Once approved by the operator, delete the retired v0/v1 subsystems in a dedicated cleanup release:

- Shell command regex gatekeeper: `src/harness/gate.ts` and `src/harness/gate-words.ts` plus their legacy tests.
- Peer-to-peer S3 chunk sync, lease locks, and conflict merge machinery.
- Split host-local run state and legacy markdown tracker write paths.
- Legacy systemd/launchd timer units replaced by the central v2 scheduler.
