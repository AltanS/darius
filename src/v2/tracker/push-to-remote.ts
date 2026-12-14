/**
 * Push a local markdown tracker tree losslessly to a remote darius v2 Control Plane
 * over HTTP (`POST /v2/workspaces` + `POST /v2/workspaces/:ws/tracker/import`)
 * and verify milestone count parity against the remote store.
 */

import { isFiniteNumber, isJsonRecord, isString, parseJsonRecord } from "../contracts/json.ts";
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
  readonly parityOk: boolean;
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

/** Push one local markdown tracker tree to a live darius v2 Control Plane and confirm parity. */
export async function pushTrackerTreeToControlPlane(
  opts: PushTrackerTreeOptions,
): Promise<PushTrackerTreeResult> {
  const baseUrl = opts.controlPlaneUrl.replace(/\/+$/u, "");
  const doFetch = opts.fetchFn ?? fetch;
  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (opts.bearerToken !== undefined && opts.bearerToken !== null && opts.bearerToken.length > 0) {
    headers.set("authorization", `Bearer ${opts.bearerToken}`);
  }

  // 1. Ensure workspace exists and resolve its canonical workspaceId.
  const wsRes = await doFetch(`${baseUrl}/v2/workspaces`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      slug: opts.slug,
      displayName: opts.displayName,
      iconKind: opts.iconKind ?? null,
      iconValue: opts.iconValue ?? null,
    }),
  });
  const wsText = await wsRes.text();
  if (!wsRes.ok) {
    throw new Error(`POST /v2/workspaces failed (${String(wsRes.status)}): ${wsText}`);
  }
  const wsParsed = parseJsonRecord(wsText);
  if (!wsParsed.ok || !isJsonRecord(wsParsed.value.workspace) || !isString(wsParsed.value.workspace.id)) {
    throw new Error(`unexpected workspace response: ${wsText}`);
  }
  const workspaceId = wsParsed.value.workspace.id;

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

  // 4. Verify remote milestone count matches local count.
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

  return {
    workspaceId,
    slug: opts.slug,
    imported: collected.counts,
    remoteMilestoneTotal: remoteTotal,
    parityOk: remoteTotal === collected.counts.milestones,
  };
}
