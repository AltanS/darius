/**
 * `darius v2 push-tracker [--project <name> | --all-projects] [--as <slug>] [--url <url>] [--dry-run] [--json]`
 *
 * One-way, idempotent push of local v1 markdown tracker tree(s) (store mode OR
 * git `.tracker/` mode) to a live darius v2 Control Plane
 * (`POST /v2/workspaces/:ws/tracker/import`).
 *
 * Read-only against the local v1 store. During coexistence, v1 remains the
 * writer for a migrated workspace until v2 cutover; re-pushing overwrites v2
 * rows for matching slugs with local v1 state.
 *
 * Security invariants:
 * - Refused inside unattended ritual/sandbox runs (`DARIUS_RUN` or mask).
 * - Stored console token (`v2-secrets.json`) is sent ONLY to the stored console
 *   origin (`v2-console.json`), never to an arbitrary `--url` or `DARIUS_V2_URL`.
 * - Non-loopback URLs must use `https://`; embedded URL credentials are refused.
 *
 * Exit codes (probe contract):
 * - 0: ok (every pushed tree matches remote slug-set parity, or dry-run ok)
 * - 1: push, parity, validation, or configuration error
 * - 2: usage error
 * - 3: inconclusive environment (network unreachable, or human passkey step-up
 *      required to create a new workspace before pushing)
 */

import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import { readLinks } from "../core/links.ts";
import { readMarker } from "../core/marker.ts";
import { isInsideMask } from "../core/sandbox.ts";
import { listProjects } from "../core/store.ts";
import { noTreeReason, resolveTrackerRoot, storeTreeOf } from "../core/tracker-root.ts";
import { errorMessage } from "../runtime.ts";
import { workspaceSlugProblem } from "../v2/contracts/api.ts";
import { isFiniteNumber, isJsonRecord, isString, parseJsonRecord } from "../v2/contracts/json.ts";
import type { TrackerBatchResult } from "../v2/control-plane/store.ts";
import { resolveControlPlaneConnection } from "../v2/mcp/origin.ts";
import { tryRenderQrTerminal } from "../v2/qr.ts";
import {
  ApproverDeviceRequiredError,
  collectTrackerTreePayload,
  PasskeyRequiredError,
  pushTrackerTreeToControlPlane,
  type ApproverDeviceRequiredDetails,
  type PasskeyRequiredDetails,
} from "../v2/tracker/push-to-remote.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius v2 push-tracker [--project <name> | --all-projects] [--as <slug>] [--url <url>] [--dry-run] [--json]",
  "       darius v2 export-markdown [--workspace <slug> | --all-workspaces] [--out <dir>] [--url <url>] [--json]",
].join("\n");

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_INCONCLUSIVE = 3;

interface CheckoutIcon {
  readonly iconKind: "emoji" | "image" | null;
  readonly iconValue: string | null;
}

interface PushTarget {
  readonly slug: string;
  readonly displayName: string;
  readonly treeDir: string;
  readonly iconKind: "emoji" | "image" | null;
  readonly iconValue: string | null;
}

export interface PushItemResult {
  readonly slug: string;
  readonly workspaceId: string | null;
  readonly treeDir: string;
  readonly dryRun: boolean;
  readonly imported: TrackerBatchResult;
  readonly remoteMilestoneTotal: number | null;
  readonly missingRemoteSlugs: readonly string[];
  readonly extraRemoteSlugs: readonly string[];
  readonly parityOk: boolean;
}

export interface PushItemError {
  readonly slug: string;
  readonly code?: "passkey_required" | "approver_device_required" | "network_unreachable";
  readonly error: string;
  readonly adoptUrl?: string;
  readonly passkeysUrl?: string;
  readonly credentialsCount?: number;
  readonly canStepUp?: boolean;
  readonly bootstrapConfigured?: boolean;
}

