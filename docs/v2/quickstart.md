# 5-Minute Quickstart

Run the Darius v2 Control Plane and one sandboxed worker locally in five minutes.

## 1. Start the Control Plane locally

Always bind loopback (`HOST=127.0.0.1`) during local testing. Without `DATABASE_URL`, the server starts with an ephemeral in-memory store.

```bash
HOST=127.0.0.1 PORT=4747 bun src/v2/main.ts
```

Verify the health endpoint:

```bash
curl -fsS http://127.0.0.1:4747/healthcheck
```

Open `http://127.0.0.1:4747/v2/ui` in your browser to inspect the dashboard.

## 2. Connect a local worker

In a second terminal, start a machine worker pointing at one of your local git checkouts. The worker uses rootless `podman` with `--network=none` by default.

```bash
DARIUS_CONTROL_PLANE_WS_URL=ws://127.0.0.1:4747/v2/ws/worker \
  DARIUS_WORKER_REPOS="my-app=/absolute/path/to/my-app" \
  bun src/v2/worker/main.ts
```

Confirm the worker is online:

```bash
DARIUS_V2_URL=http://127.0.0.1:4747 darius console --exec "/workers"
```

## 3. Store a provider key (optional for LLM runs)

Workers never hold API keys. Add a provider key on the Control Plane:

- Open `http://127.0.0.1:4747/v2/ui/settings/models` and save an Anthropic, OpenAI, Gemini, or OpenRouter key, or
- Run `darius console` and use `/auth key`.

To persist encrypted keys and state across restarts, point `DATABASE_URL` at PostgreSQL 17, run `bun src/v2/migrate.ts`, and set a 64-hex-char `VAULT_MASTER_KEY_HEX`.

## 4. Connect an MCP client

Point your coding agent at Darius over stdio:

```bash
darius mcp --url http://127.0.0.1:4747 --remote-only
```

See [MCP Server & Events](mcp.md) for client configuration, [Self-Hosting Control Plane & Workers](self-hosting.md) for production Postgres setup, and [Security & Approvals](security.md) before exposing the Control Plane on a network.
