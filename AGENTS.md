# AGENTS.md: darius

Contributor and coding-agent rules for `AltanS/darius`.

## Rules

- **Public repository.** Never add real hostnames, tailnet domains (`*.ts.<domain>.com` or `*.ts.net`), private project slugs, fleet names, or secrets. Run `python3 scripts/build_docs_site.py --check-leaks --out /tmp/darius-site` before releasing.
- **Zero runtime dependencies.** `package.json` has zero runtime dependencies (`devDependencies` only). Node >= 22.6 and Bun >= 1.1 run TypeScript directly without a build step. Only `web/` (v1 UI) has a build step (`bun run web:build`).
- **Frozen legacy tracker.** Treat `src/legacy/` as read-only unless explicitly asked. Fix bugs in `src/v2/`, `src/core/`, or `src/cli/`.
- **Prose style.** Use plain, short sentences in active voice. Use zero em dashes.
- **Keep docs lean.** Never copy code-derivable route lists, schema columns, env var tables, or CLI flag dumps into Markdown. Update `src/v2/contracts/env-spec.ts` and `scripts/export_docs_ref.ts` so references stay generated from source.

## Source layout

- `src/v2/main.ts`, `src/v2/server.ts`, `src/v2/migrate.ts`: Control Plane entrypoints and startup wiring.
- `src/v2/control-plane/`: HTTP/WS router, Postgres store, fail-closed auth, passkeys, model routing, scheduler, Run Journal, and external write executor.
- `src/v2/worker/`: Outbound worker daemon, rootless Podman `container` sandbox driver, capability proxy, repo discovery, and git worktree runner.
- `src/v2/web/`: Server-rendered `/v2/ui` and phone-first `/v2/ui/approve` dashboard.
- `src/v2/console/` (plus `src/cli/console.ts`, `src/cli/pair.ts`, `src/cli/vault.ts`, `src/v2/qr.ts`): Interactive TUI console, QR pairing, and QR vault push.
- `src/v2/mcp/` (plus `src/cli/mcp.ts`): Unified MCP server over stdio (`darius mcp`) and Streamable HTTP (`POST /v2/mcp`), tool catalog, and on-demand skills.
- `src/v2/tracker/`: Lossless local-to-remote tracker importer, parity checker, and markdown snapshot exporter.
- `src/v2/contracts/`: Zero-dependency types, validators, `OPERATION_SCOPE`, `CONSOLE_SLASH_COMMANDS`, `DARIUS_V2_ENV_SPECS`, and event schemas.
- `sql/v2/`: Numbered PostgreSQL 17 migrations (`001_...` through `009_...`) and `duckdb_views.sql`. **Never edit an already-applied migration; always add the next numbered file.**
- `src/core/`, `src/cli/`, `src/harness/`, `src/runner/`: CLI registry, `.darius.toml` marker v3 parser, and legacy local v1 commands.
- `scripts/export_docs_ref.ts`: Exports `schemaVersion: 1` reference JSON from code contracts.
- `scripts/build_docs_site.py`: Zero-dependency static docs builder and public-repo leak scanner.

## Core invariants

- **Zero raw keys on workers.** Provider keys live encrypted in Control Plane Postgres (`workspace_keys`, AES-256-GCM via `VAULT_MASTER_KEY_HEX`). Workers proxy model turns through `POST /v2/worker/llm-step`.
- **Three-scope authorization.** `read`, `order`, and strictly human-only `approve`. MCP never exposes `approve` actions.
- **No silent local writes in remote mode.** `darius mcp --remote-only` refuses local v1 writes (`remote_only_mode`).
- **Fail-closed sandbox driver.** Workers fail closed if `podman` is absent unless `DARIUS_ALLOW_UNSAFE_LOCAL_TEST_DRIVER=1` is set in tests.

## Verification

```bash
bash scripts/check-version.sh
bun run check
bun run test:legacy
bun scripts/export_docs_ref.ts --out /tmp/darius-ref && rm -rf /tmp/darius-ref
python3 scripts/build_docs_site.py --check-leaks --out /tmp/darius-site && rm -rf /tmp/darius-site
```

## Versioning

Any change under `src/`, `scripts/`, or `bin/` requires bumping `package.json`, `src/version.ts`, and `CHANGELOG.md` in lockstep. `bash scripts/check-version.sh` enforces parity. Never leave a local `v*` tag unpushed if you create one.