export interface PushTrackerJsonOutput {
  ok: boolean;
  code?: "passkey_required" | "approver_device_required";
  adoptUrl?: string;
  passkeysUrl?: string;
  dryRun: boolean;
  controlPlaneUrl: string | null;
  results: readonly PushItemResult[];
  errors: readonly PushItemError[];
}

export interface ExecuteV2PushTrackerOptions {
  readonly cwd: string;
  readonly project?: string;
  readonly asSlug?: string;
  readonly allProjects?: boolean;
  readonly dryRun?: boolean;
  readonly url?: string;
  readonly fetchFn?: typeof fetch;
}

export interface ExecuteV2PushTrackerOutcome {
  readonly exitCode: number;
  readonly output: PushTrackerJsonOutput;
  readonly passkeyNotes: readonly PasskeyRequiredDetails[];
  readonly approverNotes: readonly ApproverDeviceRequiredDetails[];
}

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function envText(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function iconFromCheckout(checkout: string | null): CheckoutIcon {
  if (checkout === null || !existsSync(checkout)) return { iconKind: null, iconValue: null };
  try {
    const icon = readMarker(checkout)?.icon;
    if (icon === undefined) return { iconKind: null, iconValue: null };
    if (icon.kind === "emoji") return { iconKind: "emoji", iconValue: icon.text };
    return { iconKind: "image", iconValue: icon.path };
  } catch {
    return { iconKind: null, iconValue: null };
  }
}

function isNetworkUnreachableError(cause: unknown): boolean {
  if (cause instanceof TypeError && /fetch failed/iu.test(cause.message)) return true;
  const msg = errorMessage(cause);
  return /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|fetch failed)\b/iu.test(msg);
}

function assertValidTargetSlug(slug: string, allowHintAs: boolean): void {
  const problem = workspaceSlugProblem(slug);
  if (problem === null) return;
  const hint = allowHintAs ? " (pass --as <valid-slug> to choose the v2 workspace slug)" : "";
  throw new UsageError(`invalid v2 workspace slug '${slug}': ${problem}${hint}`);
}

function resolvePushTargets(
  cwd: string,
  opts: { readonly project?: string; readonly allProjects: boolean; readonly asSlug?: string },
): PushTarget[] {
  if (opts.allProjects) {
    const bySlug = new Map<string, PushTarget>();
    // 1. Linked checkouts first: respect each checkout's live mode (git `.tracker/` vs store tree).
    for (const [name, dir] of readLinks()) {
      if (!existsSync(dir)) continue;
      try {
        const where = resolveTrackerRoot(dir, null);
        if (where.mode === "none") continue;
        bySlug.set(name, {
          slug: name,
          displayName: name,
          treeDir: where.trackerRoot,
          ...iconFromCheckout(where.checkout),
        });
      } catch {
        // Skip broken markers in unrelated linked checkouts during --all-projects discovery.
      }
    }
    // 2. Remaining unlinked store-only projects.
    for (const name of listProjects()) {
      if (bySlug.has(name)) continue;
      const tree = storeTreeOf(name);
      if (!existsSync(tree)) continue;
      bySlug.set(name, {
        slug: name,
        displayName: name,
        treeDir: tree,
        iconKind: null,
        iconValue: null,
      });
    }
    return [...bySlug.values()].toSorted((a, b) => a.slug.localeCompare(b.slug));
  }

  if (opts.project !== undefined) {
    const where = resolveTrackerRoot(cwd, opts.project);
    if (where.mode !== "none") {
      const slug = opts.asSlug ?? where.project ?? opts.project;
      assertValidTargetSlug(slug, opts.asSlug === undefined);
      return [
        {
          slug,
          displayName: slug,
          treeDir: where.trackerRoot,
          ...iconFromCheckout(where.checkout),
        },
      ];
    }
    const storeTree = storeTreeOf(opts.project);
    if (existsSync(storeTree)) {
      const slug = opts.asSlug ?? opts.project;
      assertValidTargetSlug(slug, opts.asSlug === undefined);
      return [
        {
          slug,
          displayName: slug,
          treeDir: storeTree,
          iconKind: null,
          iconValue: null,
        },
      ];
    }
    throw new Error(`no local tracker tree found for project '${opts.project}' (${noTreeReason(cwd, opts.project)})`);
  }

  const where = resolveTrackerRoot(cwd);
  if (where.mode !== "none") {
    const slug = opts.asSlug ?? where.project ?? basename(where.checkout);
    assertValidTargetSlug(slug, opts.asSlug === undefined);
    return [
      {
        slug,
        displayName: slug,
        treeDir: where.trackerRoot,
        ...iconFromCheckout(where.checkout),
      },
    ];
  }

  const ambient = envText("DARIUS_PROJECT");
  if (ambient !== undefined) {
    const storeTree = storeTreeOf(ambient);
    if (existsSync(storeTree)) {
      const slug = opts.asSlug ?? ambient;
      assertValidTargetSlug(slug, opts.asSlug === undefined);
      return [
        {
          slug,
          displayName: slug,
          treeDir: storeTree,
          iconKind: null,
          iconValue: null,
        },
      ];
    }
  }

  throw new Error(noTreeReason(cwd));
}

