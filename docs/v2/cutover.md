# Migrating from v1 to v2

Move an existing v1 local-store or `.tracker/` git workspace into a live Darius v2 Control Plane without losing milestones, specs, checks, or worklogs.

## 1. Deploy and migrate Postgres

Start a v2 Control Plane backed by PostgreSQL 17 and apply schema migrations (`bun src/v2/migrate.ts`). See [Self-Hosting Control Plane & Workers](self-hosting.md).

## 2. Dry-run and push local tracker trees

Validate local parsing and parity before touching the network, then push one project or all linked projects:

```bash
darius v2 push-tracker --dry-run
darius v2 push-tracker --project my-app
darius v2 push-tracker --all-projects
```

- Single-project pushes reuse existing workspaces, import atomically, and confirm milestone slug-set parity.
- When `APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1` gates workspace creation, missing workspaces exit `3` with a `/v2/ui?adopt=<slug>` confirmation link (plus a terminal QR code on interactive runs).
- Keep a portable Markdown backup at any time with `darius v2 export-markdown --all-workspaces --out ./tracker-backup`.

## 3. Cut over MCP clients to `--remote-only`

Update Claude Code, Codex, and other MCP clients to run:

```bash
darius mcp --url https://darius.example.internal --remote-only
```

With `--remote-only` (or `DARIUS_MCP_REMOTE_ONLY=1`), tracker calls route solely to Postgres and local v1 writes fail closed (`remote_only_mode`).

## 4. Retire legacy v1 services

Once workspaces are verified in `/v2/ui` and workers show `online` in `darius console --exec "/workers"`:

1. Disable legacy host timers and services (`darius-run-due.timer`, `darius-sync.timer`, `darius-snapshot.timer`, `darius-web.service`, and any SeaweedFS container).
2. Remove retired `.tracker/` folders from git repos once Markdown backups are archived.
3. Keep the v1 Operator Approval Gate (`src/harness/gate.ts`) and local v1 CLI commands undisturbed in the codebase until legacy v1 retirement is scheduled.
