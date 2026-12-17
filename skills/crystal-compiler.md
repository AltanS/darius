---
name: darius-crystal-compiler
description: Compile a repeated, stable v2 Djinn job into a pure read-only fast-path script pinned in Git with held-out replay verification and a promotion Candle. Use when crystallizing a recurring v2 job or promoting a fast path.
allowed-tools: Bash
---

# darius-crystal-compiler

Compile a repeated, stable Djinn job into a pure read-only Bun fast-path script pinned in Git. This skill lives strictly outside the `src/v2/` kernel. A Task Djinn runs it in a sandboxed branch and asks a human operator to approve promotion through a Candle.

## Contract

A compiled fast-path script obeys four strict rules:

1. Read input only. Perform zero network writes, zero credential reads, and zero mutations to external systems.
2. Print one JSON object to stdout with the exact contract `{ "summary": string, "writes": WriteIntent[] }`.
3. Every entry in `writes` declares `{ "capability": string, "method": string, "target": string, "payloadDigest"?: string, "payload"?: string }`. The Control Plane executes approved writes separately after policy checks.
4. Pin the promoted script by Git `branchRef`, Git `blobSha`, and container `imageDigest`. Exit `75` on unexpected drift to trigger automatic fallback to the Task Djinn LLM path.

## Workflow

1. **Collect Run Journal traces.** Export recent successful runs for one workspace (`ws_alpha`) and one job slug (`daily-feed-check`). Include each trace's `traceId`, `runId`, `baseCommitSha`, `inputPayload`, `expectedOutput`, and `checkOraclePassed`.
2. **Split train and held-out cases.** Call `splitTrainAndHeldOut(traces, 0.3)` from `skills/darius-crystal-compiler/compile.ts`. The split is deterministic by trace hash. Promotion requires at least 2 held-out traces and at least 1 training trace. Keep held-out traces out of prompt synthesis.
3. **Synthesize the read-only script.** Write the candidate script on a dedicated branch such as `darius/crystal-daily-feed-check` using only training traces.
4. **Verify held-out replay.** Call `evaluateCandidateFastPath({ scriptContent, heldOutTraces, runCandidateFn })`. The evaluator executes the script on every held-out trace and verifies the base-commit check oracle. It fails closed if any held-out trace exits non-zero, times out, prints invalid JSON, fails the check oracle, or disagrees with `expectedOutput`.
5. **Build the promotion Candle.** Only after `replayReport.passed` is `true`, call `buildPromotionCandleProposal({ workspaceId, jobSlug, branchRef, blobSha, imageDigest, replayReport })`. Light the Candle for human review.

## Honest reporting rules

- Never claim full behavioral equivalence. Held-out replay proves agreement on observed historical cases only.
- Never promote a fast path without explicit human Candle acceptance.
- Never execute external writes inside the compiled script. Return `writes` as declarative intents for the single-use Control Plane approval executor.

## CLI usage

Split traces into train and held-out JSON:

```bash
bun skills/darius-crystal-compiler/compile.ts split --traces /tmp/traces.json --fraction 0.3
```

Evaluate a candidate script against held-out traces:

```bash
bun skills/darius-crystal-compiler/compile.ts eval \
  --script ./fast-path.ts \
  --traces /tmp/held-out.json
```

Generate a promotion Candle proposal JSON from a passing replay report:

```bash
bun skills/darius-crystal-compiler/compile.ts propose \
  --workspace ws_alpha \
  --job daily-feed-check \
  --branch darius/crystal-daily-feed-check \
  --blob-sha 0123456789abcdef0123456789abcdef01234567 \
  --image-digest ghcr.io/example/bun@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --script ./fast-path.ts \
  --traces /tmp/held-out.json
```
