# Deploying with Bay (Optional Appendix)

This appendix covers deploying the Darius v2 Control Plane when your fleet uses Bay. For generic Docker, PostgreSQL 17, and reverse-proxy deployment, see [Self-Hosting Control Plane & Workers](self-hosting.md).

## 1. Manifest template

Start from `deploy/bay.toml.example` in the repository root and copy it into your private fleet repository. Set `VAULT_MASTER_KEY_HEX` (64 hex chars) via Bay secrets, never in `bay.toml`.

- `[needs.postgres]` provisions PostgreSQL 17 (`DATABASE_URL` injected automatically) with nightly backups and optional `[services.postgres.backup] pitr = "7d"`.
- `release = "bun src/v2/migrate.ts"` runs pending SQL migrations transactionally before each deploy flips traffic.
- Validate before deploying with `bay toml validate --json`.

## 2. Tailnet identity routing

Ensure your proxy attaches `X-Tailnet-Device` on the route serving Darius and matches `PROXY_IPS` in `[env]`:

- When your Bay proxy attaches `tailnet-identity@file` only on explicit tailnet routes, declare a `[tailnet.routes.darius]` block with `identity = true` in your fleet manifest rather than relying solely on `access.mode = "tailnet"`.
- Set `ALLOWED_HOSTS`, `ALLOWED_DEVICES`, and either `REQUIRE_PASSKEY_APPROVE=0` + `APPROVER_DEVICES` (device-split) or `REQUIRE_PASSKEY_APPROVE=1` + `WEBAUTHN_RP_ID`.
- Keep proxy read timeouts at 600 seconds or higher so `/v2/ws/worker` stays connected alongside worker heartbeats every 25 seconds.

## 3. Workers & verification

Connect workers over `wss://<your-darius-host>/v2/ws/worker` with `DARIUS_WORKER_REPOS` or `DARIUS_WORKER_REPO_ROOTS` configured (see [Self-Hosting Control Plane & Workers](self-hosting.md) and generated `env.json`).

Verify after deploy:

```bash
curl -fsS https://darius.example.internal/healthcheck
darius console --exec "/workers"
```
