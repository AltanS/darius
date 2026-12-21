/**
 * Local stdio MCP adapter backing `darius mcp`.
 *
 * Combines:
 * 1. Local CLI / tracker operations (honoring `--project`, `cwd`, and umbrella
 *    discovery) via `resolveTrackerRoot`, `discoverUmbrellaHints`,
 *    `executeV2PushTracker`, and async child `darius` CLI invocations.
 * 2. Remote v2 Control Plane tool execution over `POST <origin>/v2/mcp` using
 *    strict origin-scoped console token handling (`resolveControlPlaneConnection`).
 *
 * Security invariants:
 * - Stored console tokens (`v2-secrets.json`) are NEVER sent to non-matching origins.
 * - `darius_v2_push_tracker` uses ONLY the startup-configured origin, never a
 *   model-supplied URL.
 * - Proxy fetches disable HTTP redirects (`redirect: "error"`) and enforce timeouts.
 * - Local CLI arguments reject `-`-prefixed positionals and pass all valued flags
 *   as `--name=value` to prevent flag injection (`--project=...`, `--help`).
 * - Human-only `approve` actions are refused with structured `human_approval_required`
 *   guidance pointing to `/v2/ui`.
 * - Mutating `darius_v2_push_tracker` and `darius mcp` refuse unattended runs
 *   (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, or sandbox mask).
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { rootReport } from "../../cli/root.ts";
import { executeV2PushTracker, type PushTrackerJsonOutput } from "../../cli/v2.ts";
import { defaultWho } from "../../core/ledger.ts";
import { readLinks } from "../../core/links.ts";
import { readMarker } from "../../core/marker.ts";
import type { JsonValue } from "../../core/model.ts";
import { isInsideMask } from "../../core/sandbox.ts";
import { listProjects } from "../../core/store.ts";
import {
  discoverUmbrellaHints,
  noTreeReason,
  resolveTrackerRoot,
  storeTreeOf,
} from "../../core/tracker-root.ts";
import { errorMessage } from "../../runtime.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  parseJsonRecord,
  readStringArray,
  type JsonRecord,
} from "../contracts/json.ts";
import {
  DARIUS_MCP_TOOLS,
  findDariusTool,
  findHumanOnlyAction,
} from "./catalog.ts";
import { resolveControlPlaneConnection } from "./origin.ts";
import {
  parseJsonValue,
  toolError,
  toolSuccess,
  type McpPromptDefinition,
  type McpPromptResult,
  type McpResourceDefinition,
  type McpResourceReadResult,
  type McpTextContent,
  type McpToolDefinition,
  type McpToolResult,
} from "./protocol.ts";
import type { McpServerAdapter } from "./server.ts";
import { createMcpSkillsCatalog, type McpSkillsCatalog } from "./skills.ts";

const CLI_ENTRY = fileURLToPath(new URL("../../cli.ts", import.meta.url));
const DEFAULT_CLI_TIMEOUT_MS = 120_000;
const REMOTE_FETCH_TIMEOUT_MS = 30_000;
const MAX_CHILD_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface LocalMcpAdapterOptions {
  readonly cwd: string;
  readonly defaultProject?: string;
  readonly urlOverride?: string;
  readonly remoteOnly?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly skills?: McpSkillsCatalog;
}

interface LocalCliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function strArg(args: JsonRecord, key: string): string | null {
  const value = args[key];
  if (!isNonEmptyString(value)) return null;
  return value.trim();
}

function boolArg(args: JsonRecord, key: string): boolean {
  return isBoolean(args[key]) ? args[key] : false;
}

function intArg(args: JsonRecord, key: string): number | null {
  const value = args[key];
  if (!isFiniteNumber(value) || !Number.isInteger(value)) return null;
  return value;
}

function executionMode(args: JsonRecord): "auto" | "local" | "remote" {
  const raw = strArg(args, "mode");
  if (raw === "local" || raw === "remote") return raw;
  return "auto";
}

function isUnattendedRunEnv(): boolean {
  const run = process.env.DARIUS_RUN?.trim() ?? "";
  const policy = process.env.DARIUS_RUN_POLICY?.trim() ?? "";
  return run.length > 0 || policy.length > 0 || isInsideMask();
}

function validateSafePositional(value: string, label: string): McpToolResult | null {
  if (value.startsWith("-")) {
    return toolError(`invalid ${label}: positional values must not start with '-'`, {
      code: "invalid_params",
      field: label,
    });
  }
  return null;
}

function stripLocalOnlyArgs(args: JsonRecord): JsonRecord {
  const entries: [string, JsonValue][] = [];
  for (const [key, value] of Object.entries(args)) {
    if (key === "cwd" || key === "project" || key === "mode") continue;
    entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

async function runLocalDariusCli(
  argv: readonly string[],
  opts: {
    readonly cwd: string;
    readonly project?: string;
    readonly stdin?: string;
    readonly timeoutMs?: number;
  },
): Promise<LocalCliRun> {
  if (opts.project !== undefined && opts.project.startsWith("-")) {
    return { code: 2, stdout: "", stderr: "invalid project name: must not start with '-'" };
  }
  const fullArgv: string[] = [];
  const verb = argv[0];
  if (verb !== undefined) fullArgv.push(verb);
  if (opts.project !== undefined && opts.project.length > 0) {
    fullArgv.push(`--project=${opts.project}`);
  }
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token !== undefined) fullArgv.push(token);
  }

  const childEnv: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete childEnv.DARIUS_TRACKER_ROOT;
  delete childEnv.DARIUS_CHECKOUT_ROOT;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;

  try {
    return await new Promise<LocalCliRun>((resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [...process.execArgv, CLI_ENTRY, ...fullArgv], {
        cwd: opts.cwd,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let outBytes = 0;
      let errBytes = 0;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
      }, timeoutMs);
      timer.unref();

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        outBytes += Buffer.byteLength(chunk, "utf8");
        if (outBytes <= MAX_CHILD_OUTPUT_BYTES) stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        errBytes += Buffer.byteLength(chunk, "utf8");
        if (errBytes <= MAX_CHILD_OUTPUT_BYTES) stderr += chunk;
      });
      child.once("error", (cause) => {
        clearTimeout(timer);
        rejectRun(cause);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        const run: LocalCliRun = timedOut
          ? { code: 3, stdout, stderr: `darius ${verb ?? ""} timed out after ${String(timeoutMs)}ms` }
          : { code: code ?? 1, stdout, stderr };
        resolveRun(run);
      });

      if (opts.stdin !== undefined) {
        child.stdin.write(opts.stdin);
      }
      child.stdin.end();
    });
  } catch (cause) {
    return {
      code: 3,
      stdout: "",
      stderr: `cannot start darius ${verb ?? ""}: ${errorMessage(cause)}`,
    };
  }
}

function collectLocalProjects(): readonly JsonRecord[] {
  const bySlug = new Map<string, JsonRecord>();
  for (const [name, dir] of readLinks()) {
    if (!existsSync(dir)) continue;
    try {
      const where = resolveTrackerRoot(dir, null);
      bySlug.set(name, {
        project: name,
        checkout: dir,
        mode: where.mode,
        trackerRoot: where.trackerRoot,
      });
    } catch {
      bySlug.set(name, {
        project: name,
        checkout: dir,
        mode: "unknown",
        trackerRoot: null,
      });
    }
  }
  for (const name of listProjects()) {
    if (bySlug.has(name)) continue;
    const tree = storeTreeOf(name);
    bySlug.set(name, {
      project: name,
      checkout: null,
      mode: existsSync(tree) ? "store" : "none",
      trackerRoot: existsSync(tree) ? tree : null,
    });
  }
  return [...bySlug.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([, rec]) => rec);
}

function serializePushOutput(output: PushTrackerJsonOutput): JsonRecord {
  const results: JsonValue[] = output.results.map((r) => ({
    slug: r.slug,
    workspaceId: r.workspaceId,
    treeDir: r.treeDir,
    dryRun: r.dryRun,
    imported: {
      milestones: r.imported.milestones,
      specs: r.imported.specs,
      specChecks: r.imported.specChecks,
      worklogThreads: r.imported.worklogThreads,
      worklogEntries: r.imported.worklogEntries,
    },
    remoteMilestoneTotal: r.remoteMilestoneTotal,
    missingRemoteSlugs: [...r.missingRemoteSlugs],
    extraRemoteSlugs: [...r.extraRemoteSlugs],
    parityOk: r.parityOk,
  }));
  const errors: JsonValue[] = output.errors.map((e): JsonRecord => {
    const entries: [string, JsonValue][] = [
      ["slug", e.slug],
      ["error", e.error],
    ];
    if (e.code !== undefined) entries.push(["code", e.code]);
    if (e.adoptUrl !== undefined) entries.push(["adoptUrl", e.adoptUrl]);
    if (e.passkeysUrl !== undefined) entries.push(["passkeysUrl", e.passkeysUrl]);
    if (e.credentialsCount !== undefined) entries.push(["credentialsCount", e.credentialsCount]);
    if (e.canStepUp !== undefined) entries.push(["canStepUp", e.canStepUp]);
    if (e.bootstrapConfigured !== undefined) entries.push(["bootstrapConfigured", e.bootstrapConfigured]);
    return Object.fromEntries(entries);
  });
  const outEntries: [string, JsonValue][] = [
    ["ok", output.ok],
    ["mode", "local"],
    ["dryRun", output.dryRun],
    ["controlPlaneUrl", output.controlPlaneUrl],
    ["results", results],
    ["errors", errors],
  ];
  if (output.code !== undefined) outEntries.push(["code", output.code]);
  if (output.adoptUrl !== undefined) outEntries.push(["adoptUrl", output.adoptUrl]);
  if (output.passkeysUrl !== undefined) outEntries.push(["passkeysUrl", output.passkeysUrl]);
  return Object.fromEntries(outEntries);
}

function parseCliJsonResult(
  run: LocalCliRun,
  opts: { readonly summaryOk: string; readonly allowExit1StructuredResult?: boolean },
): McpToolResult {
  const trimmed = run.stdout.trim();
  const parsed = trimmed.length > 0 ? parseJsonValue(trimmed) : null;
  if (run.code === 0) {
    if (parsed !== null && parsed.ok) {
      if (isJsonRecord(parsed.value) && parsed.value.ok === false && isString(parsed.value.error)) {
        return toolError(parsed.value.error, { exitCode: 0, mode: "local", output: parsed.value });
      }
      const data: JsonRecord = isJsonRecord(parsed.value)
        ? { ok: true, mode: "local", ...parsed.value }
        : { ok: true, mode: "local", data: parsed.value };
      return toolSuccess(data, opts.summaryOk);
    }
    return toolSuccess(
      { ok: true, mode: "local", stdout: trimmed, stderr: run.stderr.trim() },
      trimmed.length > 0 ? trimmed.split("\n")[0] : opts.summaryOk,
    );
  }

  // Only treat exit 1 JSON as non-error when it is a structured check/verify result WITHOUT a CLI error wrapper.
  if (
    opts.allowExit1StructuredResult === true &&
    run.code === 1 &&
    parsed !== null &&
    parsed.ok &&
    isJsonRecord(parsed.value) &&
    !(parsed.value.ok === false && isString(parsed.value.error))
  ) {
    return toolSuccess({ mode: "local", ...parsed.value }, `${opts.summaryOk} (exit 1)`);
  }

  const errText =
    run.stderr.trim() ||
    (parsed !== null && parsed.ok && isJsonRecord(parsed.value) && isString(parsed.value.error)
      ? parsed.value.error
      : trimmed) ||
    `darius exited with code ${String(run.code)}`;
  const extraEntries: [string, JsonValue][] = [
    ["mode", "local"],
    ["exitCode", run.code],
  ];
  if (parsed !== null && parsed.ok) extraEntries.push(["output", parsed.value]);
  if (run.stderr.trim().length > 0) extraEntries.push(["stderr", run.stderr.trim()]);
  return toolError(errText, Object.fromEntries(extraEntries));
}

function hasLocalTracker(cwd: string, project: string | undefined): boolean {
  try {
    return resolveTrackerRoot(cwd, project).mode !== "none";
  } catch {
    return false;
  }
}

function inferWorkspaceSlugForRemote(cwd: string, project: string | undefined): string | null {
  if (project !== undefined && project.trim().length > 0) return project.trim();
  try {
    const marker = readMarker(cwd);
    if (marker?.project !== undefined && marker.project.trim().length > 0) return marker.project.trim();
  } catch {
    // Fall through to env or tracker-root discovery.
  }
  const envProj = process.env.DARIUS_PROJECT?.trim();
  if (envProj !== undefined && envProj.length > 0) return envProj;
  try {
    const where = resolveTrackerRoot(cwd);
    if (where.project !== null && where.project.trim().length > 0) return where.project.trim();
  } catch {
    // No local tracker marker; caller must supply workspace explicitly.
  }
  return null;
}

function withInferredWorkspace(args: JsonRecord, cwd: string, project: string | undefined): JsonRecord {
  if (strArg(args, "workspace") !== null) return args;
  const inferred = inferWorkspaceSlugForRemote(cwd, project);
  if (inferred === null) return args;
  return { ...args, workspace: inferred };
}

function listAllLocalMcpTools(): readonly McpToolDefinition[] {
  return DARIUS_MCP_TOOLS.map((spec) => spec.definition);
}

/** Create the local stdio MCP server adapter for `darius mcp`. */
export function createLocalMcpAdapter(opts: LocalMcpAdapterOptions): McpServerAdapter {
  const skills = opts.skills ?? createMcpSkillsCatalog();
  const doFetch = opts.fetchFn ?? fetch;

  function effectiveCwd(args: JsonRecord): string {
    const custom = strArg(args, "cwd");
    return custom !== null ? resolve(opts.cwd, custom) : opts.cwd;
  }

  function effectiveProject(args: JsonRecord): string | undefined {
    return strArg(args, "project") ?? opts.defaultProject;
  }

  function remoteConnection(): ReturnType<typeof resolveControlPlaneConnection> {
    return resolveControlPlaneConnection({ urlOverride: opts.urlOverride ?? null });
  }

  async function proxyRemoteTool(
    toolName: string,
    rawArgs: JsonRecord,
  ): Promise<McpToolResult> {
    let conn: ReturnType<typeof resolveControlPlaneConnection>;
    try {
      conn = remoteConnection();
    } catch (cause) {
      return toolError(errorMessage(cause), { code: "invalid_url" });
    }
    if (conn.controlPlaneUrl === null) {
      return toolError(
        'no v2 Control Plane URL configured: pass --url <https://...>, set DARIUS_V2_URL, or run `darius console --exec "/db remote <url>"`',
        { code: "no_control_plane_url" },
      );
    }

    const headers = new Headers();
    headers.set("content-type", "application/json");
    if (conn.bearerToken !== null) {
      headers.set("authorization", `Bearer ${conn.bearerToken}`);
    }

    const remoteArgs = stripLocalOnlyArgs(rawArgs);
    const rpcBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: remoteArgs },
    });

    let res: Response;
    try {
      res = await doFetch(`${conn.controlPlaneUrl}/v2/mcp`, {
        method: "POST",
        headers,
        body: rpcBody,
        redirect: "error",
        signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
      });
    } catch (cause) {
      return toolError(`cannot reach Control Plane at ${conn.controlPlaneUrl}: ${errorMessage(cause)}`, {
        code: "network_unreachable",
        controlPlaneUrl: conn.controlPlaneUrl,
      });
    }

    const text = await res.text();
    const parsed = parseJsonRecord(text);
    if (!res.ok) {
      const msg =
        parsed.ok && isString(parsed.value.error)
          ? parsed.value.error
          : `Control Plane POST /v2/mcp failed (${String(res.status)}): ${text}`;
      return toolError(msg, {
        code: res.status === 401 || res.status === 403 ? "forbidden" : "remote_http_error",
        status: res.status,
        controlPlaneUrl: conn.controlPlaneUrl,
      });
    }

    if (!parsed.ok) {
      return toolError(`invalid JSON-RPC response from Control Plane: ${text.slice(0, 200)}`, {
        code: "remote_protocol_error",
      });
    }

    if (isJsonRecord(parsed.value.error)) {
      const errObj = parsed.value.error;
      const errMsg = isString(errObj.message) ? errObj.message : "remote MCP error";
      const rpcCode = isFiniteNumber(errObj.code) ? errObj.code : -32603;
      return toolError(errMsg, { code: "remote_rpc_error", rpcCode });
    }

    if (!isJsonRecord(parsed.value.result)) {
      return toolError("Control Plane returned empty MCP result", { code: "remote_protocol_error" });
    }

    const resObj = parsed.value.result;
    const content: McpTextContent[] = [];
    if (Array.isArray(resObj.content)) {
      for (const item of resObj.content) {
        if (isJsonRecord(item) && item.type === "text" && isString(item.text)) {
          content.push({ type: "text", text: item.text });
        }
      }
    }
    const structuredContent = isJsonRecord(resObj.structuredContent) ? resObj.structuredContent : undefined;
    const isError = resObj.isError === true;
    const finalContent: readonly McpTextContent[] =
      content.length > 0 ? content : [{ type: "text", text: JSON.stringify(structuredContent ?? {}) }];
    if (structuredContent !== undefined && isError) {
      return { content: finalContent, structuredContent, isError: true };
    }
    if (structuredContent !== undefined) {
      return { content: finalContent, structuredContent };
    }
    if (isError) {
      return { content: finalContent, isError: true };
    }
    return { content: finalContent };
  }

  function shouldRouteRemote(args: JsonRecord): boolean {
    if (opts.remoteOnly === true) return true;
    const mode = executionMode(args);
    if (mode === "remote") return true;
    if (mode === "local") return false;
    const ws = strArg(args, "workspace");
    const explicitProject = strArg(args, "project");
    const explicitCwd = strArg(args, "cwd");
    if (ws !== null && explicitProject === null && explicitCwd === null) {
      return true;
    }
    const cwd = effectiveCwd(args);
    const project = effectiveProject(args);
    if (explicitProject !== null || hasLocalTracker(cwd, project)) {
      return false;
    }
    try {
      return remoteConnection().controlPlaneUrl !== null;
    } catch {
      return false;
    }
  }

  function listPrompts(): readonly McpPromptDefinition[] {
    return skills.listPrompts();
  }

  async function getPrompt(name: string, args: JsonRecord): Promise<McpPromptResult | null> {
    return skills.getPrompt(name, args);
  }

  function listResources(): readonly McpResourceDefinition[] {
    return skills.listResources();
  }

  async function readResource(uri: string): Promise<McpResourceReadResult | null> {
    return skills.readResource(uri);
  }

  async function callTool(name: string, args: JsonRecord): Promise<McpToolResult> {
    const humanOnly = findHumanOnlyAction(name);
    if (humanOnly !== null) {
      let origin = "";
      try {
        origin = remoteConnection().controlPlaneUrl ?? "";
      } catch {
        origin = "";
      }
      return toolError(
        `${humanOnly.reason} Open ${origin}${humanOnly.uiPath} to complete this action as a human operator.`,
        {
          code: "human_approval_required",
          action: humanOnly.action,
          uiUrl: `${origin}${humanOnly.uiPath}`,
          passkeysUrl: `${origin}/v2/ui/settings/models#passkeys`,
        },
      );
    }

    const spec = findDariusTool(name);
    if (spec === null) {
      return toolError(`unknown tool: ${name}`, { code: "unknown_tool" });
    }

    const cwd = effectiveCwd(args);
    const project = effectiveProject(args);
    if (project !== undefined) {
      const badProj = validateSafePositional(project, "project");
      if (badProj !== null) return badProj;
    }

    // --- Always-local tools ---
    if (name === "darius_skills_list") {
      const skillItems = skills.listSkillSummaries().map((s) => ({
        slug: s.slug,
        name: s.name,
        uri: s.uri,
        description: s.description,
      }));
      const workflows = skills.listWorkflowPrompts().map((w) => ({
        name: w.name,
        description: w.description,
      }));
      return toolSuccess(
        {
          ok: true,
          mode: "local",
          count: skillItems.length,
          skills: skillItems,
          workflows,
        },
        `${String(skillItems.length)} canonical Darius skills and ${String(workflows.length)} workflow prompts available.`,
      );
    }

    if (name === "darius_skill_get") {
      const skillRef = strArg(args, "skill");
      if (skillRef === null) return toolError("skill is required", { code: "invalid_params" });
      const doc = skills.getSkillByRef(skillRef);
      if (doc === null) {
        return toolError(`unknown Darius skill: ${skillRef}`, { code: "not_found" });
      }
      return toolSuccess(
        {
          ok: true,
          mode: "local",
          slug: doc.slug,
          name: doc.name,
          uri: doc.uri,
          description: doc.description,
          text: doc.text,
        },
        `Loaded Darius skill '${doc.name}' (${doc.uri}).`,
      );
    }

    if (name === "darius_root") {
      try {
        const report = rootReport(cwd, project);
        const hints = discoverUmbrellaHints(cwd);
        const reason = report.mode === "none" ? noTreeReason(cwd, project) : null;
        return toolSuccess(
          {
            ok: true,
            cwd,
            mode: report.mode,
            trackerRoot: report.trackerRoot,
            project: report.project,
            linked: report.linked,
            belowProjects: [...hints.below],
            nearbyProjects: [...hints.nearby],
            reason,
          },
          report.mode === "none"
            ? `No tracker tree in ${cwd}${hints.below.length > 0 ? ` (below: ${hints.below.join(", ")})` : hints.nearby.length > 0 ? ` (nearby: ${hints.nearby.join(", ")})` : ""}.`
            : `Tracker (${report.mode}): ${report.trackerRoot ?? ""} (project=${report.project ?? "none"}).`,
        );
      } catch (cause) {
        return toolError(errorMessage(cause), { code: "root_error" });
      }
    }

    if (name === "darius_v2_push_tracker") {
      if (isUnattendedRunEnv()) {
        return toolError("darius_v2_push_tracker cannot run inside an unattended ritual or sandboxed run", {
          code: "unattended_run_forbidden",
        });
      }
      try {
        // Security invariant: never accept a model-supplied URL; use only startup-configured origin.
        const outcome = await executeV2PushTracker({
          cwd,
          project: strArg(args, "project") ?? (boolArg(args, "allProjects") ? undefined : opts.defaultProject),
          asSlug: strArg(args, "asSlug") ?? undefined,
          allProjects: boolArg(args, "allProjects"),
          dryRun: boolArg(args, "dryRun"),
          url: opts.urlOverride,
          fetchFn: doFetch,
        });
        const payload = serializePushOutput(outcome.output);
        if (outcome.output.code === "passkey_required") {
          const first = outcome.output.errors.find((e) => e.code === "passkey_required");
          return toolError(
            first?.error ?? `Passkey step-up required: open ${outcome.output.adoptUrl ?? "/v2/ui"}`,
            payload,
          );
        }
        if (outcome.output.code === "approver_device_required") {
          const first = outcome.output.errors.find((e) => e.code === "approver_device_required");
          return toolError(
            first?.error ?? `Approver device required: open ${outcome.output.adoptUrl ?? "/v2/ui"} on an approver device`,
            payload,
          );
        }
        if (!outcome.output.ok) {
          const firstErr = outcome.output.errors[0]?.error ?? "push-tracker parity or push failed";
          return toolError(firstErr, payload);
        }
        const totalMs = outcome.output.results.reduce((acc, r) => acc + r.imported.milestones, 0);
        return toolSuccess(
          payload,
          outcome.output.dryRun
            ? `Dry-run parity ok for ${String(outcome.output.results.length)} tree(s) (${String(totalMs)} milestones).`
            : `Pushed ${String(outcome.output.results.length)} tree(s) (${String(totalMs)} milestones) with parity ok.`,
        );
      } catch (cause) {
        return toolError(errorMessage(cause), { code: "push_tracker_error" });
      }
    }

    // --- Always-remote v2 Control Plane tools ---
    if (
      name === "darius_workers_list" ||
      name === "darius_jobs_list" ||
      name === "darius_job_upsert" ||
      name === "darius_djinns_list" ||
      name === "darius_djinn_thread" ||
      name === "darius_djinn_message" ||
      name === "darius_djinn_order" ||
      name === "darius_memory_query" ||
      name === "darius_memory_flush" ||
      name === "darius_mcp_events_list" ||
      name === "darius_mcp_events_poll"
    ) {
      return await proxyRemoteTool(name, args);
    }

    if (opts.remoteOnly === true && executionMode(args) === "local") {
      return toolError("local tracker mode is disabled (--remote-only); use the remote v2 Control Plane", {
        code: "remote_only_mode",
        tool: name,
      });
    }

    if (name === "darius_workspaces_list") {
      if (opts.remoteOnly === true) {
        return await proxyRemoteTool(name, {});
      }
      const localProjects = collectLocalProjects();
      const mode = executionMode(args);
      if (mode === "local") {
        return toolSuccess(
          {
            ok: true,
            mode: "local",
            workspaces: [],
            unregisteredWorkerRepos: [],
            localProjects: [...localProjects],
          },
          `${String(localProjects.length)} local Darius projects.`,
        );
      }
      let hasRemote = false;
      let remoteUrl: string | null = null;
      try {
        remoteUrl = remoteConnection().controlPlaneUrl;
        hasRemote = remoteUrl !== null;
      } catch (cause) {
        if (mode === "remote") return toolError(errorMessage(cause), { code: "invalid_url" });
      }
      if (!hasRemote) {
        if (mode === "remote") {
          return await proxyRemoteTool(name, args);
        }
        return toolSuccess(
          {
            ok: true,
            mode: "local_only",
            controlPlaneUrl: null,
            workspaces: [],
            unregisteredWorkerRepos: [],
            localProjects: [...localProjects],
          },
          `${String(localProjects.length)} local Darius projects (no v2 Control Plane configured).`,
        );
      }
      const remoteRes = await proxyRemoteTool(name, {});
      if (remoteRes.isError === true) {
        if (mode === "remote") return remoteRes;
        return toolSuccess(
          {
            ok: true,
            mode: "local_fallback",
            controlPlaneUrl: remoteUrl,
            remoteError: remoteRes.content[0]?.text ?? "Control Plane unreachable",
            workspaces: [],
            unregisteredWorkerRepos: [],
            localProjects: [...localProjects],
          },
          `${String(localProjects.length)} local projects (Control Plane unreachable).`,
        );
      }
      const mergedEntries: [string, JsonValue][] = Object.entries(
        remoteRes.structuredContent ?? { ok: true },
      );
      mergedEntries.push(["controlPlaneUrl", remoteUrl], ["localProjects", [...localProjects]]);
      return toolSuccess(
        Object.fromEntries(mergedEntries),
        `${remoteRes.content[0]?.text ?? "Listed remote workspaces."} ${String(localProjects.length)} local projects.`,
      );
    }

    if (name === "darius_workspace_get") {
      const ws = strArg(args, "workspace");
      if (ws === null) return toolError("workspace is required", { code: "invalid_params" });
      if (opts.remoteOnly === true) {
        return await proxyRemoteTool(name, { workspace: ws });
      }
      const mode = executionMode(args);
      if (mode === "local") {
        const local = collectLocalProjects().find((p) => p.project === ws) ?? null;
        return toolSuccess(
          { ok: true, mode: "local", registered: false, localProject: local },
          local !== null ? `Found local project '${ws}'.` : `Local project '${ws}' not found.`,
        );
      }
      const remoteRes = await proxyRemoteTool(name, { workspace: ws });
      if (remoteRes.isError !== true && remoteRes.structuredContent !== undefined) {
        const local = collectLocalProjects().find((p) => p.project === ws) ?? null;
        return toolSuccess(
          { ...remoteRes.structuredContent, localProject: local },
          remoteRes.content[0]?.text,
        );
      }
      return remoteRes;
    }

    if (name === "darius_status") {
      if (shouldRouteRemote(args)) {
        return await proxyRemoteTool(name, args);
      }
      const argv = ["status", "--json"];
      if (boolArg(args, "detailed")) argv.push("--detailed");
      const run = await runLocalDariusCli(argv, { cwd, project });
      return parseCliJsonResult(run, { summaryOk: "Local Darius tracker status." });
    }

    if (
      opts.remoteOnly === true &&
      (name === "darius_verify_item" ||
        name === "darius_verify" ||
        name === "darius_work_verify" ||
        name === "darius_work_commit_check")
    ) {
      return toolError(
        `${name} writes to the local v1 tracker and is disabled in --remote-only mode. Run checks directly in the repo and record progress via remote v2 MCP tools (darius_spec_mark, darius_worklog_append).`,
        { code: "remote_only_mode", tool: name },
      );
    }

    // --- Dual-mode tools (route to remote if requested or no local tracker; else local CLI) ---
    if (
      name !== "darius_verify_item" &&
      name !== "darius_verify" &&
      name !== "darius_work_verify" &&
      name !== "darius_work_commit_check" &&
      shouldRouteRemote(args)
    ) {
      const forwarded = opts.remoteOnly === true ? withInferredWorkspace(args, cwd, project) : args;
      return await proxyRemoteTool(name, forwarded);
    }

    switch (name) {
      case "darius_milestones_list": {
        const run = await runLocalDariusCli(["list", "milestones", "--json"], { cwd, project });
        const query = strArg(args, "q")?.toLowerCase() ?? "";
        if (run.code === 0) {
          const parsed = parseJsonValue(run.stdout.trim());
          if (parsed.ok && Array.isArray(parsed.value)) {
            const matches =
              query.length === 0
                ? parsed.value
                : parsed.value.filter((item) => JSON.stringify(item).toLowerCase().includes(query));
            return toolSuccess(
              { ok: true, mode: "local", query, total: parsed.value.length, matches },
              `Matched ${String(matches.length)} of ${String(parsed.value.length)} local milestones.`,
            );
          }
        }
        return parseCliJsonResult(run, { summaryOk: "Listed local milestones." });
      }

      case "darius_milestone_get": {
        const milestone = strArg(args, "milestone");
        if (milestone === null) return toolError("milestone is required", { code: "invalid_params" });
        const bad = validateSafePositional(milestone, "milestone");
        if (bad !== null) return bad;
        const msRun = await runLocalDariusCli(["list", "milestones", "--json"], { cwd, project });
        if (msRun.code !== 0) return parseCliJsonResult(msRun, { summaryOk: "Milestone detail." });
        const specsRun = await runLocalDariusCli(["list", "specs", `--milestone=${milestone}`, "--json"], {
          cwd,
          project,
        });
        const wlRun = await runLocalDariusCli(["worklog", "list", `--milestone=${milestone}`, "--json"], {
          cwd,
          project,
        });
        const parsedMs = parseJsonValue(msRun.stdout.trim());
        const parsedSpecs = parseJsonValue(specsRun.stdout.trim());
        const parsedWl = parseJsonValue(wlRun.stdout.trim());
        const lower = milestone.toLowerCase();
        let matched: JsonValue = null;
        if (parsedMs.ok && Array.isArray(parsedMs.value)) {
          matched =
            parsedMs.value.find(
              (m) =>
                isJsonRecord(m) &&
                ((isString(m.slug) && m.slug.toLowerCase() === lower) ||
                  (isString(m.folder) && m.folder.toLowerCase() === lower) ||
                  (isString(m.id) && m.id.toLowerCase() === lower)),
            ) ?? null;
        }
        return toolSuccess(
          {
            ok: true,
            mode: "local",
            milestone: matched,
            specs: parsedSpecs.ok ? parsedSpecs.value : [],
            worklogThreads: parsedWl.ok ? parsedWl.value : [],
          },
          `Loaded local milestone detail for '${milestone}'.`,
        );
      }

      case "darius_specs_list": {
        const argv = ["list", "specs", "--json"];
        const ms = strArg(args, "milestone");
        const session = strArg(args, "session");
        const statusFilter = strArg(args, "status")?.toLowerCase() ?? null;
        if (ms !== null) argv.push(`--milestone=${ms}`);
        if (session !== null) argv.push(`--session=${session}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        if (run.code === 0 && statusFilter !== null) {
          const parsed = parseJsonValue(run.stdout.trim());
          if (parsed.ok && Array.isArray(parsed.value)) {
            const filtered = parsed.value.filter(
              (entry) =>
                isJsonRecord(entry) &&
                isString(entry.status) &&
                entry.status.toLowerCase() === statusFilter,
            );
            return toolSuccess(
              { ok: true, mode: "local", count: filtered.length, specs: filtered },
              `${String(filtered.length)} local specs matched status '${statusFilter}'.`,
            );
          }
        }
        return parseCliJsonResult(run, { summaryOk: "Listed local specs." });
      }

      case "darius_spec_get": {
        const specPath = strArg(args, "spec");
        if (specPath === null) return toolError("spec is required", { code: "invalid_params" });
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const run = await runLocalDariusCli(["show", "--json", specPath], { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Loaded spec ${specPath}.` });
      }

      case "darius_spec_check": {
        const specPath = strArg(args, "spec");
        if (specPath === null) return toolError("spec is required", { code: "invalid_params" });
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const run = await runLocalDariusCli(["spec", "check", "--json", specPath], { cwd, project });
        return parseCliJsonResult(run, {
          summaryOk: `Checked spec ${specPath}.`,
          allowExit1StructuredResult: true,
        });
      }

      case "darius_next": {
        const argv = ["next", "--json"];
        const session = strArg(args, "session");
        if (session !== null) argv.push(`--session=${session}`);
        if (boolArg(args, "force")) argv.push("--force");
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, {
          summaryOk: "Resolved next ready spec.",
          allowExit1StructuredResult: true,
        });
      }

      case "darius_worklog_list": {
        const argv = ["worklog", "list", "--json"];
        const ms = strArg(args, "milestone");
        if (boolArg(args, "active")) argv.push("--active");
        if (ms !== null) argv.push(`--milestone=${ms}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: "Listed local worklog threads." });
      }

      case "darius_vigils_list": {
        const argv = ["vigil", "list", "--json"];
        if (boolArg(args, "all")) argv.push("--all");
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: "Listed local vigils." });
      }

      case "darius_candles_list": {
        const argv = ["candle", "list", "--json"];
        const st = strArg(args, "state");
        if (st !== null) {
          argv.push(`--status=${st}`);
        } else if (boolArg(args, "all")) {
          argv.push("--all");
        }
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: "Listed local Candles." });
      }

      case "darius_due": {
        const allProjects = boolArg(args, "allProjects");
        const argv = ["due", "--json"];
        if (allProjects) argv.push("--all-projects");
        const run = await runLocalDariusCli(argv, {
          cwd,
          project: allProjects ? undefined : project,
        });
        return parseCliJsonResult(run, { summaryOk: "Listed due rituals and vigils." });
      }

      case "darius_milestone_add": {
        const slug = strArg(args, "slug");
        const title = strArg(args, "title");
        if (slug === null || title === null) {
          return toolError("slug and title are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(slug, "slug");
        if (bad !== null) return bad;
        const owner = strArg(args, "owner") ?? defaultWho();
        const argv = [
          "add",
          "milestone",
          `--name=${title}`,
          `--slug=${slug}`,
          `--owner=${owner}`,
        ];
        const targetDate = strArg(args, "targetDate");
        const num = intArg(args, "number");
        if (targetDate !== null) argv.push(`--target=${targetDate}`);
        if (num !== null) argv.push(`--number=${String(num)}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Created milestone ${slug}.` });
      }

      case "darius_spec_add": {
        const milestone = strArg(args, "milestone");
        const title = strArg(args, "title");
        if (milestone === null || title === null) {
          return toolError("milestone and title are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(milestone, "milestone");
        if (bad !== null) return bad;
        const template = strArg(args, "template") ?? "generic";
        const argv = [
          "add",
          "spec",
          `--milestone=${milestone}`,
          `--name=${title}`,
          `--template=${template}`,
        ];
        const depsArr = args.dependsOn === undefined ? [] : readStringArray(args.dependsOn);
        if (depsArr === null) return toolError("dependsOn must be an array of strings", { code: "invalid_params" });
        for (const dep of depsArr) argv.push(`--depends-on=${dep}`);
        const agent = strArg(args, "agent");
        if (agent !== null) argv.push(`--agent=${agent}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Created spec '${title}' in ${milestone}.` });
      }

      case "darius_spec_mark": {
        const specPath = strArg(args, "spec");
        const itemIndex = intArg(args, "itemIndex");
        const status = strArg(args, "status");
        if (specPath === null || itemIndex === null || itemIndex < 0 || status === null) {
          return toolError("spec, non-negative itemIndex, and status are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        if (status === "failed") {
          return toolError(
            "local tracker mark does not support 'failed'; use 'blocked' or 'pending' locally (or mode: 'remote' on v2)",
            { code: "invalid_params" },
          );
        }
        const flagMap: ReadonlyMap<string, string> = new Map([
          ["verified", "--verified"],
          ["in_progress", "--in-progress"],
          ["blocked", "--blocked"],
          ["skipped", "--skipped"],
          ["pending", "--pending"],
        ]);
        const statusFlag = flagMap.get(status);
        if (statusFlag === undefined) {
          return toolError(`invalid status: ${status}`, { code: "invalid_params" });
        }
        const argv = ["mark", specPath, String(itemIndex), statusFlag];
        const evidence = strArg(args, "evidence");
        const override = strArg(args, "override");
        if (evidence !== null) argv.push(`--evidence=${evidence}`);
        if (override !== null) argv.push(`--override=${override}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Marked ${specPath}#${String(itemIndex)} ${status}.` });
      }

      case "darius_claim": {
        const specPath = strArg(args, "spec");
        if (specPath === null) return toolError("spec is required", { code: "invalid_params" });
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const argv = ["claim", "--json"];
        const session = strArg(args, "session");
        const ttl = strArg(args, "ttl");
        const ttlSeconds = intArg(args, "ttlSeconds");
        if (session !== null) argv.push(`--session=${session}`);
        if (ttl !== null) {
          argv.push(`--ttl=${ttl}`);
        } else if (ttlSeconds !== null) {
          argv.push(`--ttl=${String(Math.max(1, Math.ceil(ttlSeconds / 60)))}m`);
        }
        if (boolArg(args, "takeover")) argv.push("--takeover");
        argv.push(specPath);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Claimed ${specPath}.` });
      }

      case "darius_release": {
        const specPath = strArg(args, "spec");
        if (specPath === null) return toolError("spec is required", { code: "invalid_params" });
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const argv = ["release", "--json"];
        const session = strArg(args, "session");
        if (session !== null) argv.push(`--session=${session}`);
        if (boolArg(args, "force")) argv.push("--force");
        argv.push(specPath);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Released ${specPath}.` });
      }

      case "darius_worklog_open": {
        const milestone = strArg(args, "milestone");
        if (milestone === null) return toolError("milestone is required", { code: "invalid_params" });
        const bad = validateSafePositional(milestone, "milestone");
        if (bad !== null) return bad;
        const argv = ["worklog", "open", milestone];
        const specPath = strArg(args, "spec");
        const message = strArg(args, "message");
        const session = strArg(args, "session");
        if (specPath !== null) argv.push(`--spec=${specPath}`);
        if (message !== null) argv.push(`--message=${message}`);
        if (session !== null) argv.push(`--session=${session}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Opened worklog thread for ${milestone}.` });
      }

      case "darius_worklog_append": {
        const threadId = strArg(args, "threadId");
        const message = strArg(args, "message");
        if (threadId === null || message === null) {
          return toolError("threadId and message are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(threadId, "threadId");
        if (bad !== null) return bad;
        const section = strArg(args, "section") ?? "Notes";
        const argv = [
          "worklog",
          "append",
          threadId,
          `--section=${section}`,
          `--message=${message}`,
        ];
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Appended to worklog ${threadId}.` });
      }

      case "darius_worklog_set_stage": {
        const threadId = strArg(args, "threadId");
        const stage = strArg(args, "stage");
        if (threadId === null || stage === null) {
          return toolError("threadId and stage are required", { code: "invalid_params" });
        }
        const badThread = validateSafePositional(threadId, "threadId");
        if (badThread !== null) return badThread;
        const badStage = validateSafePositional(stage, "stage");
        if (badStage !== null) return badStage;
        const argv = ["worklog", "set-stage", threadId, stage];
        const commit = strArg(args, "commit");
        const noCode = strArg(args, "noCode");
        const session = strArg(args, "session");
        if (commit !== null) argv.push(`--commit=${commit}`);
        if (boolArg(args, "noGit")) argv.push("--no-git");
        if (noCode !== null) argv.push(`--no-code=${noCode}`);
        if (session !== null) argv.push(`--session=${session}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Set stage of ${threadId} to ${stage}.` });
      }

      case "darius_worklog_close": {
        const threadId = strArg(args, "threadId");
        if (threadId === null) return toolError("threadId is required", { code: "invalid_params" });
        const bad = validateSafePositional(threadId, "threadId");
        if (bad !== null) return bad;
        const status = strArg(args, "status") ?? "done";
        const argv = ["worklog", "close", threadId, `--status=${status}`];
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: `Closed worklog ${threadId} (${status}).` });
      }

      case "darius_verify_item": {
        const specPath = strArg(args, "spec");
        const itemIndex = intArg(args, "itemIndex");
        if (specPath === null || itemIndex === null || itemIndex < 0) {
          return toolError("spec and non-negative itemIndex are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const argv = ["verify-item", specPath, String(itemIndex)];
        if (boolArg(args, "dryRun")) argv.push("--dry-run");
        if (boolArg(args, "recheck")) argv.push("--recheck");
        const timeout = intArg(args, "timeoutSeconds");
        if (timeout !== null) argv.push(`--timeout=${String(timeout)}`);
        const run = await runLocalDariusCli(argv, {
          cwd,
          project,
          timeoutMs: timeout !== null ? (timeout + 15) * 1000 : DEFAULT_CLI_TIMEOUT_MS,
        });
        return parseCliJsonResult(run, { summaryOk: `Verified ${specPath}#${String(itemIndex)}.` });
      }

      case "darius_verify": {
        const specPath = strArg(args, "spec");
        if (specPath === null) return toolError("spec is required", { code: "invalid_params" });
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const argv = ["verify", specPath];
        if (boolArg(args, "dryRun")) argv.push("--dry-run");
        if (boolArg(args, "recheck")) argv.push("--recheck");
        const timeout = intArg(args, "timeoutSeconds");
        if (timeout !== null) argv.push(`--timeout=${String(timeout)}`);
        const run = await runLocalDariusCli(argv, {
          cwd,
          project,
          timeoutMs: timeout !== null ? (timeout + 15) * 1000 : DEFAULT_CLI_TIMEOUT_MS,
        });
        return parseCliJsonResult(run, { summaryOk: `Verified ${specPath}.` });
      }

      case "darius_work_plan": {
        const argv = ["work", "plan", "--json"];
        const batch = intArg(args, "batch");
        const override = strArg(args, "override");
        const session = strArg(args, "session");
        if (batch !== null) argv.push(`--batch=${String(batch)}`);
        if (boolArg(args, "skipCommitFirst")) argv.push("--skip-commit-first");
        if (override !== null) argv.push(`--override=${override}`);
        if (session !== null) argv.push(`--session=${session}`);
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, { summaryOk: "Ran work plan.", allowExit1StructuredResult: true });
      }

      case "darius_work_verify": {
        const specPath = strArg(args, "spec");
        const threadId = strArg(args, "threadId");
        const touched = readStringArray(args.touched);
        if (specPath === null || threadId === null || touched === null) {
          return toolError("spec, threadId, and touched array are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(specPath, "spec");
        if (bad !== null) return bad;
        const argv = [
          "work",
          "verify",
          `--thread=${threadId}`,
          `--touched=${touched.join(",")}`,
          "--json",
        ];
        const timeout = intArg(args, "timeoutSeconds");
        if (timeout !== null) argv.push(`--timeout=${String(timeout)}`);
        argv.push("--", specPath);
        const run = await runLocalDariusCli(argv, {
          cwd,
          project,
          timeoutMs: timeout !== null ? (timeout + 15) * 1000 : DEFAULT_CLI_TIMEOUT_MS,
        });
        return parseCliJsonResult(run, {
          summaryOk: `Ran work verify on ${specPath}.`,
          allowExit1StructuredResult: true,
        });
      }

      case "darius_work_commit_check": {
        const specs = readStringArray(args.specs);
        if (specs === null || specs.length === 0) {
          return toolError("specs must be a non-empty array of spec paths", { code: "invalid_params" });
        }
        for (const item of specs) {
          const bad = validateSafePositional(item, "specs");
          if (bad !== null) return bad;
        }
        const argv = ["work", "commit-check", "--json", "--", ...specs];
        const run = await runLocalDariusCli(argv, { cwd, project });
        return parseCliJsonResult(run, {
          summaryOk: "Ran work commit-check.",
          allowExit1StructuredResult: true,
        });
      }

      case "darius_candle_light": {
        const key = strArg(args, "key");
        const title = strArg(args, "title");
        const body = strArg(args, "body");
        if (key === null || title === null || body === null) {
          return toolError("key, title, and body are required", { code: "invalid_params" });
        }
        const bad = validateSafePositional(key, "key");
        if (bad !== null) return bad;
        const severity = strArg(args, "severity") ?? "medium";
        const argv = [
          "candle",
          "light",
          `--title=${title}`,
          `--severity=${severity}`,
          "--stdin",
          "--",
          key,
        ];
        const run = await runLocalDariusCli(argv, { cwd, project, stdin: body });
        return parseCliJsonResult(run, { summaryOk: `Lit local Candle '${key}'.` });
      }

      default: {
        return toolError(`unsupported tool: ${spec.definition.name}`, { code: "unknown_tool" });
      }
    }
  }

  return {
    listTools: listAllLocalMcpTools,
    callTool,
    listPrompts,
    getPrompt,
    listResources,
    readResource,
  };
}
