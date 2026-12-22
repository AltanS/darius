# darius v2 Cutover and Legacy Removal Guide

This checklist covers migrating a v0/v1 setup to the v2 Control Plane and retiring legacy modules after verification. Keep legacy v0/v1 code intact until the operator approves cutover.

## 1. Pre-flight Checks

1. Run build, typecheck, version, and legacy test gates:
   ```bash
   bash scripts/check-version.sh
   bun run check
   bun run test:legacy
   ```
2. Validate the Bay manifest template and run the public docs leak check:
   ```bash
   bay toml validate deploy/bay.toml.example --json
   python3 scripts/build_docs_site.py --check-leaks --out site
   ```

## 2. Database and Tracker Migration

1. Provision PostgreSQL 17 with nightly backups (`[needs.postgres]` in `bay.toml`).
2. Apply all numbered migrations in `sql/v2/` via `bun src/v2/migrate.ts` (the Bay `release` hook).
3. Push each workspace's tracker tree losslessly (works for store-mode checkouts and legacy `.tracker/` repos):
   - Via MCP: read skill `migrate-v2` (or prompt `migrate-v1-to-v2`), inspect with `darius_root`, then call `darius_v2_push_tracker` (`dryRun: true` first).
   - Via CLI:
     ```bash
     darius v2 push-tracker --dry-run
     darius v2 push-tracker --project <slug>
     darius v2 push-tracker --all-projects
     ```
     Pass `--as <valid-slug>` when no `.darius.toml` exists or the project name breaks the v2 slug rule. If the workspace does not exist yet on an approval-gated Control Plane (`APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1`), the CLI exits `3` with a `/v2/ui?adopt=<slug>` link (and QR handoff on single-project runs). Approve adoption on the approver device and re-run the push. During coexistence, v1 stays the writer; re-pushing overwrites matching slugs and checks milestone slug-set parity.
4. Export markdown backups for every workspace before switching writers:
   ```bash
   darius v2 export-markdown --all-workspaces --out ./tracker-backup
   ```
5. Switch stdio MCP clients to `--remote-only` so the Control Plane becomes the sole active tracker writer:
   ```bash
   darius mcp --url https://darius.example.internal --remote-only
   ```

## 3. Control Plane, Model Routing, and Worker Rollout

1. Configure `PROXY_IPS`, `ALLOWED_HOSTS`, `ALLOWED_DEVICES`, approval mode (`APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1`), and vaulted `VAULT_MASTER_KEY_HEX` on Bay (see [`bay-deploy.md`](bay-deploy.md)).
2. Verify `GET /healthcheck` returns HTTP 200 and unauthenticated requests fail closed (401 without credentials, 403 for disallowed host or device).
3. Connect operators with `darius pair` or `darius console`, store vaulted provider keys, and verify live discovery with `GET /v2/models` or `/model available`.
4. Approve needed trusted model overrides and verify resolution via `/model resolve`.
5. Start Machine Workers (`bun src/v2/worker/main.ts`), confirm they report online with expected drivers and discovered repos in `GET /v2/workers`, and verify one idle worker WebSocket survives past 10 minutes through your tailnet ingress.
6. Connect the Collie v2 bridge (`src/v2/collie/`) and confirm first-answer-wins parity between `/v2/ui` and Collie Hill.

Keep v2 scheduled jobs disabled for active v1 rituals until the 48-hour shadow soak begins.

## 4. Operator Approval Gate

Before deleting any v0/v1 code or retiring legacy cron units, confirm:

- All scheduled rituals and vigils run on v2 workers for at least 48 hours without unexpected Candles or double-runs.
- DuckDB Parquet event flushes land cleanly in object storage and `POST /v2/memory/query` returns expected rows across all five views in `sql/v2/duckdb_views.sql`.
- The operator explicitly approves legacy removal.

## 5. Post-Approval Legacy v0/v1 Removal Checklist

After approval, remove retired v0/v1 subsystems in a dedicated cleanup release:

- Shell command regex gatekeeper: `src/harness/gate.ts` and `src/harness/gate-words.ts` plus their legacy tests.
- Peer-to-peer S3 chunk sync, lease locks, and conflict merge machinery.
- Split host-local run state and legacy markdown tracker write paths.
- Legacy systemd/launchd timer units replaced by the central v2 scheduler.
