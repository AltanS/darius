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

import { existsSync } from "node:fs";
import { basename } from "node:path";

import { readLinks } from "../core/links.ts";
import { readMarker } from "../core/marker.ts";
import { isInsideMask } from "../core/sandbox.ts";
import { listProjects } from "../core/store.ts";
import { noTreeReason, resolveTrackerRoot, storeTreeOf } from "../core/tracker-root.ts";
import { errorMessage } from "../runtime.ts";
import { loadConsoleConfig, readConsoleSecret } from "../v2/console/config-store.ts";
import { workspaceSlugProblem } from "../v2/contracts/api.ts";
import type { TrackerBatchResult } from "../v2/control-plane/store.ts";
import {
  collectTrackerTreePayload,
  PasskeyRequiredError,
  pushTrackerTreeToControlPlane,
  type PasskeyRequiredDetails,
} from "../v2/tracker/push-to-remote.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE =
  "usage: darius v2 push-tracker [--project <name> | --all-projects] [--as <slug>] [--url <url>] [--dry-run] [--json]";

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

interface PushItemResult {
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

interface PushItemError {
  readonly slug: string;
  readonly code?: "passkey_required" | "network_unreachable";
  readonly error: string;
  readonly adoptUrl?: string;
  readonly passkeysUrl?: string;
  readonly credentialsCount?: number;
  readonly canStepUp?: boolean;
  readonly bootstrapConfigured?: boolean;
}

interface PushTrackerJsonOutput {
  ok: boolean;
  code?: "passkey_required";
  adoptUrl?: string;
  passkeysUrl?: string;
  dryRun: boolean;
  controlPlaneUrl: string | null;
  results: readonly PushItemResult[];
  errors: readonly PushItemError[];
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

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

/** Validate Control Plane URL, block credentials and non-loopback HTTP, and normalize to origin only. */
function normalizeControlPlaneOrigin(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new UsageError(`invalid Control Plane URL: ${raw}`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new UsageError("Control Plane URL must not include embedded credentials");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new UsageError("Control Plane URL must use https:// (http:// is allowed only for localhost / 127.0.0.1)");
  }
  return parsed.origin;
}

function tryNormalizeOrigin(raw: string | null): string | null {
  if (raw === null || raw.trim().length === 0) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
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

async function runPushTracker(args: ParsedArgs): Promise<number> {
  if (args.positional.length > 1) throw new UsageError(USAGE);
  if (envText("DARIUS_RUN") !== undefined || isInsideMask()) {
    throw new Error("v2 push-tracker cannot run inside an unattended ritual or sandboxed run");
  }

  const project = stringFlag(args, "project");
  const asSlug = stringFlag(args, "as");
  const allProjects = args.flags["all-projects"] === true;
  if (allProjects && project !== undefined) {
    throw new UsageError("use --project or --all-projects, not both");
  }
  if (allProjects && asSlug !== undefined) {
    throw new UsageError("use --as with a single project, not --all-projects");
  }
  if (asSlug !== undefined) {
    assertValidTargetSlug(asSlug, false);
  }
  const dryRun = args.flags["dry-run"] === true;
  const urlFlag = stringFlag(args, "url");

  const consoleCfg = loadConsoleConfig();
  const consoleRemoteUrl = consoleCfg.mode === "remote" ? consoleCfg.db.remoteUrl : null;
  const rawUrl = urlFlag?.trim() || envText("DARIUS_V2_URL") || consoleRemoteUrl;
  if (!dryRun && rawUrl === null) {
    throw new Error(
      'no v2 Control Plane URL configured: pass --url <https://...>, set DARIUS_V2_URL, or run \'darius console --exec "/db remote <url>"\'',
    );
  }
  const controlPlaneUrl = rawUrl === null ? null : normalizeControlPlaneOrigin(rawUrl);

  // Never send the stored console token to an unrelated origin from --url or DARIUS_V2_URL.
  const consoleOrigin = tryNormalizeOrigin(consoleRemoteUrl);
  const envToken = envText("DARIUS_V2_TOKEN");
  const storedToken =
    consoleCfg.auth.mode === "token" && controlPlaneUrl !== null && consoleOrigin === controlPlaneUrl
      ? readConsoleSecret("control_plane_token")
      : null;
  const bearerToken = envToken ?? storedToken;

  const targets = resolvePushTargets(process.cwd(), { project, allProjects, asSlug });
  const results: PushItemResult[] = [];
  const errors: PushItemError[] = [];
  const passkeyNotes: PasskeyRequiredDetails[] = [];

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
    !allParityOk || errors.some((e) => e.code !== "passkey_required" && e.code !== "network_unreachable");
  const code = ok ? EXIT_OK : hasHardError ? EXIT_FAILED : EXIT_INCONCLUSIVE;

  if (args.json) {
    const firstPasskey = errors.find((e) => e.code === "passkey_required");
    const payload: PushTrackerJsonOutput = { ok, dryRun, controlPlaneUrl, results, errors };
    if (firstPasskey !== undefined) {
      payload.code = "passkey_required";
      payload.adoptUrl = firstPasskey.adoptUrl;
      payload.passkeysUrl = firstPasskey.passkeysUrl;
    }
    console.log(JSON.stringify(payload));
    return code;
  }

  if (results.length === 0 && errors.length === 0) {
    console.log("· no local tracker trees found");
    return EXIT_OK;
  }
  for (const item of results) {
    console.log(formatResultLine(item));
  }
  for (const details of passkeyNotes) {
    for (const line of formatPasskeyGuidance(details)) {
      console.error(line);
    }
  }
  for (const failure of errors) {
    if (failure.code === "passkey_required") continue;
    console.error(`! ${failure.slug}: ${failure.error}`);
  }
  return code;
}

export const v2Command: Command = {
  name: "v2",
  help: USAGE,
  flags: ["all-projects", "as", "url", "dry-run"],
  summary: "push local v1 tracker trees (store or git .tracker/) to a v2 Control Plane",
  usage: "v2 push-tracker [--project <name> | --all-projects] [--as <slug>] [--url <url>] [--dry-run] [--json]",
  async run(args): Promise<number> {
    const sub = args.positional[0];
    if (sub === "push-tracker") return await runPushTracker(args);
    throw new UsageError(USAGE);
  },
};
