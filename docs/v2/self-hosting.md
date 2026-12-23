# Self-Hosting Control Plane & Workers

Deploy the Darius v2 Control Plane on any Linux host or container platform with PostgreSQL 17 and an HTTPS reverse proxy, then connect one or more stateless Machine Workers.

## 1. PostgreSQL 17 & migrations

Provision a PostgreSQL 17 database and apply the numbered SQL migrations before starting each release:

```bash
DATABASE_URL="postgres://darius:<password>@db.example.internal:5432/darius" \
  bun src/v2/migrate.ts
```

Migrations are tracked in `schema_migrations` with SHA-256 tamper detection and run idempotently.

## 2. Control Plane container

Build and run the root `Dockerfile` behind an HTTPS reverse proxy that authenticates devices and injects `X-Tailnet-Device` (for example Tailscale + Caddy, Nginx, or Traefik).

Required production environment variables (`NODE_ENV=production` fails closed if omitted):

- `DATABASE_URL`: PostgreSQL 17 connection string.
- `VAULT_MASTER_KEY_HEX`: 64-character hex AES-256-GCM key (`openssl rand -hex 32`). Keep a secure offline copy; losing it makes encrypted `workspace_keys` and `run_journal` payloads unreadable.
- `PROXY_IPS`: Comma-separated IPs of your reverse proxy peers. Requests from any other IP cannot assert `X-Tailnet-Device`.
- `ALLOWED_HOSTS`: Comma-separated public/tailnet hostnames serving the Control Plane.
- `ALLOWED_DEVICES`: Comma-separated devices allowed to reach the Control Plane.
- **Approval policy:** Set either `REQUIRE_PASSKEY_APPROVE=0` with `APPROVER_DEVICES=<phone-device>` (device-split) or `REQUIRE_PASSKEY_APPROVE=1` with `WEBAUTHN_RP_ID=<hostname>` (passkey step-up). See [Security & Approvals](security.md).

Configure your reverse proxy with a generous read timeout (600 seconds or higher) so long-lived `/v2/ws/worker` WebSocket connections stay healthy alongside 25-second worker heartbeats.

## 3. Connect Machine Workers

Each worker host needs Bun 1.1+ and rootless `podman` (`podman info` must succeed as the worker user). Workers connect outbound over `wss://` and hold zero LLM API keys:

```bash
DARIUS_WORKER_ID="worker-1" \
DARIUS_CONTROL_PLANE_WS_URL="wss://darius.example.internal/v2/ws/worker" \
DARIUS_WORKER_REPOS="my-app=/srv/repos/my-app" \
  bun src/v2/worker/main.ts
```

Use `DARIUS_WORKER_REPO_ROOTS=/srv/repos` to auto-discover every git checkout containing a `.darius.toml` marker.

Run workers under a user `systemd` service with `Restart=always` so they reconnect automatically with jittered backoff. Verify connected workers with `darius console --exec "/workers"`.

## 4. Backups, Parquet event archival & Markdown export

- **Database backups:** Schedule regular `pg_dump` / point-in-time recovery (PITR) on PostgreSQL 17 and back up `VAULT_MASTER_KEY_HEX` separately in your password manager.
- **Optional S3 Parquet sink:** Set `DARIUS_S3_BUCKET`, `DARIUS_S3_REGION`, `DARIUS_S3_ACCESS_KEY_ID`, and `DARIUS_S3_SECRET_ACCESS_KEY` (plus optional `DARIUS_S3_ENDPOINT`, `DARIUS_S3_EVENTS_PREFIX`, `DARIUS_S3_FLUSH_INTERVAL_MS`, `DARIUS_S3_SSE`) to flush immutable events to S3 as ZSTD Parquet. Inspect or trigger a flush via `darius console --exec "/backup status"` or `"/backup flush"`.
- **Portable Markdown tracker snapshot:** Export any workspace's milestones, specs, and worklogs at any time with:

```bash
darius v2 export-markdown --all-workspaces --out ./tracker-backup
```

For Bay-specific manifests, see [Deploying with Bay](bay-deploy.md). For the complete generated environment variable reference, run `bun scripts/export_docs_ref.ts --out ./site-ref` (`env.json`).
