---
name: darius-migrate-v2
description: Migrate a local darius v1 tracker tree (store mode or git mode) losslessly into a darius v2 Control Plane with dry-run parity, device-split or passkey adoption, markdown export, and remote-only MCP cutover.
allowed-tools: Bash
---

# Migrate a Local v1 Tracker Tree to darius v2

Push local v1 milestones, specs, checks, and worklog threads into a live darius v2 Control Plane without modifying local v1 state. Works from store mode (no `.tracker` path in the checkout) or git mode (a `.tracker/` folder in git), without running `darius onboard` first.

## Rules

- Never edit `~/.local/share/darius` by hand or scan arbitrary folders on disk.
- Never pass API keys or tokens on a command line. Stored console tokens go only to the matching origin in `v2-console.json`.
- Never bypass human approvals when `APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1` is active. Hand the link (or terminal QR code) to the operator.
- Never disable legacy v1 timers or delete v1 state until the operator approves cutover.

## Step 1: Inspect the local layout

Run `darius_root` (MCP) or `darius root --json` (CLI) from the target repo:

- `store`: `.darius.toml` lists `milestone` in `kinds`; the checkout has no `.tracker` path.
- `git`: Git mode with a `.tracker/` folder in git; push it directly.
- `none`: Check `belowProjects` / `nearbyProjects` in `darius_root` and move into the child repo or pass `--project <name>`.

## Step 2: Dry-run local validation

Call `darius_v2_push_tracker` with `dryRun: true` or run:

```bash
darius v2 push-tracker --dry-run
darius v2 push-tracker --project acme-web --dry-run
```

Confirm `ok: true` and review the counts. Fix malformed local milestone or spec files before pushing.

## Step 3: Check Control Plane workspace registration

Call `darius_workspace_get` (or `darius_workspaces_list`).

- Registered workspaces (`registered: true`) are reused without overwriting settings, icon, isolation driver, or spend caps.
- Unregistered repos found on connected workers appear in `unregisteredWorkerRepos` with their `adoptUrl`.
- If the local project name is not a valid v2 slug (lowercase ASCII, digits, `.`, `_`, `-`, max 64 chars, not starting with `ws_`), pass `asSlug` / `--as <valid-slug>`.

## Step 4: Handle human workspace adoption

If the workspace does not exist yet and `APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1` blocks creation, pushing exits `3` (`code: "approver_device_required"` or `code: "passkey_required"`) with:

- `adoptUrl`: `<origin>/v2/ui?adopt=<slug>`
- `passkeysUrl`: `<origin>/v2/ui/settings/models#passkeys` (when passkeys are enabled)

On an interactive TTY, a single-project `darius v2 push-tracker --project <slug>` also prints a terminal QR code pointing to `/v2/ui/approve?action=adopt-workspace&slug=<slug>`.

1. If `code` is `passkey_required` and `credentialsCount` is `0`, ask the operator to enroll a passkey at `passkeysUrl`.
2. Ask the operator to scan the QR code or open `adoptUrl` on an approver device and confirm adoption.
3. Re-run Step 5 after confirmation.

## Step 5: Execute the idempotent push

Call `darius_v2_push_tracker` or run:

```bash
darius v2 push-tracker --project acme-web
darius v2 push-tracker --all-projects
```

Pushing is read-only locally and atomic on the Control Plane (`POST /v2/workspaces/:ws/tracker/import`). Unattended ritual runs refuse mutating pushes.

## Step 6: Verify parity

Confirm `ok: true`, `parityOk: true`, `missingRemoteSlugs: []`, `extraRemoteSlugs: []`, and that `remoteMilestoneTotal` matches `imported.milestones`. Spot-check with `darius_milestones_list` or `/v2/ui/w/<slug>`.

## Step 7: Coexistence, export, and cutover

- **Coexistence writer rule:** v1 stays the writer until cutover. Re-pushing overwrites v2 rows for matching slugs with local v1 state.
- **No double runs:** Keep v2 scheduled jobs at `0` for active v1 rituals while v1 timers stay enabled.
- **Markdown backup:** Run `darius v2 export-markdown --all-workspaces --out ./tracker-backup` to snapshot v2 workspaces to markdown anytime.
- **Cutover:** Follow `docs/v2/cutover.md`. After operator approval, switch MCP clients to sole-writer mode (`darius mcp --remote-only` or `DARIUS_MCP_REMOTE_ONLY=1`) before retiring v1 timers or local stores.
