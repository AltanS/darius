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
    const children: TreeScreenNode[] = milestones.map((ms) => {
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
      return {
        id: `ms:${ms.id}`,
        label: `M${String(ms.number)} ${ms.title}`,
        status: ms.status,
        meta: `${String(specs.length)} specs, ${String(msVerified)}/${String(msTotal)} checks verified`,
      };
    });
    trackerNodes.push({
      id: `ws:${ws.id}`,
      label: `${ws.displayName} (${ws.slug})`,
      status: litCandles.length > 0 ? "attention" : "ok",
      meta: `${String(milestones.length)} milestones, ${String(litCandles.length)} lit candles`,
      children,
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
  const cleaned = raw.replaceAll(/[^A-Za-z0-9_]/gu, "_").slice(0, 40);
  return `${prefix}_${cleaned}_${String(index)}`;
}

/** Convert a `HubTreeScreenDocument` into a Trick-safe Collie `TreeNode` (`card` + `para` kids). */
export function toCollieTrickTree(screen: HubTreeScreenDocument): CollieTrickTreeNode {
  const kids: CollieTrickTreeNode[] = [
    {
      kind: "para",
      id: safeTreeId("par_sum", screen.screen, 0),
      text: `${screen.title}: ${screen.summary}`,
    },
  ];
  let idx = 1;
  for (const node of screen.nodes) {
    kids.push({
      kind: "para",
      id: safeTreeId("par_row", node.id, idx),
      text: `[${node.status}] ${node.label} (${node.meta})`,
    });
    idx += 1;
    for (const child of node.children ?? []) {
      kids.push({
        kind: "para",
        id: safeTreeId("par_sub", child.id, idx),
        text: `  - [${child.status}] ${child.label} (${child.meta})`,
      });
      idx += 1;
    }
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
