/**
 * External Git-pinned Crystal Compiler Skill helper.
 * Lives strictly outside `src/v2/` with zero runtime dependencies.
 * Splits Run Journal traces deterministically into train and held-out sets,
 * evaluates candidate read-only fast-path scripts against every held-out trace
 * and base-commit check oracle, and builds human-reviewable promotion Candle proposals.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MIN_HELD_OUT_CASES = 2;
const DEFAULT_HELD_OUT_FRACTION = 0.3;
const DEFAULT_SUBPROCESS_TIMEOUT_MS = 10_000;

type SkillJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly SkillJsonValue[]
  | { readonly [key: string]: SkillJsonValue };

type SkillJsonRecord = { readonly [key: string]: SkillJsonValue };

/**
 * Canonical file write intent aligned with the worker `FastPathWriteIntent` contract.
 */
export interface CrystalFileWriteIntent {
  readonly path: string;
  readonly content: string;
}

/**
 * Legacy capability-oriented write intent retained for compatibility with earlier trace schemas.
 */
export interface LegacyCrystalWriteIntent {
  readonly capability: string;
  readonly method: string;
  readonly target: string;
  readonly payloadDigest?: string;
  readonly payload?: string;
}

/**
 * Structured write intent emitted by a compiled fast-path candidate.
 * Canonical shape is `{ path, content }`, matching `FastPathWriteIntent` in `pi-runtime.ts`.
 */
export type CrystalWriteIntent = CrystalFileWriteIntent | LegacyCrystalWriteIntent;

export interface CrystalFastPathOutput {
  readonly summary: string;
  readonly writes: readonly CrystalWriteIntent[];
}

export interface RunJournalTrace {
  readonly traceId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly jobSlug: string;
  readonly baseCommitSha: string;
  readonly recordedAt: string;
  readonly inputPayload: string;
  readonly expectedOutput: CrystalFastPathOutput;
  readonly checkOraclePassed: boolean;
  readonly checkOracleCommand?: string;
}

export interface TrainHeldOutSplit {
  readonly train: readonly RunJournalTrace[];
  readonly heldOut: readonly RunJournalTrace[];
  readonly heldOutFraction: number;
  readonly minHeldOutRequired: number;
  readonly eligibleForPromotion: boolean;
  readonly reason: string | null;
}

export interface CandidateExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr?: string;
  readonly timedOut?: boolean;
}

export type CandidateRunnerFn = (input: {
  readonly scriptContent: string;
  readonly trace: RunJournalTrace;
}) => Promise<CandidateExecutionResult> | CandidateExecutionResult;

export type BaseCommitOracleFn = (input: {
  readonly trace: RunJournalTrace;
  readonly actualOutput: CrystalFastPathOutput;
}) => Promise<boolean> | boolean;

export interface HeldOutMismatch {
  readonly traceId: string;
  readonly runId: string;
  readonly baseCommitSha: string;
  readonly reason: string;
}

export interface HeldOutReplayReport {
  readonly passed: boolean;
  readonly totalHeldOut: number;
  readonly passedHeldOut: number;
  readonly mismatches: readonly HeldOutMismatch[];
  readonly reportMarkdown: string;
  readonly scriptSha256: string;
}

export interface EvaluateCandidateFastPathInput {
  readonly scriptContent: string;
  readonly heldOutTraces: readonly RunJournalTrace[];
  readonly runCandidateFn: CandidateRunnerFn;
  readonly checkBaseCommitOracleFn?: BaseCommitOracleFn;
}

export interface PromotionCandleProposalInput {
  readonly workspaceId: string;
  readonly jobSlug: string;
  readonly branchRef: string;
  readonly blobSha: string;
  readonly imageDigest: string;
  readonly replayReport: HeldOutReplayReport;
}

export interface PromotionCandleProposal {
  readonly workspaceId: string;
  readonly key: string;
  readonly title: string;
  readonly severity: "medium";
  readonly body: string;
  readonly jobSlug: string;
  readonly branchRef: string;
  readonly blobSha: string;
  readonly imageDigest: string;
  readonly passedHeldOut: number;
  readonly totalHeldOut: number;
}

function isSkillString(value: SkillJsonValue | undefined): value is string {
  return typeof value === "string";
}

function isSkillBoolean(value: SkillJsonValue | undefined): value is boolean {
  return typeof value === "boolean";
}

