/**
 * Push a local markdown tracker tree losslessly to a remote darius v2 Control Plane
 * over HTTP (`GET /v2/workspaces/:ws`, optional `POST /v2/workspaces`,
 * `POST /v2/workspaces/:ws/tracker/import`) and verify slug-set milestone parity
 * against the remote store.
 */

import { isBoolean, isFiniteNumber, isJsonRecord, isString, parseJsonRecord } from "../contracts/json.ts";
import {
  MemoryControlPlaneStore,
  type TrackerBatchInput,
  type TrackerBatchResult,
} from "../control-plane/store.ts";
import { importTrackerTree, verifyTrackerMigrationParity } from "./migrate-from-tree.ts";

export interface CollectedTrackerTree {
  readonly workspaceId: string;
  readonly payload: TrackerBatchInput;
  readonly counts: TrackerBatchResult;
}

export interface PushTrackerTreeOptions {
  readonly controlPlaneUrl: string;
  readonly slug: string;
  readonly displayName: string;
  readonly treeDir: string;
  readonly iconKind?: "emoji" | "icon" | "image" | null;
  readonly iconValue?: string | null;
  readonly bearerToken?: string | null;
  readonly fetchFn?: typeof fetch;
}

export interface PushTrackerTreeResult {
  readonly workspaceId: string;
  readonly slug: string;
  readonly imported: TrackerBatchResult;
  readonly remoteMilestoneTotal: number;
  readonly missingRemoteSlugs: readonly string[];
  readonly extraRemoteSlugs: readonly string[];
  readonly parityOk: boolean;
}

export interface PasskeyRequiredDetails {
  readonly slug: string;
  readonly adoptUrl: string;
  readonly passkeysUrl: string;
  readonly credentialsCount: number;
  readonly canStepUp: boolean;
  readonly bootstrapConfigured: boolean;
}

/**
 * Thrown when pushing a brand-new workspace to a Control Plane with
 * `REQUIRE_PASSKEY_APPROVE=1`: creating the workspace requires a human passkey
 * step-up in `/v2/ui` before importing milestones.
 */
export class PasskeyRequiredError extends Error {
  readonly details: PasskeyRequiredDetails;

  constructor(details: PasskeyRequiredDetails) {
    const enrollNote =
      details.credentialsCount === 0
        ? ` (enroll your first passkey at ${details.passkeysUrl} first)`
        : "";
    super(
      `workspace '${details.slug}' does not exist on the Control Plane yet and requires passkey step-up: open ${details.adoptUrl}${enrollNote}`,
    );
    this.name = "PasskeyRequiredError";
    this.details = details;
  }
}

export interface ApproverDeviceRequiredDetails {
  readonly slug: string;
  readonly adoptUrl: string;
  readonly isApproverDevice: boolean;
}

/**
 * Thrown when pushing a brand-new workspace from a non-approver device on a
 * Control Plane that restricts approvals to `APPROVER_DEVICES` without passkeys.
 */
export class ApproverDeviceRequiredError extends Error {
  readonly details: ApproverDeviceRequiredDetails;

  constructor(details: ApproverDeviceRequiredDetails) {
    super(
      `workspace '${details.slug}' does not exist on the Control Plane yet and requires adoption from an approver device: open ${details.adoptUrl}`,
    );
    this.name = "ApproverDeviceRequiredError";
    this.details = details;
  }
}

interface PasskeyPreflightInfo {
  readonly requirePasskeyForApprove: boolean;
  readonly approverRestricted: boolean;
  readonly rpId: string | null;
  readonly credentialsCount: number;
  readonly canStepUp: boolean;
  readonly bootstrapConfigured: boolean;
}

/** Import a local markdown tracker tree into an in-memory store, verify 100% parity, and return the batch payload. */
export function collectTrackerTreePayload(treeDir: string, workspaceId: string): CollectedTrackerTree {
  const local = new MemoryControlPlaneStore();
  importTrackerTree(local, { treeDir, workspaceId });
  const parity = verifyTrackerMigrationParity(treeDir, local, workspaceId);
  if (!parity.ok) {
    throw new Error(`local tracker parity failed for ${workspaceId}: ${parity.mismatches.join("; ")}`);
  }

  const milestones = local.listMilestones(workspaceId);
  const specs = milestones.flatMap((m) => local.listSpecs(m.id));
  const specChecks = specs.flatMap((s) => local.listSpecChecks(s.id));
  const worklogThreads = local.listWorklogThreads(workspaceId);
  const worklogEntries = worklogThreads.flatMap((t) => local.listWorklogEntries(t.id));

  return {
    workspaceId,
    payload: { milestones, specs, specChecks, worklogThreads, worklogEntries },
    counts: {
      milestones: milestones.length,
      specs: specs.length,
      specChecks: specChecks.length,
      worklogThreads: worklogThreads.length,
      worklogEntries: worklogEntries.length,
    },
  };
}

