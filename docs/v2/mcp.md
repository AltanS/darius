# MCP Server & Events

Darius serves the same JSON-RPC 2.0 MCP surface over local stdio and remote Streamable HTTP.

## Stdio mode (recommended for local coding agents)

Run Darius MCP in remote-only mode so every workspace, tracker, Djinn, job, and memory call routes straight to the Control Plane and refuses accidental local v1 writes:

```bash
darius mcp --url https://darius.example.internal --remote-only
```

Or set `DARIUS_V2_URL` and `DARIUS_MCP_REMOTE_ONLY=1` in the client environment. When a repository contains `.darius.toml` (or `DARIUS_PROJECT` is set), Darius infers the workspace slug automatically.

Example MCP client config:

```json
{
  "mcpServers": {
    "darius": {
      "command": "darius",
      "args": ["mcp", "--url", "https://darius.example.internal", "--remote-only"]
    }
  }
}
```

## Streamable HTTP mode

Remote MCP clients can post JSON-RPC 2.0 requests directly to `POST /v2/mcp` with `Content-Type: application/json` and either a trusted tailnet identity or a scoped `Authorization: Bearer <token>` header.

## Security invariants

- **Read and order scopes only.** MCP never exposes `approve`-scope actions (Candle resolution, capability approval, vaulted key writes, passkey changes, workspace adoption under passkey/device-split gates). Calling a known human-only action name returns structured guidance pointing to `/v2/ui`.
- **Origin pinning.** The Control Plane origin is fixed at startup (`--url`, `DARIUS_V2_URL`, or `~/.config/darius/v2-console.json`). Stored bearer tokens are sent only to their matching origin.
- **Unattended run guard.** `darius mcp` refuses to run inside unattended ritual executions.

## Skills over MCP

Canonical procedure skills are served on demand with zero local file copying:

- Resources: `darius://skills/<slug>`
- Tools: `darius_skills_list` and `darius_skill_get`
- Prompts: `darius-<slug>` plus parameterized workflow prompts

## Outbound MCP events (SEP-3415)

External agents can subscribe to workspace events (`candle.lit`, `candle.updated`, `vigil.flagged`, `djinn.completed`, `approval.requested`, `workspace.contract_event`) via polling (`darius_mcp_events_poll`), SSE streaming, or HTTPS webhooks. All event payloads carry `untrustedData: true`.

For the full generated list of MCP tools, parameter schemas, resources, prompts, events, and forbidden human-only actions, run `bun scripts/export_docs_ref.ts --out ./site-ref` (`mcp.json`).