function formatResultLine(item: PushItemResult): string {
  const c = item.imported;
  const counts = `${String(c.milestones)} milestones, ${String(c.specs)} specs, ${String(c.specChecks)} checks, ${String(c.worklogThreads)} worklogs`;
  if (item.dryRun) {
    return `· ${item.slug} (dry-run): ${counts} (local parity ok)`;
  }
  if (!item.parityOk) {
    const details: string[] = [];
    if (item.missingRemoteSlugs.length > 0) details.push(`missing: ${item.missingRemoteSlugs.join(", ")}`);
    if (item.extraRemoteSlugs.length > 0) details.push(`extra in v2: ${item.extraRemoteSlugs.join(", ")}`);
    const suffix = details.length > 0 ? ` (${details.join("; ")})` : "";
    return `! ${item.slug}: pushed ${counts}, remote reports ${String(item.remoteMilestoneTotal ?? -1)} milestones${suffix}`;
  }
  return `✓ ${item.slug}: pushed ${counts} (remote: ${String(item.remoteMilestoneTotal ?? 0)}, parity ok)`;
}

function formatPasskeyGuidance(details: PasskeyRequiredDetails): string[] {
  const lines = [
    `· ${details.slug}: workspace is not registered on the Control Plane yet (human passkey step-up required).`,
  ];
  if (details.credentialsCount === 0) {
    if (!details.bootstrapConfigured) {
      lines.push("  0. Configure PASSKEY_BOOTSTRAP_SECRET on the Control Plane before enrolling a passkey.");
    } else {
      lines.push(`  0. Enroll your first passkey: ${details.passkeysUrl}`);
    }
  }
  if (!details.canStepUp) {
    lines.push("  note: this device is not in APPROVER_DEVICES; open the link from an approver device.");
  }
  lines.push(`  1. Open ${details.adoptUrl} and click "Adopt with Passkey".`);
  lines.push(`  2. Re-run: darius v2 push-tracker --project ${details.slug}`);
  return lines;
}

function formatApproverGuidance(details: ApproverDeviceRequiredDetails): string[] {
  return [
    `· ${details.slug}: workspace is not registered on the Control Plane yet (approver device required).`,
    `  1. Open ${details.adoptUrl} on an approver device (APPROVER_DEVICES) and click "Adopt".`,
    `  2. Re-run: darius v2 push-tracker --project ${details.slug}`,
  ];
}