function uiOriginFromPasskeyInfo(baseUrl: string, rpId: string | null): string {
  if (
    rpId !== null &&
    rpId.length > 0 &&
    rpId !== "localhost" &&
    rpId !== "127.0.0.1" &&
    rpId !== "::1"
  ) {
    return `https://${rpId}`;
  }
  return baseUrl;
}

async function fetchPasskeyPreflight(
  baseUrl: string,
  doFetch: typeof fetch,
  getHeaders: Headers,
): Promise<PasskeyPreflightInfo | null> {
  const res = await doFetch(`${baseUrl}/v2/auth/passkeys`, { method: "GET", headers: getHeaders });
  if (!res.ok) return null;
  const parsed = parseJsonRecord(await res.text());
  if (!parsed.ok) return null;
  const rec = parsed.value;
  return {
    requirePasskeyForApprove: rec.requirePasskeyForApprove === true,
    approverRestricted: rec.approverRestricted === true,
    rpId: isString(rec.rpId) && rec.rpId.trim().length > 0 ? rec.rpId.trim() : null,
    credentialsCount: Array.isArray(rec.credentials) ? rec.credentials.length : 0,
    canStepUp: isBoolean(rec.canStepUp) ? rec.canStepUp : true,
    bootstrapConfigured: rec.bootstrapConfigured === true,
  };
}

async function resolveOrCreateWorkspaceId(
  baseUrl: string,
  opts: PushTrackerTreeOptions,
  doFetch: typeof fetch,
  postHeaders: Headers,
): Promise<string> {
  const getHeaders = new Headers();
  const auth = postHeaders.get("authorization");
  if (auth !== null) getHeaders.set("authorization", auth);

  // 1a. Workspace-scoped lookup works for fleet tokens, workspace-scoped tokens,
  // and tailnet devices. Non-404 errors fail immediately (never fall through to POST).
  const lookupRes = await doFetch(`${baseUrl}/v2/workspaces/${encodeURIComponent(opts.slug)}`, {
    method: "GET",
    headers: getHeaders,
  });
  const lookupText = await lookupRes.text();
  if (lookupRes.ok) {
    const parsed = parseJsonRecord(lookupText);
    if (parsed.ok && isJsonRecord(parsed.value.workspace) && isString(parsed.value.workspace.id)) {
      return parsed.value.workspace.id;
    }
    throw new Error(`unexpected workspace lookup response: ${lookupText}`);
  }
  if (lookupRes.status !== 404) {
    throw new Error(`GET /v2/workspaces/${opts.slug} failed (${String(lookupRes.status)}): ${lookupText}`);
  }

  // 1b. Workspace does not exist yet: preflight passkey and approver-device policy before attempting creation.
  const preflight = await fetchPasskeyPreflight(baseUrl, doFetch, getHeaders);
  if (preflight !== null && preflight.requirePasskeyForApprove) {
    const uiOrigin = uiOriginFromPasskeyInfo(baseUrl, preflight.rpId);
    throw new PasskeyRequiredError({
      slug: opts.slug,
      adoptUrl: `${uiOrigin}/v2/ui?adopt=${encodeURIComponent(opts.slug)}`,
      passkeysUrl: `${uiOrigin}/v2/ui/settings/models#passkeys`,
      credentialsCount: preflight.credentialsCount,
      canStepUp: preflight.canStepUp,
      bootstrapConfigured: preflight.bootstrapConfigured,
    });
  }
  if (preflight !== null && !preflight.requirePasskeyForApprove && !preflight.canStepUp) {
    const uiOrigin = uiOriginFromPasskeyInfo(baseUrl, preflight.rpId);
    throw new ApproverDeviceRequiredError({
      slug: opts.slug,
      adoptUrl: `${uiOrigin}/v2/ui?adopt=${encodeURIComponent(opts.slug)}`,
      isApproverDevice: false,
    });
  }

  // 1c. Create the missing workspace (create-only; explicit nulls keep WebAuthn/schema fields canonical).
  const wsRes = await doFetch(`${baseUrl}/v2/workspaces`, {
    method: "POST",
    headers: postHeaders,
    body: JSON.stringify({
      slug: opts.slug,
      displayName: opts.displayName,
      defaultIsolation: "container",
      iconKind: opts.iconKind ?? null,
      iconValue: opts.iconValue ?? null,
      dailySpendCap: null,
    }),
  });
  const wsText = await wsRes.text();
  if (!wsRes.ok) {
    const errParsed = parseJsonRecord(wsText);
    if (wsRes.status === 403 && errParsed.ok && errParsed.value.code === "approver_device_required") {
      const uiOrigin = uiOriginFromPasskeyInfo(baseUrl, preflight?.rpId ?? null);
      throw new ApproverDeviceRequiredError({
        slug: opts.slug,
        adoptUrl: `${uiOrigin}/v2/ui?adopt=${encodeURIComponent(opts.slug)}`,
        isApproverDevice: false,
      });
    }
    throw new Error(`POST /v2/workspaces failed (${String(wsRes.status)}): ${wsText}`);
  }
  const wsParsed = parseJsonRecord(wsText);
  if (!wsParsed.ok || !isJsonRecord(wsParsed.value.workspace) || !isString(wsParsed.value.workspace.id)) {
    throw new Error(`unexpected workspace response: ${wsText}`);
  }
  return wsParsed.value.workspace.id;
}