function isSkillJsonRecord(value: SkillJsonValue | undefined): value is SkillJsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function formatError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function traceSortKey(trace: RunJournalTrace): string {
  return sha256Text(`${trace.workspaceId}:${trace.jobSlug}:${trace.traceId}:${trace.runId}:${trace.baseCommitSha}`);
}

/**
 * Deterministically split Run Journal traces into training and held-out sets.
 * Order-independent: shuffling `traces` produces the exact same train and held-out sets.
 * Promotion eligibility requires at least 2 held-out traces and at least 1 training trace.
 */
export function splitTrainAndHeldOut(
  traces: readonly RunJournalTrace[],
  heldOutFraction = DEFAULT_HELD_OUT_FRACTION,
): TrainHeldOutSplit {
  if (!Number.isFinite(heldOutFraction) || heldOutFraction <= 0 || heldOutFraction >= 1) {
    throw new RangeError("heldOutFraction must be a finite number strictly between 0 and 1");
  }

  const ranked = traces.toSorted((left, right) => {
    const keyDiff = traceSortKey(left).localeCompare(traceSortKey(right));
    if (keyDiff !== 0) return keyDiff;
    return left.traceId.localeCompare(right.traceId);
  });

  if (ranked.length < 2) {
    return {
      train: ranked,
      heldOut: [],
      heldOutFraction,
      minHeldOutRequired: MIN_HELD_OUT_CASES,
      eligibleForPromotion: false,
      reason: `need at least ${String(MIN_HELD_OUT_CASES)} held-out traces and 1 training trace (got ${String(ranked.length)} total)`,
    };
  }

  const rawHeldOutCount = Math.round(ranked.length * heldOutFraction);
  const heldOutCount = Math.max(1, Math.min(ranked.length - 1, rawHeldOutCount));
  const heldOut = ranked.slice(0, heldOutCount);
  const train = ranked.slice(heldOutCount);

  const eligibleForPromotion = heldOut.length >= MIN_HELD_OUT_CASES && train.length >= 1;
  const reason = eligibleForPromotion
    ? null
    : `need at least ${String(MIN_HELD_OUT_CASES)} held-out traces before promotion (got ${String(heldOut.length)} held-out, ${String(train.length)} train)`;

  return {
    train,
    heldOut,
    heldOutFraction,
    minHeldOutRequired: MIN_HELD_OUT_CASES,
    eligibleForPromotion,
    reason,
  };
}

function isFileWriteIntent(intent: CrystalWriteIntent): intent is CrystalFileWriteIntent {
  return "path" in intent && "content" in intent;
}

function parseWriteIntent(item: SkillJsonValue): CrystalWriteIntent | null {
  if (!isSkillJsonRecord(item)) return null;

  // Canonical FastPathWriteIntent shape: { path, content }.
  if (item.path !== undefined || item.content !== undefined) {
    if (!isSkillString(item.path) || item.path.trim().length === 0) return null;
    if (!isSkillString(item.content)) return null;
    if (item.capability !== undefined || item.method !== undefined || item.target !== undefined) {
      return null;
    }
    return { path: item.path, content: item.content };
  }

  // Legacy compatibility shape: { capability, method, target, payloadDigest?, payload? }.
  const capability = item.capability;
  const method = item.method;
  const target = item.target;
  if (!isSkillString(capability) || capability.trim().length === 0) return null;
  if (!isSkillString(method) || method.trim().length === 0) return null;
  if (!isSkillString(target) || target.trim().length === 0) return null;

  const payloadDigest = item.payloadDigest;
  if (payloadDigest !== undefined && !isSkillString(payloadDigest)) return null;
  const payload = item.payload;
  if (payload !== undefined && !isSkillString(payload)) return null;

  const methodUpper = method.trim().toUpperCase();
  if (payloadDigest !== undefined && payload !== undefined) {
    return { capability, method: methodUpper, target, payloadDigest, payload };
  }
  if (payloadDigest !== undefined) {
    return { capability, method: methodUpper, target, payloadDigest };
  }
  if (payload !== undefined) {
    return { capability, method: methodUpper, target, payload };
  }
  return { capability, method: methodUpper, target };
}