/** Execute local v1-to-v2 tracker push programmatically (shared by CLI and MCP stdio). */
export async function executeV2PushTracker(
  opts: ExecuteV2PushTrackerOptions,
): Promise<ExecuteV2PushTrackerOutcome> {
  if (envText("DARIUS_RUN") !== undefined || envText("DARIUS_RUN_POLICY") !== undefined || isInsideMask()) {
    throw new Error("v2 push-tracker cannot run inside an unattended ritual or sandboxed run");
  }

  const project = opts.project;
  const asSlug = opts.asSlug;
  const allProjects = opts.allProjects === true;
  if (allProjects && project !== undefined) {
    throw new UsageError("use --project or --all-projects, not both");
  }
  if (allProjects && asSlug !== undefined) {
    throw new UsageError("use --as with a single project, not --all-projects");
  }
  if (asSlug !== undefined) {
    assertValidTargetSlug(asSlug, false);
  }
  const dryRun = opts.dryRun === true;
  const conn = resolveControlPlaneConnection({ urlOverride: opts.url ?? null });
  if (!dryRun && conn.controlPlaneUrl === null) {
    throw new Error(
      'no v2 Control Plane URL configured: pass --url <https://...>, set DARIUS_V2_URL, or run \'darius console --exec "/db remote <url>"\'',
    );
  }
  const controlPlaneUrl = conn.controlPlaneUrl;
  const bearerToken = conn.bearerToken;

  const targets = resolvePushTargets(opts.cwd, { project, allProjects, asSlug });
  const results: PushItemResult[] = [];
  const errors: PushItemError[] = [];
  const passkeyNotes: PasskeyRequiredDetails[] = [];
  const approverNotes: ApproverDeviceRequiredDetails[] = [];

  for (const target of targets) {
    try {
      const slugErr = workspaceSlugProblem(target.slug);
      if (slugErr !== null) {
        errors.push({ slug: target.slug, error: `${slugErr} (use --project ${target.slug} --as <valid-slug>)` });
        continue;
      }
      if (dryRun) {
        const collected = collectTrackerTreePayload(target.treeDir, `ws_${target.slug}`);
        results.push({
          slug: target.slug,
          workspaceId: null,
          treeDir: target.treeDir,
          dryRun: true,
          imported: collected.counts,
          remoteMilestoneTotal: null,
          missingRemoteSlugs: [],
          extraRemoteSlugs: [],
          parityOk: true,
        });
        continue;
      }
      if (controlPlaneUrl === null) {
        throw new Error("no v2 Control Plane URL configured");
      }
      const pushed = await pushTrackerTreeToControlPlane({
        controlPlaneUrl,
        slug: target.slug,
        displayName: target.displayName,
        treeDir: target.treeDir,
        iconKind: target.iconKind,
        iconValue: target.iconValue,
        bearerToken,
        fetchFn: opts.fetchFn,
      });
      results.push({
        slug: pushed.slug,
        workspaceId: pushed.workspaceId,
        treeDir: target.treeDir,
        dryRun: false,
        imported: pushed.imported,
        remoteMilestoneTotal: pushed.remoteMilestoneTotal,
        missingRemoteSlugs: pushed.missingRemoteSlugs,
        extraRemoteSlugs: pushed.extraRemoteSlugs,
        parityOk: pushed.parityOk,
      });
    } catch (cause) {
      if (cause instanceof PasskeyRequiredError) {
        passkeyNotes.push(cause.details);
        errors.push({
          slug: target.slug,
          code: "passkey_required",
          error: cause.message,
          adoptUrl: cause.details.adoptUrl,
          passkeysUrl: cause.details.passkeysUrl,
          credentialsCount: cause.details.credentialsCount,
          canStepUp: cause.details.canStepUp,
          bootstrapConfigured: cause.details.bootstrapConfigured,
        });
        continue;
      }
      if (cause instanceof ApproverDeviceRequiredError) {
        approverNotes.push(cause.details);
        errors.push({
          slug: target.slug,
          code: "approver_device_required",
          error: cause.message,
          adoptUrl: cause.details.adoptUrl,
          canStepUp: false,
        });
        continue;
      }
      if (isNetworkUnreachableError(cause)) {
        errors.push({ slug: target.slug, code: "network_unreachable", error: errorMessage(cause) });
        continue;
      }
      errors.push({ slug: target.slug, error: errorMessage(cause) });
    }
  }

  const allParityOk = results.every((item) => item.parityOk);
  const ok = errors.length === 0 && allParityOk;
  const hasHardError =
    !allParityOk ||
    errors.some(
      (e) => e.code !== "passkey_required" && e.code !== "approver_device_required" && e.code !== "network_unreachable",
    );
  const exitCode = ok ? EXIT_OK : hasHardError ? EXIT_FAILED : EXIT_INCONCLUSIVE;

  const firstPasskey = errors.find((e) => e.code === "passkey_required");
  const firstApprover = errors.find((e) => e.code === "approver_device_required");
  const output: PushTrackerJsonOutput = { ok, dryRun, controlPlaneUrl, results, errors };
  if (firstPasskey !== undefined) {
    output.code = "passkey_required";
    output.adoptUrl = firstPasskey.adoptUrl;
    output.passkeysUrl = firstPasskey.passkeysUrl;
  } else if (firstApprover !== undefined) {
    output.code = "approver_device_required";
    output.adoptUrl = firstApprover.adoptUrl;
  }

  return { exitCode, output, passkeyNotes, approverNotes };
}

