---
name: darius-crystal-compiler
description: Compile a repeated, stable v2 Djinn job into a pure read-only fast-path script pinned in Git with held-out replay verification and a promotion Candle. Use when crystallizing a recurring v2 job or promoting a fast path.
allowed-tools: Bash
---

# darius-crystal-compiler

Compile a repeated, stable Djinn job into a pure read-only Bun fast-path script pinned in Git. This workflow uses the standalone helper `skills/darius-crystal-compiler/compile.ts` from a Darius checkout and asks a human operator to approve promotion through a Candle.

## Contract

A compiled fast-path script obeys four strict rules:

1. Read input only. Perform zero network writes, zero credential reads, and zero mutations to external systems.
2. Print one JSON object to stdout with the exact contract `{ "summary": string, "writes": WriteIntent[] }`.
3. Every entry in `writes` declares the canonical file write intent `{ "path": string, "content": string }` (used by the worker fast-path runner; external HTTP actions remain separate `propose_external_write` intents executed by the Control Plane after approval).
4. Pin the promoted script by Git `blobSha`, container `imageDigest`, and `command` via `POST /v2/workspaces/:ws/jobs/:slug/fast-path`. Exit `75` on unexpected drift to trigger automatic fallback to the Task Djinn LLM path.

## Workflow

1. **Collect Run Journal traces.** Assemble recent successful traces for one workspace and job slug with `traceId`, `runId`, `baseCommitSha`, `inputPayload`, `expectedOutput`, and `checkOraclePassed`.
2. **Split train and held-out cases.** Call `splitTrainAndHeldOut(traces, 0.3)` from `skills/darius-crystal-compiler/compile.ts`. Promotion requires at least 2 held-out traces and at least 1 training trace. Keep held-out traces out of prompt synthesis.
3. **Synthesize the read-only script.** Write the candidate script on a dedicated branch such as `darius/crystal-<job-slug>` using only training traces.
4. **Verify held-out replay.** Call `evaluateCandidateFastPath({ scriptContent, heldOutTraces, runCandidateFn })`. It fails closed on non-zero exit, timeout, invalid JSON, failed check oracle, or output mismatch.
5. **Build the promotion Candle.** Only after `replayReport.passed` is `true`, call `buildPromotionCandleProposal(...)` and light a Candle for human review.

## Honest reporting rules

- Never claim full behavioral equivalence. Held-out replay proves agreement on observed historical cases only.
- Never promote a fast path without explicit human Candle acceptance.
- Never execute external writes inside the compiled script.