/** Parse and validate candidate script stdout as `{ summary, writes }`. */
export function parseCandidateFastPathOutput(
  rawStdout: string,
): { readonly ok: true; readonly output: CrystalFastPathOutput } | { readonly ok: false; readonly error: string } {
  const trimmed = rawStdout.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "candidate produced empty stdout" };
  }
  let parsed: SkillJsonValue;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "candidate stdout is not valid JSON" };
  }
  if (!isSkillJsonRecord(parsed)) {
    return { ok: false, error: "candidate stdout must be a JSON object" };
  }
  if (!isSkillString(parsed.summary)) {
    return { ok: false, error: "candidate stdout missing string 'summary'" };
  }
  if (!Array.isArray(parsed.writes)) {
    return { ok: false, error: "candidate stdout missing array 'writes'" };
  }

  const writes: CrystalWriteIntent[] = [];
  for (const item of parsed.writes) {
    const intent = parseWriteIntent(item);
    if (intent === null) {
      return { ok: false, error: "candidate stdout contains an invalid write intent" };
    }
    writes.push(intent);
  }
  return { ok: true, output: { summary: parsed.summary, writes } };
}

function canonicalizeOutput(output: CrystalFastPathOutput): string {
  const normalizedWrites = output.writes.map((w) => {
    if (isFileWriteIntent(w)) {
      return {
        kind: "file",
        path: w.path,
        content: w.content,
      };
    }
    return {
      kind: "legacy",
      capability: w.capability,
      method: w.method.trim().toUpperCase(),
      target: w.target,
      payloadDigest: w.payloadDigest ?? null,
      payload: w.payload ?? null,
    };
  });
  return JSON.stringify({
    summary: output.summary,
    writes: normalizedWrites,
  });
}

