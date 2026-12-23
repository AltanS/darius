# Vaulted Keys & Spend Caps

In Darius v2, provider API keys and external HTTP credentials live exclusively on the Control Plane. Zero raw secrets ever reach worker hosts or sandbox containers.

## Storage & encryption

- Provider keys (`anthropic`, `openai`, `gemini`, `openrouter`, and `external-http`) are stored in PostgreSQL `workspace_keys` encrypted with AES-256-GCM using `VAULT_MASTER_KEY_HEX` (64 hex characters).
- Workers never read `workspace_keys`. Every LLM turn proxies through `POST /v2/worker/llm-step`, and approved external HTTP mutations execute on the Control Plane side only.
- v2 normalizes Google keys under provider ID `gemini` (accepting `google` as an input alias).

## Adding keys (human `approve` scope only)

MCP tools and agents cannot write keys. Add keys through any human operator path:

1. **Web UI:** Open `/v2/ui/settings/models` from an approver device (or with passkey step-up).
2. **QR Vault Push (from any workstation):** Stage a secret without exposing it in CLI arguments, URLs, or QR codes:

```bash
darius vault push --provider anthropic --from-stdin
```

3. **Console:** Run `darius console` and use `/auth key`.

When a job needs a provider with no vaulted key, the Control Plane fails closed and lights a deduplicated `missing-key:<provider>` Candle, which extinguishes automatically once the key is added.

## Spend controls

- **Workspace daily spend cap:** Enforced by `POST /v2/worker/llm-step` against `spend_ledger` (default `$10/day`, explicit `null` for unlimited; returns HTTP `402` when reached).
- **Per-run caps:** Workers enforce per-run turn and USD limits inside the Pi runtime.
- **Per-key `monthlyBudgetUsd`:** Stored as display metadata on `workspace_keys`; not hard-enforced by `llm-step`.

See [Security & Approvals](v2/security.md) for the full approval and encryption model.
