# Backlog: open product items

This file tracks genuinely unbuilt product ideas. Shipped v2 architecture lives in [`docs/v2/architecture.md`](v2/architecture.md), release history lives in [`CHANGELOG.md`](../CHANGELOG.md), and cutover steps live in [`docs/v2/cutover.md`](v2/cutover.md).

## Open v2 ideas

- **Candle reminders:** re-alerting when a lit Candle stays open past a threshold.
- **Candle delivery by severity:** routing notification channels per severity rather than per job or vigil.
- **Candle follow-up outside a run:** attaching follow-up actions when no parent run exists.
- **SMTP email delivery:** current email alerts support HTTP JSON only.
- **Job working directory (`dir`), weekday lists, and multiple daily times:** scheduling refinements deferred from marker v3.
- **Shared policy libraries:** cross-repo reusable capability policies.

## Deferred legacy v1 items

Low-priority v1 items left unbuilt (mostly superseded by v2 cutover):

- **Spend caps (v1):** per-project daily cap for plan runs (`daily_usd`) and notional cap on shared subscription logins.
- **Harnesses and surfaces (v1):** Codex/opencode adapters, TUI profile screen, herdr plugin actions, plain-command rituals, one-shot held-command approval, and legacy `policy_sha` verification for runs before `0.47.1`.
- **Candles (v1):** non-tailnet caller tokens, Due-screen answer/accept keys, web filter/relight/email-test controls.
- **Run isolation (v1 box):** separate Unix user, boxed vigil sweep commands, in-box git commits, S3 bucket versioning, and cross-host ACL hardening for v1 web APIs.
- **Marker v3 (v1):** due-window expiration for missed runs, `.mcp.json` forwarding, phase 3 vigils, and showing source policy names on the v1 ritual page.
