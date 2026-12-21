# Deploying the darius v2 Control Plane on Bay

This guide describes the generic deployment contract for running the darius v2 Control Plane (`bun src/v2/main.ts`) as a single tailnet-secured service on Bay. Copy [`deploy/bay.toml.example`](../../deploy/bay.toml.example) into your private deployment repo and fill in your own fleet values.

## 1. Database and zero-downtime migrations

- Declare `[needs.postgres]` in `bay.toml` to provision an isolated PostgreSQL 17 database and user with nightly backups. Bay injects `DATABASE_URL` into the container.
- For point-in-time recovery on a dedicated database, Bay also supports `[services.postgres.backup] pitr = "7d"`.
- Declare `release = "bun src/v2/migrate.ts"` in `bay.toml`. Bay runs the release command once in a one-shot container of the new image before swapping traffic. A non-zero exit keeps the previous container serving.
- All schema migrations live under `sql/v2/` (`001_initial.sql` through `008_handoff_hardening.sql`). `applyMigrations` tracks SHA-256 digests in `schema_migrations` and refuses altered historical migrations. `src/v2/main.ts` also applies pending migrations idempotently on boot when `DATABASE_URL` is set.

## 2. Environment variables and secrets

`src/v2/main.ts` parses configuration fail-closed when `NODE_ENV=production`:

- `NODE_ENV=production`: enables fail-closed checks requiring `PROXY_IPS`, `ALLOWED_HOSTS`, and `ALLOWED_DEVICES`.
- `HOST` (default `0.0.0.0`) and `PORT` (default `4747`): bind address and listen port.
- `DATABASE_URL`: PostgreSQL 17 connection string (injected by `[needs.postgres]`). Without it, the server falls back to an in-memory store.
- `PROXY_IPS`: comma-separated IP addresses of the tailnet identity proxy allowed to inject `X-Tailnet-Device`. IPv4-mapped IPv6 addresses (`::ffff:...`) normalize automatically.
- `ALLOWED_HOSTS`: comma-separated Host header allowlist (for example `darius.example.internal`). Requests with any other Host fail closed with HTTP 403.
- `ALLOWED_DEVICES`: comma-separated tailnet device names allowed authenticated access (for example `workstation-1,laptop-1,phone-1`).
- `APPROVER_DEVICES`: recommended subset of `ALLOWED_DEVICES` granted human `approve` scope (for example `phone-1`). With `REQUIRE_PASSKEY_APPROVE=0` (device-split approval architecture), workstations and workers stay capped at `order` scope (zero passkey friction on the approver device, and non-approver devices receive structured `approver_device_required` guidance with `/v2/ui` links).
- `VAULT_MASTER_KEY_HEX`: 64 hex characters (32 bytes) used for AES-256-GCM encryption of vaulted provider API keys (`workspace_keys`) and AAD-bound Run Journal blobs. Set this via Bay secrets, never in `bay.toml`. It is required for `POST /v2/keys` and live `GET /v2/models` provider discovery.
- `REQUIRE_PASSKEY_APPROVE` (`0` for device-split approvals, or `1` to additionally enforce FIDO2/WebAuthn passkey step-up), `WEBAUTHN_RP_ID`, and `PASSKEY_BOOTSTRAP_SECRET` (vaulted secret, only needed when enrolling the first passkey under `REQUIRE_PASSKEY_APPROVE=1`): optional WebAuthn passkey step-up (`ES256`/`EdDSA`) on all human `approve` actions and workspace creation (`POST /v2/workspaces`), with browser enrollment and revocation at `/v2/ui/settings/models#passkeys`.
- `DARIUS_S3_BUCKET`, `DARIUS_S3_REGION`, `DARIUS_S3_ENDPOINT` (optional, defaults to `https://s3.<region>.amazonaws.com`), `DARIUS_S3_EVENTS_PREFIX` (default `darius/events/`), `DARIUS_S3_FLUSH_INTERVAL_MS` (default `300000`), and vaulted secrets `DARIUS_S3_ACCESS_KEY_ID` / `DARIUS_S3_SECRET_ACCESS_KEY`: enable periodic and on-demand (`POST /v2/memory/flush`) Hive-partitioned ZSTD Parquet uploads using the pinned DuckDB CLI bundled in `Dockerfile`.
- `BAY_WRITE_ALLOWED_DOMAINS`: optional comma-separated external target domains allowed for single-use human-approved `POST /v2/approvals/:id/execute` writes.

## 3. Tailnet identity gate (`X-Tailnet-Device`)

Human operator actions (`approve` scope) rely on Bay's tailnet identity proxy:

- Bay attaches `tailnet-identity@file` only to `[tailnet.routes.<name>]` entries configured with `identity = true`, not to direct `access.mode = "tailnet"` app routers.
- Expose the Control Plane on its box tailnet port, route traffic through `[tailnet.routes.darius]` with `identity = true`, and allow the proxy box to reach that port in your tailnet ACL.
- `GET /healthcheck` responds with HTTP 200 for health probes. Every other route (`/`, `/v2/*`) checks `ALLOWED_HOSTS` first, then accepts either a valid scoped Bearer token (`api_tokens`) or a verified `X-Tailnet-Device` header from `PROXY_IPS` matching `ALLOWED_DEVICES`.