async function runPushTracker(args: ParsedArgs): Promise<number> {
  if (args.positional.length > 1) throw new UsageError(USAGE);

  const allProjects = args.flags["all-projects"] === true;
  const outcome = await executeV2PushTracker({
    cwd: process.cwd(),
    project: stringFlag(args, "project"),
    asSlug: stringFlag(args, "as"),
    allProjects,
    dryRun: args.flags["dry-run"] === true,
    url: stringFlag(args, "url"),
  });

  if (args.json) {
    console.log(JSON.stringify(outcome.output));
    return outcome.exitCode;
  }

  if (outcome.output.results.length === 0 && outcome.output.errors.length === 0) {
    console.log("· no local tracker trees found");
    return EXIT_OK;
  }
  for (const item of outcome.output.results) {
    console.log(formatResultLine(item));
  }
  const singleAdopt = !allProjects && outcome.passkeyNotes.length + outcome.approverNotes.length === 1;
  for (const details of outcome.passkeyNotes) {
    for (const line of formatPasskeyGuidance(details)) {
      console.error(line);
    }
    if (singleAdopt && process.stderr.isTTY === true) {
      const approveAdoptUrl = details.adoptUrl.replace(
        /\/v2\/ui\?adopt=/u,
        "/v2/ui/approve?action=adopt-workspace&slug=",
      );
      const qr = tryRenderQrTerminal(approveAdoptUrl, { maxColumns: process.stderr.columns });
      if (qr.ok) {
        console.error("");
        console.error(qr.rendered);
        console.error(`  Phone approve link: ${approveAdoptUrl}`);
      }
    }
  }
  for (const details of outcome.approverNotes) {
    for (const line of formatApproverGuidance(details)) {
      console.error(line);
    }
    if (singleAdopt && process.stderr.isTTY === true) {
      const approveAdoptUrl = details.adoptUrl.replace(
        /\/v2\/ui\?adopt=/u,
        "/v2/ui/approve?action=adopt-workspace&slug=",
      );
      const qr = tryRenderQrTerminal(approveAdoptUrl, { maxColumns: process.stderr.columns });
      if (qr.ok) {
        console.error("");
        console.error(qr.rendered);
        console.error(`  Phone approve link: ${approveAdoptUrl}`);
      }
    }
  }
  for (const failure of outcome.output.errors) {
    if (failure.code === "passkey_required" || failure.code === "approver_device_required") continue;
    console.error(`! ${failure.slug}: ${failure.error}`);
  }
  return outcome.exitCode;
}

