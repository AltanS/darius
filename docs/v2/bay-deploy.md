# Deploying the darius v2 Control Plane on Bay

This guide covers the deployment contract for running the darius v2 Control Plane (`bun src/v2/main.ts`) as a tailnet-secured service on Bay. Copy [`deploy/bay.toml.example`](../../deploy/bay.toml.example) into your private deployment repo and fill in your fleet values.

## 1. Database and zero-downtime migrations

- Declare `[needs.postgres]` in `bay.toml` for an isolated PostgreSQL 17 database with nightly backups. Bay injects `DATABASE_URL`. For point-in-time recovery, add `[services.postgres.backup] pitr = "7d"`.
- Declare `release = "bun src/v2/migrate.ts"` in `bay.toml`. Bay runs it once before swapping traffic; a non-zero exit keeps the previous container live.
- Migrations live in `sql/v2/` and are tracked by SHA-256 digest in `schema_migrations`. `src/v2/main.ts` also applies pending migrations idempotently on boot when `DATABASE_URL` is set.

## 2. Control Plane environment variables and secrets

`src/v2/main.ts` fails closed when `NODE_ENV=production`. See `parseControlPlaneEnv` in `src/v2/main.ts` for full parsing rules.

- **Core access:** `PROXY_IPS`, `ALLOWED_HOSTS`, and `ALLOWED_DEVICES` are required in production. `HOST` (default `0.0.0.0`), `PORT` (default `4747`), and `DATABASE_URL` (falls back to memory when omitted).
- **Approvals (choose one mode):**
  - Device-split (`REQUIRE_PASSKEY_APPROVE=0`): requires non-empty `APPROVER_DEVICES` overlapping `ALLOWED_DEVICES`. Non-approver devices stay capped at `order` scope and get `approver_device_required` links to `/v2/ui/approve`.
  - Passkey step-up (`REQUIRE_PASSKEY_APPROVE=1`): also set `WEBAUTHN_RP_ID` and vaulted secret `PASSKEY_BOOTSTRAP_SECRET` (only for enrolling the first passkey at `/v2/ui/settings/models#passkeys`).
- **Secrets (store in Bay secrets, never in `bay.toml`):** `VAULT_MASTER_KEY_HEX` (64 hex chars for AES-256-GCM key vault and Run Journal encryption).
- **Optional S3 Parquet event sink:** `DARIUS_S3_BUCKET`, `DARIUS_S3_REGION`, optional `DARIUS_S3_ENDPOINT` (`https://` required unless loopback with `DARIUS_S3_ALLOW_HTTP=1`), `DARIUS_S3_EVENTS_PREFIX`, `DARIUS_S3_FLUSH_INTERVAL_MS`, plus vaulted secrets `DARIUS_S3_ACCESS_KEY_ID` and `DARIUS_S3_SECRET_ACCESS_KEY`. The production `Dockerfile` bundles a pinned DuckDB CLI for ZSTD Parquet uploads.
- **Optional approved external writes:** `BAY_WRITE_ALLOWED_DOMAINS` (comma-separated target domains; fails closed when empty).

## 3. Tailnet identity gate (`X-Tailnet-Device`)

- Bay attaches `tailnet-identity@file` only on `[tailnet.routes.<name>]` entries with `identity = true`, not on direct `access.mode = "tailnet"` app routers.
- Route traffic through `[tailnet.routes.darius]` with `identity = true` and allow the proxy box to reach the Control Plane port in your tailnet ACL.
- `GET /healthcheck` returns HTTP 200 for probes. All other routes check `ALLOWED_HOSTS` first, then accept a valid scoped Bearer token or a verified `X-Tailnet-Device` header from `PROXY_IPS` matching `ALLOWED_DEVICES`.

## 4. Machine Workers and WebSockets

Machine Workers (`bun src/v2/worker/main.ts`) connect outbound to `/v2/ws/worker` over the tailnet and never self-schedule.

- When `ALLOWED_HOSTS` is set, `/v2/ws/worker` requires an authenticated `order` or `approve` session. Tailnet-authenticated sockets bind to their device name.
- Heartbeats run every 25 seconds, staying inside Traefik's `600s` default tailnet `readTimeout`. Before cutover, confirm one idle worker WebSocket stays connected past 10 minutes through your tailnet ingress.
- Workers reconnect with jittered exponential backoff after container swaps. The Control Plane prunes silent workers after 3 heartbeat intervals and resets orphaned online rows on boot.
- Key worker env vars (`src/v2/worker/main.ts`): `DARIUS_WORKER_ID`, `DARIUS_CONTROL_PLANE_WS_URL`, `DARIUS_WORKER_TOKEN` (`order` scope), `DARIUS_OCI_IMAGE` (default `docker.io/oven/bun:1`), `DARIUS_WORKER_REPO_PATH`, `DARIUS_WORKER_HTTP_ALLOW_DOMAINS` (read-only `GET`/`HEAD` allowlist alongside per-job `fixedAllowedUrls`), `DARIUS_WORKER_APPROVAL_TTL_MS` (default 12 hours, 1 minute to 7 days), and `DARIUS_WORKER_EXIT_AFTER_WELCOME=1` for smoke tests.

Verify connected workers via `GET /v2/workers` or `/workers` in `darius console`.

## 5. Connecting clients, QR pairing, and vault uploads

```bash
# Pair a workstation via one-scan phone QR (writes v2-console.json + 0600 v2-secrets.json)
darius pair --url https://darius.example.internal

# Or use Tailscale identity directly
darius console --exec "/db remote https://darius.example.internal"
darius console --exec "/auth login tailnet"

# Stage a secret encrypted and activate it with one phone QR scan
darius vault push --workspace acme-web --label cms-publish --file ~/.tool/config.json --json-path environments.prod.apiKey
```

Paired tokens default to 90 days (`--ttl-days 1..365`), never hold `approve` scope, and can be revoked immediately in `/v2/ui/settings/models`. Inside `darius console`, `/auth login qr`, `/auth key`, `/model remap`, `/candles`, and single-project `darius v2 push-tracker` surface QR handoffs or `/v2/ui/approve` links when run from a non-approver host.

CLI overrides for `darius mcp` and `darius v2 push-tracker`:

- `DARIUS_V2_URL`: overrides the remote origin (non-loopback hosts must use `https://`).
- `DARIUS_V2_TOKEN`: Bearer token sent only to the startup-configured origin. Stored console tokens in `v2-secrets.json` apply only when targeting their stored origin.

Remote Streamable HTTP MCP (`POST /v2/mcp`) requires `Content-Type: application/json`, runs behind all Control Plane auth and CSRF guards, and serves the read/order tools and canonical skills defined in `src/v2/mcp/catalog.ts` (`Dockerfile` copies `skills/` into the image).

## 6. Manifest validation

```bash
bay toml validate --json
```
