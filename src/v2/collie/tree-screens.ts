/**
 * Spec 06 Hub Tree API Screens (`jobs`, `tracker`, `spend`) for Collie Wire v2.
 *
 * Generates clean, read-only Tree API screen documents published to Collie over
 * `tree.publish`, giving operators phone and desktop visibility into scheduled
 * jobs, milestone/check progress, and daily/monthly/bucket spend without running
 * a separate Darius web app.
 */

import type { CollieTrickTreeNode, CollieWireV2Client } from "./schema-client.ts";
import {
  computeWorkspaceSpendMonth,
  resolveWorkspaceMonthlyBudgetUsd,
} from "../control-plane/djinn-harness.ts";
import { computeWorkspaceSpendToday } from "../control-plane/djinn-runner.ts";
import type { ControlPlaneStore } from "../control-plane/store.ts";

export interface TreeScreenNode {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly meta: string;
  readonly children?: readonly TreeScreenNode[];
}

export interface HubTreeScreenDocument {
  readonly screen: "jobs" | "tracker" | "spend";
  readonly ref: "tree/jobs" | "tree/tracker" | "tree/spend";
  readonly generatedAt: string;
  readonly title: string;
  readonly summary: string;
  readonly nodes: readonly TreeScreenNode[];
}

export interface HubTreeScreenBundle {
  readonly jobs: HubTreeScreenDocument;
  readonly tracker: HubTreeScreenDocument;
  readonly spend: HubTreeScreenDocument;
}