function buildReplayReportMarkdown(opts: {
  readonly passed: boolean;
  readonly totalHeldOut: number;
  readonly passedHeldOut: number;
  readonly mismatches: readonly HeldOutMismatch[];
  readonly scriptSha256: string;
  readonly baseCommits: readonly string[];
}): string {
  const lines: string[] = [
    `## Held-Out Replay Report`,
    "",
    `- Verdict: ${opts.passed ? "PASSED" : "FAILED"}`,
    `- Held-out cases matched: ${String(opts.passedHeldOut)} / ${String(opts.totalHeldOut)}`,
    `- Minimum held-out cases required: ${String(MIN_HELD_OUT_CASES)}`,
    `- Candidate script SHA-256: \`${opts.scriptSha256}\``,
    `- Base commits checked: ${opts.baseCommits.length > 0 ? opts.baseCommits.join(", ") : "none"}`,
    `- Scope note: Replay checks observed held-out traces only. It does not guarantee behavior on unseen inputs.`,
  ];

  if (opts.mismatches.length > 0) {
    lines.push("", "### Mismatches");
    for (const mismatch of opts.mismatches) {
      lines.push(
        `- trace \`${mismatch.traceId}\` (run \`${mismatch.runId}\`, commit \`${mismatch.baseCommitSha || "n/a"}\`): ${mismatch.reason}`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Evaluate a candidate pure read-only fast-path script against every held-out trace
 * and base-commit check oracle. Fails closed if fewer than 2 held-out traces exist
 * or if any held-out trace mismatches, exits non-zero, times out, or fails the oracle.
 */
export async function evaluateCandidateFastPath(
  input: EvaluateCandidateFastPathInput,
): Promise<HeldOutReplayReport> {
  const scriptSha256 = sha256Text(input.scriptContent);
  const totalHeldOut = input.heldOutTraces.length;
  const baseCommits = [...new Set(input.heldOutTraces.map((t) => t.baseCommitSha))];
  const mismatches: HeldOutMismatch[] = [];

  if (input.scriptContent.trim().length === 0) {
    mismatches.push({
      traceId: "*",
      runId: "*",
      baseCommitSha: "",
      reason: "candidate scriptContent must be non-empty",
    });
    return {
      passed: false,
      totalHeldOut,
      passedHeldOut: 0,
      mismatches,
      scriptSha256,
      reportMarkdown: buildReplayReportMarkdown({
        passed: false,
        totalHeldOut,
        passedHeldOut: 0,
        mismatches,
        scriptSha256,
        baseCommits,
      }),
    };
  }

  if (totalHeldOut < MIN_HELD_OUT_CASES) {
    mismatches.push({
      traceId: "*",
      runId: "*",
      baseCommitSha: "",
      reason: `insufficient held-out traces: got ${String(totalHeldOut)}, require at least ${String(MIN_HELD_OUT_CASES)}`,
    });
    return {
      passed: false,
      totalHeldOut,
      passedHeldOut: 0,
      mismatches,
      scriptSha256,
      reportMarkdown: buildReplayReportMarkdown({
        passed: false,
        totalHeldOut,
        passedHeldOut: 0,
        mismatches,
        scriptSha256,
        baseCommits,
      }),
    };
  }

  let passedHeldOut = 0;

  for (const trace of input.heldOutTraces) {
    if (!trace.checkOraclePassed) {
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: "base-commit check oracle did not pass on historical trace",
      });
      continue;
    }

    let execResult: CandidateExecutionResult;
    try {
      execResult = await input.runCandidateFn({
        scriptContent: input.scriptContent,
        trace,
      });
    } catch (cause) {
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: `candidate runner threw: ${formatError(cause)}`,
      });
      continue;
    }

    if (execResult.timedOut === true) {
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: "candidate script timed out",
      });
      continue;
    }

    if (execResult.exitCode !== 0) {
      const detail = execResult.stderr !== undefined && execResult.stderr.trim().length > 0
        ? ` (${execResult.stderr.trim().slice(0, 200)})`
        : "";
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: `candidate exited with code ${String(execResult.exitCode)}${detail}`,
      });
      continue;
    }

    const parsed = parseCandidateFastPathOutput(execResult.stdout);
    if (!parsed.ok) {
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: parsed.error,
      });
      continue;
    }

    const expectedCanonical = canonicalizeOutput(trace.expectedOutput);
    const actualCanonical = canonicalizeOutput(parsed.output);
    if (actualCanonical !== expectedCanonical) {
      mismatches.push({
        traceId: trace.traceId,
        runId: trace.runId,
        baseCommitSha: trace.baseCommitSha,
        reason: `output mismatch: expected ${expectedCanonical}, got ${actualCanonical}`,
      });
      continue;
    }

    if (input.checkBaseCommitOracleFn !== undefined) {
      let oracleOk = false;
      try {
        oracleOk = await input.checkBaseCommitOracleFn({
          trace,
          actualOutput: parsed.output,
        });
      } catch (cause) {
        mismatches.push({
          traceId: trace.traceId,
          runId: trace.runId,
          baseCommitSha: trace.baseCommitSha,
          reason: `base-commit check oracle threw: ${formatError(cause)}`,
        });
        continue;
      }
      if (!oracleOk) {
        mismatches.push({
          traceId: trace.traceId,
          runId: trace.runId,
          baseCommitSha: trace.baseCommitSha,
          reason: "base-commit check oracle rejected candidate output",
        });
        continue;
      }
    }

    passedHeldOut += 1;
  }

  const passed = mismatches.length === 0 && passedHeldOut === totalHeldOut && totalHeldOut >= MIN_HELD_OUT_CASES;

  return {
    passed,
    totalHeldOut,
    passedHeldOut,
    mismatches,
    scriptSha256,
    reportMarkdown: buildReplayReportMarkdown({
      passed,
      totalHeldOut,
      passedHeldOut,
      mismatches,
      scriptSha256,
      baseCommits,
    }),
  };
}

/**
 * Build a human-reviewable promotion Candle proposal from a passing held-out replay report.
 * Fails closed if the replay did not pass or had fewer than 2 held-out cases.
 * Never claims full behavioral equivalence.
 */
