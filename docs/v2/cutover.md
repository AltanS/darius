# darius v2 Cutover and Legacy Removal Guide

This checklist covers migrating an existing v0/v1 setup to the v2 Control Plane and removing legacy modules after verification. Do not remove legacy code before the operator approves cutover.

## 1. Pre-flight Checks

1. Verify all unit, contract, E2E, lint, and typecheck gates pass:
   ```bash
   bash scripts/check-version.sh
   bun run check
   bun run test:legacy
   ```
2. Validate the Bay deployment manifest:
   ```bash
   bay toml validate deploy/bay.toml.example --json
   ```
3. Run the public docs leak scanner and static site build:
   ```bash
   python3 scripts/build_docs_site.py --check-leaks --out site
   ```

## 2. Database and Tracker Migration

1. Provision PostgreSQL 17 with nightly backups (`[needs.postgres]` in `bay.toml`).
2. Apply numbered SQL migrations from `sql/v2/` using `bun src/v2/migrate.ts` (configured as the Bay `release` hook).
3. Run the lossless tracker tree importer (`importTrackerTree` in `src/v2/tracker/migrate-from-tree.ts`) for each workspace.
4. Run `verifyTrackerMigrationParity` for every imported workspace and confirm zero mismatches across active milestones, archived milestones, specs, checks, and worklog threads.
5. Export a markdown backup snapshot (`exportTrackerSnapshotMarkdown`) before switching active writers.

## 3. Control Plane and Worker Rollout

1. Configure `PROXY_IPS`, `ALLOWED_HOSTS`, `ALLOWED_DEVICES`, and `VAULT_MASTER_KEY_HEX` on the Bay Control Plane.
2. Verify `/healthcheck` returns HTTP 200 and unauthenticated `/v2/dashboard` fails closed with HTTP 403.
3. Verify one worker WebSocket connection stays idle past 10 minutes through the tailnet ingress with 25-second heartbeats.
4. Register workspace API keys and spend caps via `darius console` (`/auth`) or `POST /v2/keys`.
5. Connect the Collie v2 bridge (`src/v2/collie/`) and confirm first-answer-wins parity between `/v2/ui` and Collie Hill.

## 4. Operator Approval Gate

Before deleting any v0/v1 code or retiring legacy cron units, confirm:

- All scheduled rituals and vigils run on v2 workers for at least 48 hours without unexpected Candles.
- DuckDB Parquet event flushes land cleanly in object storage and `POST /v2/memory/query` returns expected rows.
- Operator explicitly approves legacy removal.

## 5. Post-Approval Legacy v0/v1 Removal Checklist

Once approved by the operator, delete the retired v0/v1 subsystems in a dedicated cleanup release:

- Shell command regex gatekeeper: `src/harness/gate.ts` and `src/harness/gate-words.ts` plus their legacy tests.
- Peer-to-peer S3 chunk sync, lease locks, and conflict merge machinery.
- Split host-local run state and legacy markdown tracker write paths.
- Legacy systemd/launchd timer units replaced by the central v2 scheduler.