/** Push one local markdown tracker tree to a live darius v2 Control Plane and confirm parity. */
export async function pushTrackerTreeToControlPlane(
  opts: PushTrackerTreeOptions,
): Promise<PushTrackerTreeResult> {
  const baseUrl = opts.controlPlaneUrl.replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;

  // 0. Validate the local tracker tree completely BEFORE touching the network or creating any workspace.
  collectTrackerTreePayload(opts.treeDir, `ws_${opts.slug}`);

  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (opts.bearerToken !== undefined && opts.bearerToken !== null && opts.bearerToken.length > 0) {
    headers.set("authorization", `Bearer ${opts.bearerToken}`);
  }

  // 1. Resolve an existing workspace or create it when missing.
  const workspaceId = await resolveOrCreateWorkspaceId(baseUrl, opts, doFetch, headers);

  // 2. Collect verified local tracker payload using canonical workspaceId.
  const collected = collectTrackerTreePayload(opts.treeDir, workspaceId);

  // 3. Push atomically to Control Plane Postgres store.
  const impRes = await doFetch(`${baseUrl}/v2/workspaces/${encodeURIComponent(opts.slug)}/tracker/import`, {
    method: "POST",
    headers,
    body: JSON.stringify(collected.payload),
  });
  const impText = await impRes.text();
  if (!impRes.ok) {
    throw new Error(`POST /tracker/import failed (${String(impRes.status)}): ${impText}`);
  }

  // 4. Verify remote milestone slug set and total against the pushed local tree.
  const checkHeaders = new Headers();
  if (opts.bearerToken !== undefined && opts.bearerToken !== null && opts.bearerToken.length > 0) {
    checkHeaders.set("authorization", `Bearer ${opts.bearerToken}`);
  }
  const listRes = await doFetch(`${baseUrl}/v2/workspaces/${encodeURIComponent(opts.slug)}/milestones`, {
    method: "GET",
    headers: checkHeaders,
  });
  const listText = await listRes.text();
  if (!listRes.ok) {
    throw new Error(`GET /milestones verification failed (${String(listRes.status)}): ${listText}`);
  }
  const listParsed = parseJsonRecord(listText);
  const remoteTotal =
    listParsed.ok && isFiniteNumber(listParsed.value.total) ? listParsed.value.total : -1;

  const localSlugs = new Set(collected.payload.milestones.map((m) => m.slug));
  const remoteSlugs = new Set<string>();
  if (listParsed.ok && Array.isArray(listParsed.value.matches)) {
    for (const entry of listParsed.value.matches) {
      if (isJsonRecord(entry) && isString(entry.slug)) {
        remoteSlugs.add(entry.slug);
      }
    }
  }
  const missingRemoteSlugs = [...localSlugs].filter((slug) => !remoteSlugs.has(slug)).toSorted();
  const extraRemoteSlugs = [...remoteSlugs].filter((slug) => !localSlugs.has(slug)).toSorted();
  const parityOk =
    remoteTotal === collected.counts.milestones &&
    missingRemoteSlugs.length === 0 &&
    extraRemoteSlugs.length === 0;

  return {
    workspaceId,
    slug: opts.slug,
    imported: collected.counts,
    remoteMilestoneTotal: remoteTotal,
    missingRemoteSlugs,
    extraRemoteSlugs,
    parityOk,
  };
}