export interface ExportMarkdownItem {
  readonly slug: string;
  readonly workspaceId: string;
  readonly path: string | null;
  readonly bytes: number;
  readonly milestones: number;
  readonly specs: number;
  readonly specChecks: number;
  readonly worklogThreads: number;
  readonly markdown: string;
}

export interface ExportMarkdownOutcome {
  readonly exitCode: number;
  readonly controlPlaneUrl: string;
  readonly items: readonly ExportMarkdownItem[];
  readonly errors: readonly { readonly slug: string; readonly error: string }[];
}

/** Export markdown tracker snapshots from a remote darius v2 Control Plane. */
export async function executeV2ExportMarkdown(opts: {
  readonly cwd: string;
  readonly workspace?: string;
  readonly allWorkspaces?: boolean;
  readonly outDir?: string;
  readonly url?: string;
  readonly fetchFn?: typeof fetch;
}): Promise<ExportMarkdownOutcome> {
  if (opts.allWorkspaces === true && opts.workspace !== undefined) {
    throw new UsageError("use --workspace or --all-workspaces, not both");
  }
  const conn = resolveControlPlaneConnection({ urlOverride: opts.url ?? null });
  if (conn.controlPlaneUrl === null) {
    throw new Error(
      'no v2 Control Plane URL configured: pass --url <https://...>, set DARIUS_V2_URL, or run \'darius console --exec "/db remote <url>"\'',
    );
  }
  const baseUrl = conn.controlPlaneUrl;
  const doFetch = opts.fetchFn ?? fetch;
  const headers = new Headers();
  if (conn.bearerToken !== null) headers.set("authorization", `Bearer ${conn.bearerToken}`);

  let slugs: string[] = [];
  if (opts.allWorkspaces === true) {
    const res = await doFetch(`${baseUrl}/v2/workspaces`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`GET /v2/workspaces failed (${String(res.status)}): ${text}`);
    }
    const parsed = parseJsonRecord(text);
    if (!parsed.ok || !Array.isArray(parsed.value.workspaces)) {
      throw new Error(`unexpected GET /v2/workspaces response: ${text.slice(0, 200)}`);
    }
    for (const item of parsed.value.workspaces) {
      if (isJsonRecord(item) && isString(item.slug)) {
        slugs.push(item.slug);
      }
    }
    slugs = slugs.toSorted((a, b) => a.localeCompare(b));
  } else {
    let targetSlug = opts.workspace;
    if (targetSlug === undefined) {
      const marker = readMarker(opts.cwd);
      targetSlug = marker?.project ?? envText("DARIUS_PROJECT");
    }
    if (targetSlug === undefined || targetSlug.trim().length === 0) {
      throw new UsageError("pass --workspace <slug> or --all-workspaces (or run inside a repo with .darius.toml)");
    }
    assertValidTargetSlug(targetSlug.trim(), false);
    slugs = [targetSlug.trim()];
  }

  const outDirAbs = opts.outDir !== undefined ? resolve(opts.cwd, opts.outDir) : null;
  if (outDirAbs !== null) {
    mkdirSync(outDirAbs, { recursive: true });
  }

  const items: ExportMarkdownItem[] = [];
  const errors: Array<{ readonly slug: string; readonly error: string }> = [];

  for (const slug of slugs) {
    const slugProblem = workspaceSlugProblem(slug);
    if (slugProblem !== null) {
      errors.push({ slug, error: `illegal workspace slug: ${slugProblem}` });
      continue;
    }
    try {
      const res = await doFetch(`${baseUrl}/v2/workspaces/${encodeURIComponent(slug)}/tracker/export`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) {
        errors.push({ slug, error: `HTTP ${String(res.status)}: ${text.slice(0, 200)}` });
        continue;
      }
      const parsed = parseJsonRecord(text);
      if (!parsed.ok || !isString(parsed.value.markdown) || !isString(parsed.value.workspaceId)) {
        errors.push({ slug, error: "unexpected tracker export payload" });
        continue;
      }
      const markdown = parsed.value.markdown;
      const counts = isJsonRecord(parsed.value.counts) ? parsed.value.counts : {};
      let writtenPath: string | null = null;
      if (outDirAbs !== null) {
        writtenPath = join(outDirAbs, `${slug}.md`);
        const existingStat = lstatSync(writtenPath, { throwIfNoEntry: false });
        if (existingStat !== undefined && existingStat.isSymbolicLink()) {
          errors.push({ slug, error: `refusing to overwrite symlink at ${writtenPath}` });
          continue;
        }
        writeFileSync(writtenPath, markdown, "utf8");
      }
      items.push({
        slug,
        workspaceId: parsed.value.workspaceId,
        path: writtenPath,
        bytes: Buffer.byteLength(markdown, "utf8"),
        milestones: isFiniteNumber(counts.milestones) ? counts.milestones : 0,
        specs: isFiniteNumber(counts.specs) ? counts.specs : 0,
        specChecks: isFiniteNumber(counts.specChecks) ? counts.specChecks : 0,
        worklogThreads: isFiniteNumber(counts.worklogThreads) ? counts.worklogThreads : 0,
        markdown,
      });
    } catch (cause) {
      errors.push({ slug, error: errorMessage(cause) });
    }
  }

  return {
    exitCode: errors.length === 0 ? EXIT_OK : EXIT_FAILED,
    controlPlaneUrl: baseUrl,
    items,
    errors,
  };
}