const ONE_HOUR_MS = 60 * 60 * 1_000;
const MAX_TRACKER_MILESTONES_PER_WORKSPACE = 15;
const MAX_TRICK_TREE_BYTES = 192 * 1024;
const DANGEROUS_INVISIBLE_RE = /[\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

function sanitizeTreeText(raw: string): string {
  const withoutInvisible = raw.replaceAll(DANGEROUS_INVISIBLE_RE, "");
  let out = "";
  for (const ch of withoutInvisible) {
    const cp = ch.codePointAt(0) ?? 0;
    const isForbiddenControl =
      (cp >= 0x00 && cp <= 0x1f && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || cp === 0x7f;
    out += isForbiddenControl ? " " : ch;
  }
  return out;
}

/** Build the `jobs`, `tracker`, and `spend` Collie Tree API screen documents from ControlPlaneStore. */
export function buildHubTreeScreens(
  store: ControlPlaneStore,
  opts?: { readonly workspaceId?: string; readonly nowIso?: string },
): HubTreeScreenBundle {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const workspaces =
    opts?.workspaceId !== undefined
      ? [store.getWorkspace(opts.workspaceId)].filter((w) => w !== null)
      : store.listWorkspaces().toSorted((a, b) => a.slug.localeCompare(b.slug));

  // 1. Jobs screen
  const jobNodes: TreeScreenNode[] = [];
  let totalJobs = 0;
  let blockedJobs = 0;
  for (const ws of workspaces) {
    const wsJobs = store.listJobs(ws.id).toSorted((a, b) => a.slug.localeCompare(b.slug));
    const wsOrders = store.listOrders(ws.id);
    totalJobs += wsJobs.length;
    const children: TreeScreenNode[] = wsJobs.map((job) => {
      if (job.blockedReason !== null) blockedJobs += 1;
      let latestOrder: (typeof wsOrders)[number] | null = null;
      for (let i = wsOrders.length - 1; i >= 0; i -= 1) {
        const candidate = wsOrders[i];
        if (candidate !== undefined && candidate.jobId === job.id) {
          latestOrder = candidate;
          break;
        }
      }
      const status = job.paused
        ? "paused"
        : job.blockedReason !== null
          ? "blocked"
          : latestOrder?.status === "human_held"
            ? "human_held"
            : "active";
      const exec = job.executor ?? "worker";
      const onOff = job.onOffline ?? "skip";
      const meta = `executor=${exec} on_offline=${onOff} runner=${job.runnerId ?? "auto"} missed=${String(job.missedPeriods ?? 0)} fails=${String(job.consecutiveEqualFailures ?? job.consecutiveSameFailures)}`;
      return {
        id: `job:${job.id}`,
        label: `${job.slug} (${job.title})`,
        status,
        meta,
      };
    });
    jobNodes.push({
      id: `ws:${ws.id}`,
      label: `${ws.displayName} (${ws.slug})`,
      status: wsJobs.some((j) => j.blockedReason !== null) ? "attention" : "ok",
      meta: `${String(wsJobs.length)} job(s)`,
      children,
    });
  }

  // 2. Tracker screen
  const trackerNodes: TreeScreenNode[] = [];
  let totalMilestones = 0;
  let totalVerifiedChecks = 0;
  let totalChecks = 0;
  for (const ws of workspaces) {
    const milestones = store.listMilestones(ws.id).toSorted((a, b) => a.number - b.number);
    const litCandles = store.listCandles(ws.id).filter((c) => c.state === "lit");
    totalMilestones += milestones.length;

    let activeCount = 0;
    let completeCount = 0;
    let archivedCount = 0;
    const activeEntries: { readonly statusRank: number; readonly number: number; readonly node: TreeScreenNode }[] = [];

    for (const ms of milestones) {
      const specs = store.listSpecs(ms.id);
      let msVerified = 0;
      let msTotal = 0;
      for (const sp of specs) {
        const checks = store.listSpecChecks(sp.id);
        msTotal += checks.length;
        msVerified += checks.filter((c) => c.status === "verified").length;
      }
      totalVerifiedChecks += msVerified;
      totalChecks += msTotal;

      if (ms.status === "archived") {
        archivedCount += 1;
        continue;
      }
      if (ms.status === "complete") {
        completeCount += 1;
        continue;
      }
      activeCount += 1;
      activeEntries.push({
        statusRank: ms.status === "in_progress" ? 0 : 1,
        number: ms.number,
        node: {
          id: `ms:${ms.id}`,
          label: `M${String(ms.number)} ${ms.title}`,
          status: ms.status,
          meta: `${String(specs.length)} specs, ${String(msVerified)}/${String(msTotal)} checks verified`,
        },
      });
    }

    activeEntries.sort((a, b) => a.statusRank - b.statusRank || b.number - a.number);
    const shown = activeEntries.slice(0, MAX_TRACKER_MILESTONES_PER_WORKSPACE).map((e) => e.node);
    const omittedActive = Math.max(0, activeEntries.length - shown.length);
    if (omittedActive > 0) {
      shown.push({
        id: `more:${ws.id}`,
        label: `+${String(omittedActive)} more active milestone(s)`,
        status: "summary",
        meta: `${String(completeCount)} complete, ${String(archivedCount)} archived`,
      });
    }

    trackerNodes.push({
      id: `ws:${ws.id}`,
      label: `${ws.displayName} (${ws.slug})`,
      status: litCandles.length > 0 ? "attention" : "ok",
      meta: `${String(milestones.length)} milestones (${String(activeCount)} active, ${String(completeCount)} complete, ${String(archivedCount)} archived), ${String(litCandles.length)} lit candles`,
      children: shown,
    });
  }

  // 3. Spend screen
  const spendNodes: TreeScreenNode[] = [];
  let fleetTodayUsd = 0;
  let fleetMonthUsd = 0;
  for (const ws of workspaces) {
    const todayUsd = computeWorkspaceSpendToday(store, ws.id, nowIso);
    const monthUsd = computeWorkspaceSpendMonth(store, ws.id, nowIso);
    const monthlyCap = resolveWorkspaceMonthlyBudgetUsd(store, ws.id);
    fleetTodayUsd += todayUsd;
    fleetMonthUsd += monthUsd;
    const capHit =
      (ws.dailySpendCap !== null && todayUsd >= ws.dailySpendCap) ||
      (monthlyCap !== null && monthUsd >= monthlyCap);
    spendNodes.push({
      id: `spend:${ws.id}`,
      label: `${ws.displayName} (${ws.slug})`,
      status: capHit ? "cap_reached" : "ok",
      meta: `today=$${todayUsd.toFixed(4)}/${ws.dailySpendCap === null ? "unset" : `$${ws.dailySpendCap.toFixed(2)}`} month=$${monthUsd.toFixed(4)}/${monthlyCap === null ? "unset" : `$${monthlyCap.toFixed(2)}`}`,
    });
  }

  // Append fleet-wide runner bucket usage over the trailing hour.
  const sinceIso = new Date(nowMs - ONE_HOUR_MS).toISOString();
  const buckets = [...new Set(store.listBucketUsage().map((b) => b.bucket))].toSorted();
  for (const bucket of buckets) {
    const count = store.countBucketUsageSince(bucket, sinceIso);
    spendNodes.push({
      id: `bucket:${bucket}`,
      label: `Fleet bucket: ${bucket}`,
      status: "ok",
      meta: `${String(count)} run(s) in trailing 1h`,
    });
  }

  return {
    jobs: {
      screen: "jobs",
      ref: "tree/jobs",
      generatedAt: nowIso,
      title: "Scheduled Jobs",
      summary: `${String(totalJobs)} jobs (${String(blockedJobs)} blocked)`,
      nodes: jobNodes,
    },
    tracker: {
      screen: "tracker",
      ref: "tree/tracker",
      generatedAt: nowIso,
      title: "Tracker Progress",
      summary: `${String(totalMilestones)} milestones, ${String(totalVerifiedChecks)}/${String(totalChecks)} checks verified`,
      nodes: trackerNodes,
    },
    spend: {
      screen: "spend",
      ref: "tree/spend",
      generatedAt: nowIso,
      title: "Fleet Spend & Budgets",
      summary: `today=$${fleetTodayUsd.toFixed(4)}, month=$${fleetMonthUsd.toFixed(4)}`,
      nodes: spendNodes,
    },
  };
}

function safeTreeId(prefix: string, raw: string, index: number): string {
  const safePrefix = prefix.toLowerCase().replaceAll(/[^a-z0-9_]/gu, "_");
  const suffix = `_${String(index)}`;
  const maxBody = Math.max(1, 64 - safePrefix.length - 1 - suffix.length);
  const cleaned = raw.toLowerCase().replaceAll(/[^a-z0-9_]/gu, "_").slice(0, maxBody);
  return `${safePrefix}_${cleaned}${suffix}`;
}

/** Convert a `HubTreeScreenDocument` into a Trick-safe Collie `TreeNode` (`card` + `para` kids). */
export function toCollieTrickTree(screen: HubTreeScreenDocument): CollieTrickTreeNode {
  const kids: CollieTrickTreeNode[] = [
    {
      kind: "para",
      id: safeTreeId("par_sum", screen.screen, 0),
      text: sanitizeTreeText(`${screen.title}: ${screen.summary}`),
    },
  ];
  let approxBytes = 256;
  let truncated = false;
  let idx = 1;
  const pushPara = (prefix: string, rawId: string, text: string): boolean => {
    const cleanText = sanitizeTreeText(text);
    const id = safeTreeId(prefix, rawId, idx);
    const entryBytes = Buffer.byteLength(cleanText, "utf8") + id.length + 48;
    if (approxBytes + entryBytes > MAX_TRICK_TREE_BYTES) {
      truncated = true;
      return false;
    }
    approxBytes += entryBytes;
    kids.push({ kind: "para", id, text: cleanText });
    idx += 1;
    return true;
  };

  for (const node of screen.nodes) {
    if (!pushPara("par_row", node.id, `[${node.status}] ${node.label} (${node.meta})`)) break;
    for (const child of node.children ?? []) {
      if (!pushPara("par_sub", child.id, `  - [${child.status}] ${child.label} (${child.meta})`)) break;
    }
    if (truncated) break;
  }
  if (truncated) {
    kids.push({
      kind: "para",
      id: safeTreeId("par_trunc", screen.screen, idx),
      text: "(truncated to stay within Collie Tree size budget)",
    });
  }
  return {
    kind: "card",
    id: safeTreeId("crd_hub", screen.screen, 0),
    kids,
  };
}

/** Publish all 3 Hub Tree API screens (`jobs`, `tracker`, `spend`) to Collie via `tree.publish`. */
export async function publishHubTreeScreens(
  store: ControlPlaneStore,
  collieClient: CollieWireV2Client,
  opts: { readonly projectId: string; readonly workspaceId?: string; readonly nowIso?: string },
): Promise<{ readonly publishedRefs: readonly string[]; readonly bundle: HubTreeScreenBundle }> {
  const bundle = buildHubTreeScreens(store, {
    workspaceId: opts.workspaceId,
    nowIso: opts.nowIso,
  });
  const publishedRefs: string[] = [];
  for (const screen of [bundle.jobs, bundle.tracker, bundle.spend]) {
    const res = await collieClient.treePublish({
      screenId: screen.ref,
      title: screen.title,
      projectId: opts.projectId,
      tree: toCollieTrickTree(screen),
    });
    publishedRefs.push(res.publishedRef);
  }
  return { publishedRefs, bundle };
}