export function buildPromotionCandleProposal(
  input: PromotionCandleProposalInput,
): PromotionCandleProposal {
  if (input.workspaceId.trim().length === 0) {
    throw new Error("workspaceId must be non-empty");
  }
  if (input.jobSlug.trim().length === 0) {
    throw new Error("jobSlug must be non-empty");
  }
  if (input.branchRef.trim().length === 0) {
    throw new Error("branchRef must be non-empty");
  }
  if (input.blobSha.trim().length === 0) {
    throw new Error("blobSha must be non-empty");
  }
  if (input.imageDigest.trim().length === 0) {
    throw new Error("imageDigest must be non-empty");
  }
  if (!input.replayReport.passed || input.replayReport.totalHeldOut < MIN_HELD_OUT_CASES) {
    throw new Error(
      `cannot build promotion Candle: held-out replay did not pass (${String(input.replayReport.passedHeldOut)}/${String(input.replayReport.totalHeldOut)})`,
    );
  }

  const shortSha = input.blobSha.slice(0, 12);
  const key = `crystal:promote:${input.jobSlug}:${shortSha}`;
  const title = `Promote compiled fast path for ${input.jobSlug} (${shortSha})`;
  const bodyLines = [
    `A Task Djinn compiled a pure read-only fast-path candidate for job \`${input.jobSlug}\` in workspace \`${input.workspaceId}\`.`,
    "",
    `- Branch ref: \`${input.branchRef}\``,
    `- Git blob SHA: \`${input.blobSha}\``,
    `- Pinned image digest: \`${input.imageDigest}\``,
    `- Held-out replay: ${String(input.replayReport.passedHeldOut)}/${String(input.replayReport.totalHeldOut)} historical held-out traces matched`,
    "",
    `Important caveat: Held-out replay verifies observed historical cases only. It does not prove behavioral equivalence on unseen inputs. Review the pinned script diff before accepting this Candle.`,
    "",
    input.replayReport.reportMarkdown,
  ];

  return {
    workspaceId: input.workspaceId,
    key,
    title,
    severity: "medium",
    body: bodyLines.join("\n"),
    jobSlug: input.jobSlug,
    branchRef: input.branchRef,
    blobSha: input.blobSha,
    imageDigest: input.imageDigest,
    passedHeldOut: input.replayReport.passedHeldOut,
    totalHeldOut: input.replayReport.totalHeldOut,
  };
}

/**
 * Execute a candidate TypeScript/JavaScript fast-path script in an isolated temp directory
 * with stripped environment variables (zero inherited secrets) and stdin payload delivery.
 */
export function runCandidateScriptInSubprocess(opts: {
  readonly scriptContent: string;
  readonly trace: RunJournalTrace;
  readonly runtimeBin?: string;
  readonly timeoutMs?: number;
}): CandidateExecutionResult {
  const workDir = mkdtempSync(join(tmpdir(), "darius-crystal-eval-"));
  try {
    const scriptPath = join(workDir, "candidate.ts");
    writeFileSync(scriptPath, opts.scriptContent, "utf8");
    const bin = opts.runtimeBin ?? process.execPath;
    const res = spawnSync(bin, [scriptPath], {
      cwd: workDir,
      input: opts.trace.inputPayload,
      encoding: "utf8",
      timeout: opts.timeoutMs ?? DEFAULT_SUBPROCESS_TIMEOUT_MS,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        DARIUS_TRACE_ID: opts.trace.traceId,
        DARIUS_BASE_COMMIT_SHA: opts.trace.baseCommitSha,
      },
    });
    const timedOut = res.error !== undefined && "code" in res.error && res.error.code === "ETIMEDOUT";
    return {
      exitCode: res.status ?? 1,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? (res.error !== undefined ? res.error.message : ""),
      timedOut,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function parseTraceRecord(value: SkillJsonValue): RunJournalTrace | null {
  if (!isSkillJsonRecord(value)) return null;
  if (
    !isSkillString(value.traceId) ||
    !isSkillString(value.runId) ||
    !isSkillString(value.workspaceId) ||
    !isSkillString(value.jobSlug) ||
    !isSkillString(value.baseCommitSha) ||
    !isSkillString(value.recordedAt) ||
    !isSkillString(value.inputPayload) ||
    !isSkillBoolean(value.checkOraclePassed)
  ) {
    return null;
  }
  if (!isSkillJsonRecord(value.expectedOutput)) return null;
  const parsedExpected = parseCandidateFastPathOutput(JSON.stringify(value.expectedOutput));
  if (!parsedExpected.ok) return null;
  const checkOracleCommand = value.checkOracleCommand;
  if (checkOracleCommand !== undefined && !isSkillString(checkOracleCommand)) return null;

  if (checkOracleCommand !== undefined) {
    return {
      traceId: value.traceId,
      runId: value.runId,
      workspaceId: value.workspaceId,
      jobSlug: value.jobSlug,
      baseCommitSha: value.baseCommitSha,
      recordedAt: value.recordedAt,
      inputPayload: value.inputPayload,
      expectedOutput: parsedExpected.output,
      checkOraclePassed: value.checkOraclePassed,
      checkOracleCommand,
    };
  }
  return {
    traceId: value.traceId,
    runId: value.runId,
    workspaceId: value.workspaceId,
    jobSlug: value.jobSlug,
    baseCommitSha: value.baseCommitSha,
    recordedAt: value.recordedAt,
    inputPayload: value.inputPayload,
    expectedOutput: parsedExpected.output,
    checkOraclePassed: value.checkOraclePassed,
  };
}

function loadTracesFromFile(filePath: string): readonly RunJournalTrace[] {
  const raw = readFileSync(filePath, "utf8");
  const parsed: SkillJsonValue = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("traces file must contain a JSON array");
  }
  const traces: RunJournalTrace[] = [];
  for (const item of parsed) {
    const trace = parseTraceRecord(item);
    if (trace === null) {
      throw new Error("traces file contains an invalid RunJournalTrace entry");
    }
    traces.push(trace);
  }
  return traces;
}

function readFlag(args: readonly string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index === -1) return null;
  return args[index + 1] ?? null;
}

