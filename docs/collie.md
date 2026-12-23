# Collie Integration

Darius supports two generations of Collie integration: a live v1 local bridge and an in-progress v2 binary Wire protocol bridge.

## v2 Wire bridge (contract-level, in progress)

In `src/v2/collie/` and `src/v2/contracts/collie-wire.ts`, Darius defines a binary-framed **Wire v2** client (`CollieWireClient`, `CollieV2Bridge`) intended to:

- Register durable Master and Task Djinns (`<member_id>/djinn:<djinnId>`) with workspace avatars and accents.
- Push Candles (`candle:<id>`) and Capability Approvals (`approval:<id>`) as interactive `FormAsk` cards with first-answer-wins parity against `/v2/ui/approve`.
- Route operator replies directly into `enqueueDjinnMessage` for active Djinn runs.

**Current status:** Protocol validation and bridge unit tests are implemented, but no production entrypoint starts `CollieV2Bridge` yet. Until it is wired live, use `/v2/ui/approve` (phone-first web UI) for mobile approvals and Candle answers.

## Legacy v1 local bridge

For local v1 `darius serve` installations, `darius collie` exposes runs and held-question cards to a local Collie instance via `vendor/collie-durable-sdk/` over `$XDG_RUNTIME_DIR/darius-collie/agent.sock`.

Run `darius collie --help` and `darius collie status` for local v1 commands and diagnostics. Security note: v1 phone answers check the Unix peer identity and restrict writes to authenticated Collie sessions; never expose the local socket to untrusted users.
