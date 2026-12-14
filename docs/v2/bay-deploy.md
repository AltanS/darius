# Deploying the darius v2 Control Plane on Bay

This guide describes the generic deployment contract for running the darius v2 Control Plane as a single tailnet-secured service on Bay.

## 1. Database and zero-downtime migrations

- Declare `[needs.postgres]` in `bay.toml` to provision an isolated PostgreSQL 17 database and user with nightly backups.
- For point-in-time recovery on a dedicated database, Bay also supports `[services.postgres.backup] pitr = "7d"`.
- Declare `release = "bun src/v2/migrate.ts"` in `bay.toml`. Bay runs the release command once in a one-shot container of the new image before swapping traffic. A non-zero exit keeps the previous container serving.
- All schema migrations live under `sql/v2/` (starting with `sql/v2/001_initial.sql`).

## 2. Tailnet identity gate (`X-Tailnet-Device`)

Human operator actions (`approve` scope) rely on Bay's tailnet identity proxy:

- Bay attaches `tailnet-identity@file` only to `[tailnet.routes.<name>]` entries configured with `identity = true`, not to direct `access.mode = "tailnet"` app routers.
- Expose the Control Plane on its box tailnet port, route traffic through `[tailnet.routes.darius]` with `identity = true`, and allow the proxy box to reach that port in your tailnet ACL.
- The Control Plane fails closed by checking `PROXY_IPS`, `ALLOWED_HOSTS`, and `ALLOWED_DEVICES` on every human session request.

## 3. Long-lived worker WebSockets

- Machine workers connect outbound to the Control Plane over the tailnet.
- Workers and the Control Plane exchange WebSocket heartbeats every 25 seconds (`WS_HEARTBEAT_INTERVAL_MS = 25_000`).
- This stays well inside Traefik's `600s` default tailnet `readTimeout` (and higher fleet settings such as `1800s`).
- Before production cutover, verify that one idle worker WebSocket stays connected past 10 minutes through the tailnet ingress.
- Workers reconnect with jittered exponential backoff after container swaps and resume active runs using idempotency keys stored in Postgres.

## 4. Manifest validation

Before deploying, validate your manifest with Bay:

```bash
bay toml validate --json
```
