# Security & Approvals

Darius v2 enforces a strict boundary between untrusted agent execution and trusted human authority.

## Zero-secret worker sandboxes

- Task Djinns execute inside rootless OCI containers (`podman`, `--network=none`).
- Provider API keys and external HTTP credentials never enter containers or worker hosts.
- Model turns proxy through `POST /v2/worker/llm-step` on the Control Plane, which decrypts the workspace key in memory and enforces the workspace `dailySpendCap`.
- `.darius.toml` is treated as a protected control file that Task Djinns cannot modify inside worktrees.

## Three-scope authorization

Every HTTP route and MCP tool maps to one of three scopes (`OPERATION_SCOPE` in `src/v2/contracts/api.ts`):

| Scope | Who can hold it | Capabilities |
|---|---|---|
| `read` | Agents, CLI, paired tokens, web | Read fleet status, tracker data, Djinns, and DuckDB memory views |
| `order` | Agents, CLI, paired tokens, web | Order/steer Djinns, write tracker items, light Candles, deny pending approvals |
| `approve` | **Verified human operators only** | Approve capabilities, answer/accept/extinguish Candles, adopt workspaces, write vaulted keys, manage passkeys and overrides |

MCP servers (`darius mcp` and `POST /v2/mcp`) never execute `approve` actions.

## Choosing an approval mode

Always enable one of these two human approval gates in production:

1. **Device-split approvals (recommended on a private tailnet):**
   Set `REQUIRE_PASSKEY_APPROVE=0` and `APPROVER_DEVICES=<your-phone>`. Only requests arriving with `X-Tailnet-Device` matching `APPROVER_DEVICES` can execute `approve` actions. Workstations fail closed on approve (and may still deny pending approvals at `order` scope) and use QR handoffs (`darius pair`, `darius vault push`, `/v2/ui/approve`) to confirm on the phone.
2. **WebAuthn passkey step-up:**
   Set `REQUIRE_PASSKEY_APPROVE=1`, `WEBAUTHN_RP_ID=<hostname>`, and a one-time `PASSKEY_BOOTSTRAP_SECRET` to enroll your first passkey in `/v2/ui/settings/models#passkeys`.

> Warning: Leaving both `APPROVER_DEVICES` empty and `REQUIRE_PASSKEY_APPROVE` unset lets any device in `ALLOWED_DEVICES` execute `approve` actions. Always set one of the two modes explicitly.

## Encryption at rest (`VAULT_MASTER_KEY_HEX`)

Set `VAULT_MASTER_KEY_HEX` (64 hex chars, 32 random bytes) in production:

- Encrypts vaulted provider keys in `workspace_keys` (AES-256-GCM).
- Encrypts Run Journal turn payloads with AAD binding. If `VAULT_MASTER_KEY_HEX` is unset, Run Journal payloads are stored in plain text.

## Single-use external writes

Sandboxed Djinns cannot perform outbound HTTP mutations. Instead, a Djinn calls `propose_external_write`, which pauses the run and requests human approval. After a human approves it, the Control Plane executes the HTTP request once against hostnames allowlisted in `BAY_WRITE_ALLOWED_DOMAINS`, injecting any vaulted `external-http` credential on the Control Plane side only.

## Browser & WebSocket guards

Browser mutations and WebSocket upgrades enforce `Host` allowlists (`ALLOWED_HOSTS`), `PROXY_IPS` peer verification, same-origin CSRF/CSWSH checks, and strict Content Security Policy headers with zero external CDN requests.