## 4. Long-lived worker WebSockets and worker environment

- Machine Workers run `bun src/v2/worker/main.ts` and connect outbound to `/v2/ws/worker` over the tailnet. Workers never self-schedule; the Control Plane runs the single central scheduler (`idempotencyKey = job:<id>:<nextDueAt>`).
- When `ALLOWED_HOSTS` is configured on the Control Plane, `/v2/ws/worker` requires an authenticated `order` or `approve` session (`DARIUS_WORKER_TOKEN` Bearer token or trusted tailnet proxy auth).
- Workers and the Control Plane exchange WebSocket heartbeats every 25 seconds (`WS_HEARTBEAT_INTERVAL_MS = 25_000`). This stays well inside Traefik's `600s` default tailnet `readTimeout` (and higher fleet settings such as `1800s`).
- Before production cutover, verify that one idle worker WebSocket stays connected past 10 minutes through the tailnet ingress.
- Workers reconnect with jittered exponential backoff (1s to 30s) after container swaps. The Control Plane prunes workers silent past 3 heartbeat intervals and marks orphaned online rows offline on boot.
- Verify connected workers and scheduler state via `GET /v2/workers` or `/workers` in `darius console`.

Worker environment variables (`src/v2/worker/main.ts`):

- `DARIUS_WORKER_ID`: unique worker name (defaults to host name).
- `DARIUS_CONTROL_PLANE_WS_URL`: WebSocket URL (for example `wss://darius.example.internal/v2/ws/worker`).
- `DARIUS_WORKER_TOKEN`: scoped Bearer token (`order` scope) for authenticating the worker WebSocket.
- `DARIUS_OCI_IMAGE`: container image for rootless `podman` runs (default `oven/bun:1-debian`).
- `DARIUS_WORKER_REPO_PATH`: fallback local git repository path (defaults to current working directory).
- `DARIUS_WORKER_HTTP_ALLOW_DOMAINS`: optional comma-separated public domains allowed for read-only `http_fetch` (`GET`/`HEAD` only, zero credentials, SSRF-blocked) in addition to per-job `fixedAllowedUrls`.
- `DARIUS_WORKER_EXIT_AFTER_WELCOME`: set to `1` for one-shot connectivity smoke tests.

Machine Workers execute Task Djinn turns through the Control Plane LLM proxy (`POST /v2/worker/llm-step`, zero raw provider keys on workers), advertise discovered local repositories for per-worker repo-affinity routing (`004_worker_repos.sql`), load job `skillPath` files safely from the checked-out worktree (including `.claude/skills/...`, blocking `.git` and `.env*`), bind `X-Tailnet-Device` WebSockets to the authenticated device name, and support sealed `http_fetch` (with optional `extractText` and full-body `contains` checks), `light_candle`, and human-approved `propose_external_write` intents executed single-use on Bay.

## 5. Connecting `darius console`, QR pairing, and vault uploads

Keys, paired device tokens, trusted model overrides, and workspaces live globally on the Control Plane. Point any operator machine at it once, or pair via one-scan QR approval from your approver phone:

```bash
# Option A: Pair a device and store a scoped read/order token automatically (0600 v2-secrets.json)
darius pair --url https://darius.example.internal

# Option B: Use Tailscale identity directly
darius console --exec "/db remote https://darius.example.internal"
darius console --exec "/auth login tailnet"
darius console status

# Stage an encrypted secret (API key or approved-write token) and confirm with one phone QR scan
darius vault push --workspace acme-web --label cms-publish --file ~/.tool/config.json --json-path environments.prod.apiKey
```

Paired tokens default to 90 days (`--ttl-days 1..365`), never hold `approve` scope, and can be inspected or revoked immediately from `/v2/ui/settings/models` (`GET /v2/tokens`, `DELETE /v2/tokens/:id`). Inside interactive `darius console`, `/auth login qr`, `/auth key`, `/model remap`, and `/candles` automatically present terminal QR handoffs or `/v2/ui/approve` links whenever run from a non-approver host.

CLI environment variables for `darius mcp` and one-way tracker pushes (`darius v2 push-tracker`):

- `DARIUS_V2_URL`: optional override for the remote Control Plane origin (otherwise reads `v2-console.json` when in remote mode; non-loopback hosts must use `https://`).
- `DARIUS_V2_TOKEN`: optional Bearer token for `darius v2 push-tracker` and `darius mcp` (sent only to the startup-configured Control Plane origin; the stored console token in `v2-secrets.json` is sent only when the target matches the stored console origin).

Remote Streamable HTTP MCP endpoint:

- `POST /v2/mcp` requires `Content-Type: application/json`, runs behind `ALLOWED_HOSTS`, `PROXY_IPS` / `X-Tailnet-Device`, scoped Bearer tokens, CSRF/Origin checks, iterative NUL-byte rejection, and the 25 MiB body cap, and serves all 43 read/order tools plus canonical skills (`Dockerfile` copies `skills/` into the production image).

## 6. Manifest validation

Before deploying, validate your manifest with Bay:

```bash
bay toml validate --json
```
