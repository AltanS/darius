# Backlog: internal product notes

Internal roadmap scratchpad (excluded from the public documentation site). Shipped work lives in [CHANGELOG.md](../CHANGELOG.md); current architecture lives in [docs/v2/architecture.md](v2/architecture.md).

## Open v2 ideas

- **Collie Wire v2 production bridge:** Wire `CollieV2Bridge` into a live entrypoint once Collie v2 server transport stabilizes.
- **Live `microvm` sandbox driver:** Replace the `microvm-driver.ts` test seam with real KVM `microvm-run` execution.
- **Runtime causal taint & fork judge:** Wire `OpaqueHandleStore`, Quarantine Extractor, and automated `run_start_sha` fork verification into `WorkerDaemon` and `MasterDjinnRunner`.
- **Per-key monthly budget enforcement:** Enforce `workspace_keys.monthly_budget_usd` inside `POST /v2/worker/llm-step` alongside `dailySpendCap`.
- **Fail-closed production approval & vault checks:** Require either `APPROVER_DEVICES` or `REQUIRE_PASSKEY_APPROVE=1` and require `VAULT_MASTER_KEY_HEX` when `NODE_ENV=production`.
- **Notifications & schedules:** Optional SMTP email delivery for v2 Candles, weekday cron helpers, and Codex worker harness support.