async function runExportMarkdown(args: ParsedArgs): Promise<number> {
  if (args.positional.length > 1) throw new UsageError(USAGE);

  const allWorkspaces = args.flags["all-workspaces"] === true;
  const workspace = stringFlag(args, "workspace") ?? stringFlag(args, "project");
  const outDir = stringFlag(args, "out");
  if (allWorkspaces && outDir === undefined && !args.json) {
    throw new UsageError("--all-workspaces requires --out <dir> (or --json)");
  }

  const outcome = await executeV2ExportMarkdown({
    cwd: process.cwd(),
    workspace: allWorkspaces ? undefined : workspace,
    allWorkspaces,
    outDir,
    url: stringFlag(args, "url"),
  });

  if (args.json) {
    console.log(
      JSON.stringify({
        ok: outcome.exitCode === EXIT_OK,
        controlPlaneUrl: outcome.controlPlaneUrl,
        exported: outcome.items.map((item) => ({
          slug: item.slug,
          workspaceId: item.workspaceId,
          path: item.path,
          bytes: item.bytes,
          milestones: item.milestones,
          specs: item.specs,
          specChecks: item.specChecks,
          worklogThreads: item.worklogThreads,
        })),
        errors: outcome.errors,
      }),
    );
    return outcome.exitCode;
  }

  if (outDir === undefined && outcome.items.length === 1 && outcome.items[0] !== undefined) {
    process.stdout.write(outcome.items[0].markdown);
    return outcome.exitCode;
  }

  for (const item of outcome.items) {
    console.log(
      `✓ ${item.slug}: exported ${String(item.milestones)} milestones, ${String(item.specs)} specs, ${String(item.specChecks)} checks -> ${item.path ?? "stdout"} (${String(item.bytes)} bytes)`,
    );
  }
  for (const failure of outcome.errors) {
    console.error(`! ${failure.slug}: ${failure.error}`);
  }
  return outcome.exitCode;
}

export const v2Command: Command = {
  name: "v2",
  help: USAGE,
  flags: ["all-projects", "as", "url", "dry-run", "workspace", "all-workspaces", "out"],
  summary: "push local v1 tracker trees to a v2 Control Plane or export markdown snapshots from v2",
  usage: "v2 <push-tracker | export-markdown> [options]",
  async run(args): Promise<number> {
    const sub = args.positional[0];
    if (sub === "push-tracker") return await runPushTracker(args);
    if (sub === "export-markdown") return await runExportMarkdown(args);
    throw new UsageError(USAGE);
  },
};
