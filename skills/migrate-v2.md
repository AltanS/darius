---
name: darius-migrate-v2
description: Migrate a local darius v1 tracker tree (store mode or git mode) losslessly into a darius v2 Control Plane with dry-run parity, passkey adoption, and coexistence checks.
allowed-tools: Bash
---

# Migrate a Local v1 Tracker Tree to darius v2

Use this procedure to push local v1 milestones, specs, verification checks, and worklog threads into a live darius v2 Control Plane without modifying local v1 state. Works from either store mode (no `.tracker` path in the checkout) or git mode (a `.tracker/` folder in git), without running `darius onboard` first.

## Rules

- Never edit `~/.local/share/darius` by hand and never scan arbitrary folders on disk.
- Never pass API keys or tokens on a command line. The stored console token is sent only to the matching Control Plane origin in `v2-console.json`.
- Never bypass human passkey step-up or create workspaces autonomously when `REQUIRE_PASSKEY_APPROVE=1` is active. Hand the exact `/v2/ui` link to the human operator.
- Never disable legacy v1 timers or delete v1 state until the human operator approves cutover.

## Step 1: Inspect the local layout

Run `darius_root` (MCP) or `darius root --json` (CLI) from the target repository:

```bash
darius root --json
```

Read `mode`, `trackerRoot`, and `project`:

- `store`: `.darius.toml` lists `milestone` in `kinds`. The tree lives in the darius store and the checkout has no `.tracker` path.
- `git`: Git mode with a `.tracker/` folder in git. You can push it directly without converting to store mode first.
- `none`: No tracker tree in this directory. Check umbrella hints (`belowProjects` / `nearbyProjects` in `darius_root`, or the child folder hint from `darius root`) and move into the child repo or pass `--project <name>`.

## Step 2: Dry-run local validation first

Validate local tracker parsing, spec/worklog counts, and schema structure before touching the network. Call `darius_v2_push_tracker` with `dryRun: true` or run:

```bash
darius v2 push-tracker --dry-run
darius v2 push-tracker --project acme-web --dry-run
```

Confirm that `ok: true` and review the milestone, spec, check, and worklog counts. Fix any malformed local milestone or spec files before pushing. Remote slug-set parity is verified on the live push in Step 6.

## Step 3: Check Control Plane workspace registration

Inspect whether the target slug already exists on the Control Plane:

- Call `darius_workspace_get` with `workspace: "<slug>"` (or `darius_workspaces_list`).
- A registered workspace returns `registered: true`. Pushing reuses it without overwriting workspace settings, icon, isolation driver, or spend caps.
- An unregistered repository discovered on connected machine workers appears in `unregisteredWorkerRepos` (with `discoveredOnWorkers: true` and its `adoptUrl`).
- If the local project name is not a valid v2 workspace slug (lowercase ASCII letters, digits, `.`, `_`, `-`, max 64 chars, not starting with `ws_`), pick a clean target slug and pass `asSlug` / `--as <valid-slug>`.

## Step 4: Handle human workspace adoption (device-split or passkey)

If the workspace does not exist yet on a Control Plane with `APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1`, pushing refuses cleanly (`code: "approver_device_required"` or `code: "passkey_required"`, CLI exit `3`) and returns:

- `adoptUrl`: `<control-plane-origin>/v2/ui?adopt=<slug>`
- `passkeysUrl`: `<control-plane-origin>/v2/ui/settings/models#passkeys` (when passkey step-up is enabled)

Stop and hand the exact link to the human operator:

1. If `code` is `passkey_required` and `credentialsCount` is `0`, ask the operator to enroll their first passkey at `passkeysUrl`.
2. Ask the operator to open `adoptUrl` from an approver device and tap **Adopt** (or **Adopt with Passkey**).
3. Wait for the operator to confirm adoption, then re-run Step 5.

## Step 5: Execute the idempotent push

Run `darius_v2_push_tracker` (MCP) or:

```bash
darius v2 push-tracker --project acme-web
darius v2 push-tracker --project Legacy_Name --as acme-web
darius v2 push-tracker --all-projects
```

- Pushing is read-only against local v1 files and atomic on the Control Plane (`POST /v2/workspaces/:ws/tracker/import`).
- Never run mutating pushes inside an unattended ritual or sandboxed run (`DARIUS_RUN` / mask refuses it).

## Step 6: Verify milestone slug-set parity

Check the returned result:

- Confirm `ok: true`, `parityOk: true`, `missingRemoteSlugs: []`, and `extraRemoteSlugs: []`.
- Confirm `remoteMilestoneTotal` matches `imported.milestones`.
- Spot-check the remote workspace via `darius_milestones_list` (with `workspace: "<slug>"`) or `/v2/ui/w/<slug>`.

## Step 7: Coexistence and cutover readiness

- **Coexistence writer rule:** Local v1 remains the authoritative writer for migrated workspaces until cutover. Re-pushing is safe and idempotent; it overwrites v2 rows for matching slugs with current local v1 state.
- **No double runs:** Keep v2 scheduled jobs at `0` for active v1 rituals while v1 timers (`darius-run-due`, `darius-vigil-sweep`) remain enabled.
- **Cutover readiness:** Follow `docs/v2/cutover.md` (48-hour shadow soak, verified Candles, verified DuckDB Parquet flushes, and explicit human operator approval) before retiring v1 timers or switching the writer to v2.