async function runCli(args: readonly string[]): Promise<number> {
  const command = args[0] ?? "";
  if (command === "split") {
    const tracesPath = readFlag(args, "--traces");
    if (tracesPath === null) {
      process.stderr.write("error: split requires --traces <path>\n");
      return 2;
    }
    const fractionRaw = readFlag(args, "--fraction");
    const fraction = fractionRaw === null ? DEFAULT_HELD_OUT_FRACTION : Number(fractionRaw);
    const traces = loadTracesFromFile(tracesPath);
    const split = splitTrainAndHeldOut(traces, fraction);
    process.stdout.write(`${JSON.stringify(split, null, 2)}\n`);
    return split.eligibleForPromotion ? 0 : 1;
  }

  if (command === "eval") {
    const scriptPath = readFlag(args, "--script");
    const tracesPath = readFlag(args, "--traces");
    if (scriptPath === null || tracesPath === null) {
      process.stderr.write("error: eval requires --script <path> and --traces <path>\n");
      return 2;
    }
    const scriptContent = readFileSync(scriptPath, "utf8");
    const heldOutTraces = loadTracesFromFile(tracesPath);
    const report = await evaluateCandidateFastPath({
      scriptContent,
      heldOutTraces,
      runCandidateFn: ({ scriptContent: code, trace }) =>
        runCandidateScriptInSubprocess({ scriptContent: code, trace }),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.passed ? 0 : 1;
  }

  if (command === "propose") {
    const workspaceId = readFlag(args, "--workspace");
    const jobSlug = readFlag(args, "--job");
    const branchRef = readFlag(args, "--branch");
    const blobSha = readFlag(args, "--blob-sha");
    const imageDigest = readFlag(args, "--image-digest");
    const scriptPath = readFlag(args, "--script");
    const tracesPath = readFlag(args, "--traces");
    if (
      workspaceId === null ||
      jobSlug === null ||
      branchRef === null ||
      blobSha === null ||
      imageDigest === null ||
      scriptPath === null ||
      tracesPath === null
    ) {
      process.stderr.write(
        "error: propose requires --workspace --job --branch --blob-sha --image-digest --script --traces\n",
      );
      return 2;
    }
    const scriptContent = readFileSync(scriptPath, "utf8");
    const heldOutTraces = loadTracesFromFile(tracesPath);
    const replayReport = await evaluateCandidateFastPath({
      scriptContent,
      heldOutTraces,
      runCandidateFn: ({ scriptContent: code, trace }) =>
        runCandidateScriptInSubprocess({ scriptContent: code, trace }),
    });
    const proposal = buildPromotionCandleProposal({
      workspaceId,
      jobSlug,
      branchRef,
      blobSha,
      imageDigest,
      replayReport,
    });
    process.stdout.write(`${JSON.stringify(proposal, null, 2)}\n`);
    return 0;
  }

  process.stderr.write("usage: compile.ts <split|eval|propose> [flags]\n");
  return 2;
}

async function runCliEntrypoint(): Promise<void> {
  process.exitCode = await runCli(process.argv.slice(2));
}

const invokedPath = process.argv[1];
const thisFilePath = fileURLToPath(import.meta.url);
if (invokedPath !== undefined && resolve(invokedPath) === resolve(thisFilePath)) {
  void runCliEntrypoint();
}
