/**
 * Demo data for `bun run web:dev --demo`: one host whose project shows every
 * state the pages draw (running, held, asks you, failed, flagged vigil,
 * overdue, dormant, no schedule, dated and event-waiting vigils), so a design change can be judged without waiting for
 * the real store to be in that state. A second, quieter project (atlas-docs)
 * gives the home page a cross-project view, and a third (field-notes) is all
 * clear. The first two have an emoji icon and the third none, so the
 * workspace rows show both forms. Times are relative to the
 * request, so "3 min ago" stays true. Run and ritual detail pages are not
 * part of it; the milestone detail page is, for M12 of demo-shop.
 */

import type { JsonValue } from "../../src/core/model.ts";
import { inboxOfStatus } from "./status-inbox.ts";
import type { BackupRow, BackupsStatus, KeyNeed, KeyRow, KeysStatus, LoginStatus, FindingCounts, FindingRow, CandleCounts, CandleDelivery, CandleDetail, CandleRow, CandleStep, FleetHost, FleetLast, FleetView, FleetWorkspaces, HostBackup, HostLive, HostStatus, PeerHost, MilestoneDetail, MilestoneFile, MilestoneRow, PendingKind, PendingPollEntry, PendingStart, ProjectStatus, RitualDetail, RitualRow, RunDetail, RunRow, SpecRow, SystemStatus, VigilRow, WebContext } from "../../src/web/api.ts";
import { BUDGET_WARN_SHARE } from "../../src/core/keys.ts";
import { pendingMessage } from "../../src/web/action-api.ts";
import { parseMarkdown } from "../../src/web/markdown.ts";
import { milestoneSummary } from "../../src/web/milestone-summary.ts";
import { buildWorkspaces, type RitualRuns, type WorkspaceLedgerFacts } from "../../src/web/workspaces.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function ago(now: number, ms: number): string {
  return new Date(now - ms).toISOString();
}

/**
 * A calendar day as the server's own clock counts it (`YYYY-MM-DD`), the way `localToday` does for a real
 * status (src/core/sweep.ts). The demo's due days and its `today` must use the one clock: with the UTC date
 * for one and the local date for the other, a ritual due "tomorrow" read as late or due today in the hours
 * when the two dates differ.
 */
function localDay(at: Date): string {
  return [at.getFullYear(), String(at.getMonth() + 1).padStart(2, "0"), String(at.getDate()).padStart(2, "0")].join("-");
}

function day(now: number, offset: number, shift: number): string {
  const at = new Date(now + offset * MINUTE);
  at.setDate(at.getDate() + shift);
  return localDay(at);
}

/** The fingerprint of the demo key: 12 made-up hex characters. */
const DEMO_KEY = "a1b2c3d4e5f6";

const NO_COUNTS = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };

let serial = 0;

function run(now: number, slug: string, phase: RunRow["phase"], outcome: string | null, startedAgo: number, extra: Partial<RunRow> = {}): RunRow {
  serial += 1;
  return {
    run: `01DEMO${String(serial).padStart(20, "0")}`,
    item: `ritual/${slug}`,
    phase,
    outcome,
    startedAt: ago(now, startedAgo),
    endedAt: phase === "closed" ? ago(now, startedAgo - 4 * MINUTE) : null,
    who: "timer",
    questions: [],
    findingsSha: phase === "closed" && outcome === "complete" ? "demo" : null,
    result: null,
    acknowledged: null,
    followUpOf: null,
    startedBy: "timer",
    ackKind: null,
    cost: null,
    login: null,
    key: null,
    failure: null,
    reason: null,
    host: "demo",
    ...extra,
  };
}

function ritual(slug: string, title: string, extra: Partial<RitualRow> = {}): RitualRow {
  return {
    slug,
    title,
    lifecycle: "active",
    mode: "report",
    cadence: "1d",
    nextDue: null,
    isDue: false,
    overdueDays: 0,
    skill: null,
    profile: null,
    host: null,
    lastCompleted: null,
    heldRun: null,
    openRun: null,
    failedToday: null,
    source: null,
    defCommit: null,
    defHost: null,
    defAt: null,
    defDirty: false,
    at: null,
    zone: null,
    args: null,
    timeout: null,
    nextDueAt: null,
    warnings: [],
    blocked: null,
    ...extra,
  };
}

function vigil(slug: string, title: string, extra: Partial<VigilRow> = {}): VigilRow {
  return { slug, title, state: "armed", verdict: null, flagged: false, lastOutcome: null, due: null, until: null, lastFailure: null, failKind: null, paused: false, pausedUntil: null, ...extra };
}

function spec(milestoneId: string, number: number, title: string, done: number, total: number, extra: Partial<SpecRow> = {}): SpecRow {
  const label = `${milestoneId}/${String(number).padStart(2, "0")}`;
  const state = done === 0 ? "Not Started" : done === total ? "Complete" : "In Progress";
  const verified = done === total && total > 0;
  return {
    source: "legacy",
    slug: `${milestoneId.toLowerCase()}-${String(number).padStart(2, "0")}-${title.toLowerCase().replaceAll(" ", "-")}`,
    label,
    number,
    title,
    status: state,
    done,
    total,
    verified,
    verifiedAt: verified ? "2026-09-20T09:30:00.000Z" : null,
    dependsOn: [],
    ...extra,
  };
}

function milestoneRow(id: string, title: string, status: string, specs: SpecRow[], extra: Partial<MilestoneRow> = {}): MilestoneRow {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  const done = specs.reduce((sum, row) => sum + row.done, 0);
  const total = specs.reduce((sum, row) => sum + row.total, 0);
  return { source: "legacy", id, label: id, slug, title, started: "2026-09-01", target: null, status, done, total, specs, lastActivity: null, ...extra };
}

/** Milestones in every state: in progress with a waiting spec, not started, complete, and one the owner closed. */
function milestones(now: number): MilestoneRow[] {
  const cart = spec("M12", 2, "Cart totals use the shop tax rules", 0, 4, { dependsOn: ["m12-01-cart-keeps-items-between-visits"], status: "Waiting" });
  return [
    milestoneRow("M12", "Cart survives a page reload", "In Progress", [spec("M12", 1, "Cart keeps items between visits", 6, 6), cart, spec("M12", 3, "Cart shows the free shipping bar", 1, 5)], {
      target: "2026-10-15",
      lastActivity: ago(now, 2 * 60 * MINUTE),
    }),
    milestoneRow("M14", "Product search finds typos", "Not Started", [spec("M14", 1, "Search ignores one typo", 0, 3), spec("M14", 2, "Search explains an empty result", 0, 2)], { lastActivity: ago(now, 4 * DAY) }),
    milestoneRow("M9", "Checkout mail is reliable", "Complete", [spec("M9", 1, "Order mail has one sender", 4, 4), spec("M9", 2, "Order mail retries on error", 5, 5)], { started: "2026-08-10", target: "2026-09-10", lastActivity: ago(now, 20 * DAY) }),
    milestoneRow("M11", "Old theme cleanup", "Closed", [spec("M11", 1, "Remove the old theme files", 1, 3)], { started: "2026-07-01" }),
  ].toSorted((left, right) => Number.parseInt(left.id.slice(1), 10) - Number.parseInt(right.id.slice(1), 10));
}

/**
 * Findings in every status: needs-you (one under a given key, a needs-code
 * one and a reopened one), open (one stale, one under an auto key, which is
 * never needs-you), closed and fixed. Same rule as src/core/finding-index.ts:
 * a stale or auto-key finding is open at most.
 */
function finding(now: number, row: Partial<FindingRow> & Pick<FindingRow, "project" | "ritual" | "key" | "title" | "severity" | "state" | "status">, firstAgo: number, lastAgo: number, extra: Partial<FindingRow> = {}): FindingRow {
  const id = row.key.replaceAll(/\W/gu, "").slice(0, 12);
  const last = `01DEMOLAST${id}`;
  const first = `01DEMOFIRST${id}`;
  return {
    auto: false,
    firstSeen: { run: first, at: ago(now, firstAgo) },
    lastSeen: { run: last, at: ago(now, lastAgo) },
    runs: 3,
    history: [
      { run: first, at: ago(now, firstAgo), state: "open", severity: row.severity, kind: "report" },
      { run: last, at: ago(now, lastAgo), state: row.state, severity: row.severity, kind: "report" },
    ],
    stale: false,
    reopened: false,
    ...row,
    ...extra,
  };
}

function demoFindings(now: number): FindingRow[] {
  const shop = "demo-shop";
  return [
    finding(
      now,
      { project: shop, ritual: "site-report", key: "checkout-500", title: "Checkout answers 500 for orders with a gift card", severity: "critical", state: "needs-code", status: "needs-you", group: "checkout", target: "/checkout/confirm", detail: "Seen in the last three reports. The gift card line has no tax rate, so the total is NaN.\nSteps: add a gift card, press Pay." },
      3 * DAY,
      5 * 60 * MINUTE,
    ),
    finding(
      now,
      { project: shop, ritual: "site-report", key: "promo-banner", title: "Promo banner shows last season's prices", severity: "high", state: "needs-decision", status: "needs-you", group: "home page", target: "banner 2" },
      6 * DAY,
      5 * 60 * MINUTE,
      { reopened: true, history: [{ run: "01DEMOFIRSTpromobanner", at: ago(now, 6 * DAY), state: "open", severity: "high", kind: "report" }, { run: "01DEMOMIDpromobanner", at: ago(now, 4 * DAY), state: "fixed", severity: "high", kind: "report" }, { run: "01DEMOLASTpromobanner", at: ago(now, 5 * 60 * MINUTE), state: "needs-decision", severity: "high", kind: "report" }] },
    ),
    finding(now, { project: shop, ritual: "link-check", key: "link-img-44", title: "Image link on the size guide is broken", severity: "medium", state: "open", status: "open", target: "/size-guide" }, 9 * DAY, 26 * 60 * MINUTE),
    finding(
      now,
      { project: shop, ritual: "link-check", key: "old-feed", title: "Old product feed answers 404", severity: "low", state: "open", status: "open", target: "/feeds/products-v1.xml" },
      12 * DAY,
      2 * DAY,
      { stale: true },
    ),
    finding(
      now,
      { project: shop, ritual: "link-check", key: "auto:|/press|press page title is empty", auto: true, title: "Press page title is empty", severity: "high", state: "needs-decision", status: "open", target: "/press", detail: "The run gave no key, so darius made one. It stays open and never needs you." },
      2 * DAY,
      26 * 60 * MINUTE,
    ),
    finding(
      now,
      { project: shop, ritual: "site-report", key: "cdn-hit-rate", title: "Image CDN hit rate is low", severity: "medium", state: "open", status: "closed", group: "performance" },
      14 * DAY,
      5 * 60 * MINUTE,
      {
        closed: { at: ago(now, 2 * DAY), who: "web:robin", note: "known, the CDN plan changes next month", severity: "medium" },
        history: [
          { run: "01DEMOFIRSTcdnhitrate", at: ago(now, 14 * DAY), state: "open", severity: "medium", kind: "report" },
          { run: "", at: ago(now, 2 * DAY), state: "open", severity: "medium", kind: "closed", who: "web:robin", note: "known, the CDN plan changes next month" },
          { run: "01DEMOLASTcdnhitrate", at: ago(now, 5 * 60 * MINUTE), state: "open", severity: "medium", kind: "report" },
        ],
      },
    ),
    finding(now, { project: shop, ritual: "link-check", key: "footer-typo", title: "Typo in the footer", severity: "low", state: "fixed", status: "fixed", target: "footer" }, 8 * DAY, 26 * 60 * MINUTE),
    finding(now, { project: "atlas-docs", ritual: "sitemap-check", key: "sitemap-gap", title: "Sitemap misses the new install guide", severity: "high", state: "needs-code", status: "needs-you", target: "/guides/install" }, 2 * DAY, 9 * 60 * MINUTE),
  ];
}

// --- candles (0.112.0) --------------------------------------------------------------------

const LONG_CANDLE_KEY = "dependency-audit:lodash-template-injection:packages/storefront-checkout/node_modules/lodash/template.js:advisory-demo-2026-0042";

const LONG_CANDLE_TITLE =
  "A dependency of the checkout bundle has a known template injection flaw, and the fixed release changes the way the cart totals are rendered for orders with gift cards and several shipping addresses";

/** One candle of the demo; every field a real row has, with times relative to `now`. */
function candle(now: number, row: Pick<CandleRow, "project" | "key" | "title" | "severity" | "status" | "source"> & Partial<CandleRow>, firstAgo: number, lastAgo: number): CandleRow {
  const step = (kind: CandleStep["kind"], at: number, extra: Partial<CandleStep> = {}): CandleStep => ({ at: ago(now, at), kind, severity: row.severity, line: `01DEMOLINE${String(at).padStart(16, "0")}`, ...extra });
  return {
    firstSeen: { at: ago(now, firstAgo), line: "01DEMOLINEFIRST" },
    lastSeen: { at: ago(now, lastAgo), line: "01DEMOLINELAST" },
    reports: 1,
    stillReported: false,
    history: [step("lit", firstAgo)],
    ...row,
  };
}

function demoCandles(now: number): CandleRow[] {
  const shop = "demo-shop";
  const closedAt = 6 * 60 * MINUTE;
  return [
    candle(now, { project: shop, key: LONG_CANDLE_KEY, title: LONG_CANDLE_TITLE, severity: "critical", status: "lit", source: "ci:nightly", target: "packages/storefront-checkout/package.json", reports: 9, deliver: ["push", "email"], bodySha: "demo" }, 9 * DAY, 3 * 60 * MINUTE),
    candle(now, { project: shop, key: "checkout-tls-cert-expires", title: "Checkout TLS certificate expires in 6 days", severity: "high", status: "lit", source: "ritual:site-report", ritual: "site-report", run: "01DEMOLASTsitereport000", target: "shop.example.com", reports: 3, bodySha: "demo" }, 2 * DAY, 5 * 60 * MINUTE),
    candle(now, { project: shop, key: "vigil:cache-flip", title: "Cache flip is stable", severity: "medium", status: "lit", source: "vigil:cache-flip", target: "check broken, step 1", reports: 4, deliver: ["push"] }, 4 * DAY, 5 * 60 * MINUTE),
    candle(now, {
      project: shop,
      key: "image-weight-budget",
      title: "Product images are 40 percent over the weight budget",
      severity: "medium",
      status: "answered",
      source: "ritual:link-check",
      ritual: "link-check",
      run: "01DEMOLASTlinkcheck0000",
      reports: 5,
      stillReported: true,
      answered: { at: ago(now, 2 * DAY), who: "web:demo", note: "Resize on upload from the next release.", severity: "medium", followUpRun: "01DEMOFOLLOWUP00000000" },
      history: [
        { at: ago(now, 6 * DAY), kind: "lit", severity: "medium", line: "01DEMOL1", run: "01DEMOLASTlinkcheck0000" },
        { at: ago(now, 2 * DAY), kind: "answered", severity: "medium", line: "01DEMOL2", who: "web:demo", note: "Resize on upload from the next release." },
        { at: ago(now, 5 * 60 * MINUTE), kind: "report", severity: "medium", line: "01DEMOL3", run: "01DEMOLASTlinkcheck0000" },
      ],
    }, 6 * DAY, 5 * 60 * MINUTE),
    candle(now, {
      project: shop,
      key: "legacy-tls-1-0-endpoint",
      title: "The old webhook endpoint still accepts TLS 1.0",
      severity: "low",
      status: "accepted",
      source: "script",
      target: "hooks-old.example.com",
      reports: 2,
      accepted: { at: ago(now, 3 * DAY), who: "web:demo", severity: "low", note: "The partner retires it on 1 December." },
      history: [
        { at: ago(now, 12 * DAY), kind: "lit", severity: "low", line: "01DEMOA1" },
        { at: ago(now, 3 * DAY), kind: "accepted", severity: "low", line: "01DEMOA2", who: "web:demo", note: "The partner retires it on 1 December." },
      ],
    }, 12 * DAY, closedAt),
    candle(now, {
      project: shop,
      key: "robots-txt-blocks-sitemap",
      title: "robots.txt blocks the sitemap",
      severity: "high",
      status: "out",
      source: "ritual:site-report",
      ritual: "site-report",
      run: "01DEMOLASTsitereport000",
      reports: 2,
      history: [
        { at: ago(now, 10 * DAY), kind: "lit", severity: "high", line: "01DEMOG1", run: "01DEMOLASTsitereport000" },
        { at: ago(now, 1 * DAY), kind: "out", severity: "high", line: "01DEMOG2" },
      ],
    }, 10 * DAY, 2 * DAY),
    candle(now, { project: "atlas-docs", key: "install-guide-404", title: "The install guide returns 404", severity: "low", status: "lit", source: "ritual:link-audit", ritual: "link-audit", run: "01DEMOLASTlinkaudit0000", target: "/guides/install", reports: 1 }, 3 * 60 * MINUTE, 3 * 60 * MINUTE),
  ];
}

const DEMO_CANDLE_BODY = "The advisory affects the template helper in the cart summary.\n\n- The fixed release is 4.17.22.\n- The upgrade changes how totals are rounded, so the price tests must run first.\n\nSee `packages/storefront-checkout/package.json`.";

/** The detail of a demo candle: its body when it has one, and the delivery of its newest notice. */
function demoCandleDetail(now: number, name: string, key: string): CandleDetail | null {
  const row = demoCandles(now).find((one) => one.project === name && one.key === key);
  if (row === undefined) return null;
  const body = row.bodySha === undefined ? null : DEMO_CANDLE_BODY;
  const at = ago(now, 3 * 60 * MINUTE);
  const delivery: CandleDetail["delivery"] = (row.deliver ?? ["push"]).map((channel): CandleDelivery => (channel === "email" ? { channel: "email", state: "failed", host: "demo", at, tries: 1, reason: "not set up on host" } : { channel: "push", state: "sent", host: "demo", at, tries: 0 }));
  return { row, body, blocks: body === null ? null : parseMarkdown(body), delivery };
}

function litCandles(now: number, name: string): CandleCounts {
  return { lit: demoCandles(now).filter((row) => row.project === name && row.status === "lit").length };
}

function findingCounts(rows: readonly FindingRow[]): FindingCounts {
  const needsYou = rows.filter((row) => row.status === "needs-you").length;
  return { needsYou, open: needsYou + rows.filter((row) => row.status === "open").length };
}

function project(now: number): ProjectStatus {
  const running = run(now, "link-check", "running", null, 6 * MINUTE, { who: "timer" });
  const held = run(now, "price-sync", "held", null, 25 * MINUTE, { questions: ["Push the new prices to the live shop?", "Which currency rounds up?"], host: "host-b" });
  const asks = run(now, "site-report", "closed", "complete", 5 * 60 * MINUTE, {
    result: { status: "attention", questions: 1, open: { ...NO_COUNTS, high: 2 }, fixed: 3 },
    cost: { usd: 0.42, source: "harness" },
    login: "key",
    key: DEMO_KEY,
  });
  // A failed run on a key with no figure, a cheap one, a dearer one and a plan run whose figure nobody billed (0.146.0).
  const failed = run(now, "backup-check", "closed", "failed", 3 * 60 * MINUTE, { login: "key", key: DEMO_KEY, failure: "rate-limit" });
  const done = [
    run(now, "link-check", "closed", "complete", 26 * 60 * MINUTE, { cost: { usd: 0.004, source: "harness" }, login: "key", key: DEMO_KEY }),
    run(now, "site-report", "closed", "complete", 29 * 60 * MINUTE, { cost: { usd: 1.37, source: "harness" }, login: "key", key: DEMO_KEY }),
    run(now, "price-sync", "closed", "complete", 30 * 60 * MINUTE, { who: "operator", startedBy: "cli", host: "host-b", cost: { usd: 0.31, source: "notional" }, login: "plan" }),
  ];
  // Older days (0.142.0): an abandoned run, a follow-up of it started from the web, and a manual ritual done by hand, so the Runs page has three days.
  const abandoned = run(now, "backup-check", "closed", "abandoned", 2 * DAY, { acknowledged: { at: ago(now, 2 * DAY - 30 * MINUTE), who: "operator", note: "disk was full" }, ackKind: "follow-up" });
  const followUp = run(now, "backup-check", "closed", "complete", 2 * DAY - 60 * MINUTE, { who: "web:demo", startedBy: "web", followUpOf: abandoned.run });
  const byHand = run(now, "uptime-review", "closed", "complete", 3 * DAY, { who: "operator", startedBy: "cli" });
  return {
    name: "demo-shop",
    icon: { kind: "emoji", text: "🛒" },
    checkout: "/home/user/projects/demo-shop",
    maxMode: "report",
    lastSync: ago(now, 2 * MINUTE),
    error: null,
    runs: [running, held, asks, failed, ...done, abandoned, followUp, byHand],
    rituals: [
      ritual("site-report", "Nightly site report", { skill: "site-report", nextDue: day(now, 0, 1) }),
      ritual("link-check", "Link checker", { skill: "link-check", cadence: "6h", nextDue: day(now, 0, 0), openRun: running.run }),
      ritual("price-sync", "Price sync", { skill: "price-sync", nextDue: day(now, 0, 0), heldRun: held.run, host: "host-b" }),
      ritual("backup-check", "Backup check", { skill: "backup-check", nextDue: day(now, 0, 1), failedToday: { run: failed.run, acknowledged: null } }),
      ritual("uptime-review", "Uptime review", { mode: "off", cadence: "7d", nextDue: day(now, 0, -9), overdueDays: 9, lastCompleted: day(now, 0, -16) }),
      ritual("search-ranking", "Search ranking and content review", { mode: "off", cadence: "1w", nextDue: day(now, 0, -3), overdueDays: 3, lastCompleted: day(now, 0, -10) }),
      ritual("shipping-rates", "Shipping rates check", { mode: "off", cadence: "3d", nextDue: day(now, 0, -5), overdueDays: 5, lastCompleted: day(now, 0, -8) }),
      ritual("promo-freshness", "Promo page freshness", { mode: "off", cadence: "3d", nextDue: day(now, 0, 0), isDue: true, lastCompleted: day(now, 0, -3) }),
      ritual("a11y-spot-check", "Accessibility spot check", { mode: "off", cadence: "1w", nextDue: day(now, 0, 3), lastCompleted: day(now, 0, -4) }),
      ritual("currency-audit", "Currency rounding audit", { mode: "off", cadence: "2w", nextDue: day(now, 0, 6), lastCompleted: day(now, 0, -8) }),
      ritual("quarterly-audit", "Quarterly audit", { mode: "off", cadence: "3m", nextDue: day(now, 0, 40), lastCompleted: day(now, 0, -50) }),
      ritual("vendor-review", "Vendor contract review", { mode: "off", cadence: null, lastCompleted: day(now, 0, -70) }),
      ritual("old-cleanup", "Old cleanup", { mode: "off", lifecycle: "retired" }),
    ],
    vigils: [
      vigil("guard-soak", "Guard soak after the checkout release", { due: day(now, 0, 3), until: "the first real order batch" }),
      vigil("cache-flip", "Cache flip is stable", { flagged: true, lastOutcome: "failed", failKind: "broken", lastFailure: { index: 1, text: "The cache answers", exit: 127, outcome: "fail", at: ago(now, 5 * 60 * MINUTE), failKind: "broken" }, due: day(now, 0, -1) }),
      vigil("coupon-sync", "Coupon export stays in sync with the shop", { due: day(now, 0, 0), until: "the next full catalogue import finishes" }),
      vigil("cert-window", "Certificate renewal went through", { due: day(now, 0, 60) }),
      vigil("checkout-latency", "Checkout latency stays under the budget after the payment provider change", { until: "the first Monday peak after the new payment provider is live, or 14 days of traffic logs, whichever comes first" }),
      vigil("sitemap-diff", "Sitemap lists every published product page", { until: "the next product import that adds at least 200 pages, then one crawl of the sitemap against the catalogue" }),
      vigil("stock-alert", "Low-stock alert e-mails reach the warehouse inbox", { until: "the first product that drops below its stock threshold after the alert rule change ships" }),
      vigil("search-synonyms", "Search synonyms do not hide products", { until: "one week of search logs after the synonym list was replaced, checked against zero-result queries" }),
      vigil("image-cdn", "Image CDN serves the new WebP variants", { until: "the next cache purge of the product image path completes and the edge hit rate settles above 90 percent" }),
      vigil("returns-form", "Returns form sends its confirmation mail", { until: "the first customer return that uses the new form, with the confirmation mail found in the outbound log" }),
      vigil("bot-rules", "Bot filter does not block the payment webhook", { flagged: true, lastOutcome: "failed", failKind: "pending", lastFailure: { index: 2, text: "The webhook was delivered", exit: 1, outcome: "fail", at: ago(now, 7 * 60 * MINUTE), failKind: "pending" }, until: "the next scheduled webhook delivery from the payment provider after the firewall rule update" }),
      vigil("checkout-copy", "Checkout copy review", { paused: true, pausedUntil: day(now, 0, 7), until: "the copy review" }),
      vigil("old-soak", "Search index soak", { state: "closed", verdict: "held", lastOutcome: "held" }),
    ],
    milestones: milestones(now),
    milestonesArchived: 41,
    findings: findingCounts(demoFindings(now).filter((row) => row.project === "demo-shop")),
    candles: litCandles(now, "demo-shop"),
  };
}

/** A second project: a running djinn, one that did not start, a djinn that finished last night, and a late manual ritual. */
function atlas(now: number): ProjectStatus {
  const running = run(now, "link-audit", "running", null, 3 * MINUTE);
  const done = run(now, "release-notes", "closed", "complete", 9 * 60 * MINUTE);
  return {
    name: "atlas-docs",
    icon: { kind: "emoji", text: "📚" },
    checkout: "/home/user/projects/atlas-docs",
    maxMode: "report",
    lastSync: ago(now, 14 * MINUTE),
    error: null,
    runs: [running, done],
    rituals: [
      ritual("link-audit", "Docs link audit", { skill: "link-audit", cadence: "6h", nextDue: day(now, 0, 0), openRun: running.run, host: "demo" }),
      ritual("release-notes", "Release notes draft", { skill: "release-notes", nextDue: day(now, 0, 2) }),
      ritual("sitemap-check", "Sitemap check", { skill: "sitemap-check", nextDue: day(now, 0, -2), isDue: true, overdueDays: 2 }),
      ritual("changelog-digest", "Changelog digest", { skill: "changelog-digest", nextDue: day(now, 0, 0), isDue: true }),
      ritual("dependency-review", "Dependency review", { mode: "off", cadence: "2w", nextDue: day(now, 0, -14), overdueDays: 14 }),
      ritual("style-guide", "Style guide pass", { mode: "off", cadence: "1m", nextDue: day(now, 0, 12) }),
    ],
    vigils: [],
    milestones: [],
    milestonesArchived: 0,
    findings: findingCounts(demoFindings(now).filter((row) => row.project === "atlas-docs")),
    candles: litCandles(now, "atlas-docs"),
  };
}

/** A third project with no icon and nothing that needs you: the plain workspace row next to the two with icons. */
function fieldNotes(now: number): ProjectStatus {
  const done = run(now, "notes-index", "closed", "complete", 5 * 60 * MINUTE);
  return {
    name: "field-notes",
    icon: null,
    checkout: "/home/user/projects/field-notes",
    maxMode: "report",
    lastSync: ago(now, 6 * MINUTE),
    error: null,
    runs: [done],
    rituals: [ritual("notes-index", "Notes index", { skill: "notes-index", nextDue: day(now, 0, 1), lastCompleted: day(now, 0, 0) })],
    vigils: [],
    milestones: [],
    milestonesArchived: 0,
    findings: { needsYou: 0, open: 0 },
    candles: { lit: 0 },
  };
}

/** A plain workspace of the fleet demo (0.140.0): its rituals and vigils, and how this host holds it. */
function plainProject(now: number, name: string, extra: Partial<ProjectStatus>): ProjectStatus {
  return { name, icon: null, checkout: `/home/user/projects/${name}`, maxMode: "report", lastSync: ago(now, 5 * MINUTE), error: null, runs: [], rituals: [], vigils: [], milestones: [], milestonesArchived: 0, findings: { needsYou: 0, open: 0 }, candles: { lit: 0 }, ...extra };
}

/** The extra workspaces of the fleet demo: one of each health that the first three do not show, and copies of workspaces that live on another host. */
function fleetProjects(now: number): ProjectStatus[] {
  return [
    plainProject(now, "mail-relay", { icon: { kind: "emoji", text: "✉" }, rituals: [ritual("bounce-scan", "Bounce scan", { skill: "bounce-scan", nextDue: day(now, 0, 1) }), ritual("dns-check", "DNS check", { skill: "dns-check", nextDue: day(now, 0, 1), host: "host-c" })] }),
    plainProject(now, "ledger-tools", { rituals: [ritual("import-check", "Import check", { skill: "import-check", nextDue: day(now, 0, 1) })], vigils: [vigil("rate-limit", "Rate limit holds", { due: day(now, 0, 0) })], findings: { needsYou: 1, open: 2 } }),
    plainProject(now, "infra-notes", { checkout: null, lastSync: ago(now, 3 * 60 * MINUTE), rituals: [ritual("cert-scan", "Certificate scan", { skill: "cert-scan", nextDue: day(now, 0, 2) })] }),
    plainProject(now, "status-page", { checkout: null, lastSync: ago(now, 9 * MINUTE), rituals: [ritual("probe-review", "Probe review", { skill: "probe-review", nextDue: day(now, 0, 1) })], vigils: [vigil("uptime-soak", "Uptime soak", { due: day(now, 0, 5) })] }),
    plainProject(now, "old-site", { rituals: [ritual("crawl", "Crawl", { lifecycle: "retired", mode: "off" })] }),
    plainProject(now, "archive-2025", { checkout: null, lastSync: ago(now, 7 * MINUTE) }),
    plainProject(now, "broken-store", { error: ".darius.toml: line 3: expected a value" }),
  ];
}

export function demoStatus(now: number = Date.now()): HostStatus {
  // The same run ids on every call: the status, the fleet view and the workspaces of one page agree.
  serial = 0;
  return {
    host: "demo",
    version: "demo",
    generatedAt: new Date(now).toISOString(),
    today: localDay(new Date(now)),
    utcOffset: -new Date(now).getTimezoneOffset(),
    profiles: [],
    projects: [project(now), atlas(now), fieldNotes(now), ...fleetProjects(now)],
    hosts: [{ host: "demo", self: true, backup: null }],
    keys: demoKeyNeeds(),
  };
}

// --- keys (0.146.0) -------------------------------------------------------------------------

/** The demo keys, made-up placeholders: a fingerprint is 12 made-up hex characters, never a real key's. */
function demoKeyRows(now: number): KeyRow[] {
  const nextReset = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1)).toISOString();
  return [
    { host: "demo", self: true, provider: "anthropic", providerLabel: "Anthropic", workspace: null, label: "team account", fingerprint: DEMO_KEY, state: "accepted", words: "accepted, credit unknown", checkedAt: ago(now, 40 * MINUTE), blockedUntil: null, budget: { monthlyUsd: 200, resetDay: 1, spendUsd: 81.4, nextReset } },
    { host: "demo", self: true, provider: "openai", providerLabel: "OpenAI", workspace: "atlas-docs", label: "docs experiments", fingerprint: "0f9e8d7c6b5a", state: "rejected", words: "rejected by the provider", checkedAt: ago(now, 3 * 60 * MINUTE), blockedUntil: null, budget: null },
    { host: "host-b", self: false, provider: "anthropic", providerLabel: "Anthropic", workspace: null, label: "", fingerprint: "1a2b3c4d5e6f", state: "accepted", words: "accepted", checkedAt: ago(now, 5 * 60 * MINUTE), blockedUntil: null, budget: { monthlyUsd: 50, resetDay: 15, spendUsd: null, nextReset } },
  ];
}

/** What the demo status reports as blocking: the rejected key of atlas-docs. */
function demoKeyNeeds(): KeyNeed[] {
  return demoKeyRows(Date.now())
    .filter((row) => row.self && row.state === "rejected")
    .map((row) => ({ provider: row.provider, providerLabel: row.providerLabel, workspace: row.workspace, reason: "rejected", until: null }));
}

function demoKeys(now: number): KeysStatus {
  return {
    host: "demo",
    providers: [
      { id: "anthropic", label: "Anthropic" },
      { id: "openai", label: "OpenAI" },
      { id: "openrouter", label: "OpenRouter" },
      { id: "google", label: "Google Gemini" },
    ],
    workspaces: ["atlas-docs", "demo-shop", "field-notes", "infra-notes", "ledger-tools", "mail-relay"],
    keys: demoKeyRows(now),
    unreadable: null,
    budgetWarn: BUDGET_WARN_SHARE,
  };
}

/** The demo's login state (0.147.0): a global default of plan then key, one workspace on the key, a plan login of type max, and no block. */
function demoLogin(now: number): LoginStatus {
  const at = new Date(now - 3 * 86_400_000).toISOString();
  return {
    host: "demo",
    defaults: { global: { workspace: null, order: ["plan", "key"], at, host: "demo" }, workspaces: [{ workspace: "mail-relay", order: ["key"], at, host: "demo" }] },
    planLogin: { present: true, plan: "max", method: "claude.ai" },
    planBlock: null,
    otherBlocks: [],
    workspaces: ["atlas-docs", "demo-shop", "field-notes", "infra-notes", "ledger-tools", "mail-relay"],
    sources: ["plan", "key"],
  };
}

function demoFile(now: number, path: string, text: string, changedAgo: number): MilestoneFile {
  const markdown = path.endsWith(".md");
  return {
    path,
    size: new TextEncoder().encode(text).length,
    modifiedAt: ago(now, changedAgo),
    lines: text.split("\n").length,
    body: markdown ? parseMarkdown(text) : [{ kind: "code", text }],
    omitted: null,
  };
}

const M12_README = `# Cart survives a page reload

## Goal

A shopper who reloads the page, or comes back the next day, finds the same cart.

## Scope

- Keep the cart in the browser and on the server
- Totals follow the shop tax rules
- The free shipping bar shows how much is left

## Out of scope

- Saved carts across devices without a login
`;

const M12_SPECS: readonly string[] = [
  `# Cart keeps items between visits

## Tasks

- [x] Store the cart id in a first-party cookie
- [x] Load the cart on the server for every page
  - Command: \`npm test -- cart-load\`
- [x] Merge a guest cart into the account cart at login
- [x] Drop items that went out of stock, and say so
- [x] Keep quantities within the stock
- [x] Write the reload test

## Verification

\`\`\`
npm test -- cart
npx playwright test cart-reload.spec.ts
\`\`\`
`,
  `# Cart totals use the shop tax rules

Depends on the cart load from M12/01.

- [ ] Read the tax rate per country from the shop settings
- [ ] Round per line, then sum, as the tax office asks
- [~] Show net and gross on the cart page
- [ ] Test a mixed cart with two tax rates

| Country | Rate |
|---|---|
| DE | 19 % |
| AT | 20 % |
`,
  `# Cart shows the free shipping bar

- [x] Read the threshold from the shop settings
- [ ] Draw the bar under the cart total
- [!] The designer has not sent the final colours
- [ ] Hide the bar once the threshold is met
- [-] Animate the bar (dropped: too distracting)
`,
];

/** M12 of demo-shop in full: README, three specs, two worklogs (one distilled), a note and an image. */
function demoMilestone(now: number): MilestoneDetail {
  const row = milestones(now).find((candidate) => candidate.id === "M12");
  if (row === undefined) throw new Error("demo: M12 is missing");
  const files = ["01-cart-keeps-items-between-visits.md", "02-cart-totals-use-the-shop-tax-rules.md", "03-cart-shows-the-free-shipping-bar.md"];
  return {
    project: "demo-shop",
    row,
    dir: "M12-cart-survives-a-page-reload",
    readme: demoFile(now, "00-README.md", M12_README, 9 * DAY),
    specs: row.specs.map((specRow, index) => ({ row: specRow, file: demoFile(now, files[index] ?? "spec.md", M12_SPECS[index] ?? "", (index + 1) * DAY) })),
    others: [
      demoFile(now, "_notes/tax-questions.md", "# Open tax questions\n\n- Does a gift card carry tax?\n- Which rate applies to a bundle?\n", 3 * DAY),
      { path: "_notes/cart-sketch.png", size: 48_213, modifiedAt: ago(now, 6 * DAY), lines: 0, body: null, omitted: "binary" },
    ],
    worklogs: [
      {
        ...demoFile(now, "M12-cart-survives-a-page-reload.md", "## Tax rounding\n\n<!-- opened: 2026-09-20T10:00:00Z -->\n\n- 2026-09-20: the shop rounds per line; the old code rounded the sum.\n- 2026-09-21: **decided** to round per line, as the tax office asks.\n", 2 * 60 * MINUTE),
        link: "name",
        distilledAt: null,
      },
      {
        ...demoFile(now, "2026-09-02-cart-cookie-spike.md", "<!-- distilled: 2026-09-15T08:00:00Z source-sha256: 0000000000000000000000000000000000000000000000000000000000000000 raw: archive/worklog-raw/2026-09-02-cart-cookie-spike.md -->\n\n# Cart cookie spike (distilled)\n\nA first-party cookie with the cart id is enough; no local storage.\n", 15 * DAY),
        link: "spec",
        distilledAt: "2026-09-15T08:00:00Z",
      },
    ],
    summary: milestoneSummary(M12_README),
  };
}

/** The backups of the demo machines as their snapshot lines say: this machine backed up 3 h ago, host-b is stale, host-c wrote no line. */
function demoHostBackups(now: number): Map<string, HostBackup> {
  const back = (ms: number): string => new Date(now - ms).toISOString();
  return new Map<string, HostBackup>([
    ["demo", { state: "ok", lastOkAt: back(3 * 3600_000), ageMs: 3 * 3600_000, name: "darius-demo-x.tar.gz", error: null, reason: null, bucket: "s3.example.com/backups" }],
    ["host-b", { state: "stale", lastOkAt: back(50 * 3600_000), ageMs: 50 * 3600_000, name: "darius-host-b-x.tar.gz", error: null, reason: "no upload for 50 h", bucket: "s3.example.com/backups" }],
  ]);
}

/** The workspaces each demo machine holds, as the demo ledgers place them (`demoLedgers`). */
const DEMO_HOLDS = new Map<string, string[]>([
  ["demo", ["archive-2025", "atlas-docs", "broken-store", "demo-shop", "field-notes", "infra-notes", "ledger-tools", "mail-relay", "old-site", "status-page"]],
  ["host-b", ["archive-2025", "demo-shop", "infra-notes"]],
  ["host-c", ["atlas-docs", "demo-shop", "mail-relay", "status-page"]],
  // A machine with nothing to look at (0.143.0): online, the same darius, a passed sandbox check.
  ["host-d", []],
]);

/** How long ago each demo machine wrote its newest line. */
const DEMO_SEEN = new Map<string, number>([
  ["demo", MINUTE],
  ["host-b", 4 * MINUTE],
  ["host-c", 12 * MINUTE],
  ["host-d", 2 * MINUTE],
]);

/** The machine and the store of the demo: the same machine, version and workspaces as the demo peers and workspaces. */
function demoSystem(now: number): SystemStatus {
  const back = (ms: number): string => new Date(now - ms).toISOString();
  const GB = 1024 ** 3;
  const MB = 1024 * 1024;
  const backups = demoHostBackups(now);
  const readable = demoStatus(now).projects.filter((one) => one.error === null);
  const projects = readable.map((one, index) => ({ project: one.name, lastSync: one.lastSync, rituals: one.rituals.length, vigils: one.vigils.length, profiles: 0, runs: one.runs.length, bytes: (index + 2) * 3 * MB })).toSorted((left, right) => left.project.localeCompare(right.project));
  return {
    host: "demo",
    version: "demo",
    runtime: "bun 1.3.0",
    platform: "linux x64",
    generatedAt: new Date(now).toISOString(),
    uptimeSeconds: 12 * 86_400 + 3 * 3600,
    load: [0.42, 0.31, 0.27],
    memory: { totalBytes: 16 * GB, freeBytes: 6 * GB },
    disks: [
      { label: "store", path: "/home/user/.local/share/darius", freeBytes: 210 * GB, totalBytes: 500 * GB },
      { label: "backups", path: "/home/user/.local/share/darius-backup", freeBytes: 800 * GB, totalBytes: 2000 * GB },
    ],
    store: {
      path: "/home/user/.local/share/darius",
      bytes: projects.reduce((sum, one) => sum + one.bytes, 0),
      files: 1520,
      projects: projects.length,
      rituals: projects.reduce((sum, one) => sum + one.rituals, 0),
      vigils: projects.reduce((sum, one) => sum + one.vigils, 0),
      profiles: 0,
      runs: projects.reduce((sum, one) => sum + one.runs, 0),
      milestones: 4,
      specs: 19,
    },
    hosts: [...DEMO_HOLDS.entries()].map(([host, holds]) => ({ host, self: host === "demo", lastSeen: back(DEMO_SEEN.get(host) ?? 0), chunks: holds.length * 7, projects: holds, backup: backups.get(host) ?? null })),
    projects,
    syncRemote: { endpoint: "https://s3.example.com", bucket: "darius-sync" },
    backupBucketsDiffer: false,
  };
}

const sha = (seed: string): string => seed.repeat(64).slice(0, 64);

/** Fake snapshots of this demo machine: five files, three also in the bucket, one setting set by the environment. */
function demoBackups(clock: number): BackupsStatus {
  // Steady between two reads, so the page sees the same last run until a real run changes it.
  const now = clock - (clock % 600_000);
  const back = (ms: number): string => new Date(now - ms).toISOString();
  const MIB = 1024 * 1024;
  const row = (hoursAgo: number, mib: number, files: number | null, hash: string | null, local: boolean, remote: boolean): BackupRow => {
    const at = back(hoursAgo * 3600_000);
    const stamp = `${at.replaceAll(/[-:]/gu, "").slice(0, 15)}Z`;
    return { name: `darius-demo-${stamp}.tar.gz`, at, bytes: mib * MIB, files, sha256: hash, local, remote };
  };
  const snapshots = [row(3, 412, 1520, sha("3f9a"), true, true), row(27, 398, 1498, sha("b01c"), true, true), row(51, 371, 1450, sha("7d2e"), true, true), row(75, 120, 980, sha("c4a8"), true, false), row(99, 15, null, null, false, true)];
  return {
    generatedAt: new Date(now).toISOString(),
    host: "demo",
    settings: {
      enabled: { value: true, source: "file" },
      dir: { value: "~/.local/share/darius-backup", source: "default" },
      keep: { value: 7, source: "config" },
      keepRemote: { value: 14, source: "default" },
      remotePrune: { value: false, source: "file" },
      endpoint: { value: "https://s3.example.com", source: "env" },
      bucket: { value: "darius-backups", source: "file" },
      region: { value: "us-east-1", source: "default" },
      prefix: { value: "demo/", source: "file" },
      pathStyle: { value: true, source: "default" },
      allowHttp: { value: false, source: "default" },
      sse: { value: false, source: "default" },
      pingUrl: { value: "https://hc-ping.example.com/...", source: "file" },
    },
    problems: [],
    credentials: "file",
    remoteConfigured: true,
    running: null,
    last: { at: back(3 * 3600_000), ok: true, name: snapshots[0]?.name ?? null, error: null },
    remote: { at: back(3 * 3600_000), ok: true, error: null, count: 4 },
    check: { at: back(2 * 24 * 3600_000), delete: "refused", versioning: "enabled", warnings: [], stale: false },
    snapshots,
    localBytes: (412 + 398 + 371 + 120) * MIB,
    storePath: "/home/user/.local/share/darius",
    envFile: "/home/user/.config/darius/web.env",
  };
}

// --- hosts, machines and topology (0.139.0) ---------------------------------------------

/** The machine a ritual of the demo ran on: where its djinn runs (its pin, else the machine that runs the workspace), else this machine. */
function demoRunHost(now: number, workspace: string, slug: string): string {
  const djinn = demoWorkspaces(now).workspaces.find((one) => one.name === workspace)?.djinns.find((one) => one.slug === slug);
  return djinn?.host ?? "demo";
}

/** The open runs of the demo status on one machine. */
function demoOpenRuns(status: HostStatus, host: string): HostLive["openRuns"] {
  return status.projects.flatMap((one) => one.runs.flatMap((row) => (row.phase === "closed" || row.host !== host ? [] : [{ run: row.run, project: one.name, item: row.item, phase: row.phase, startedAt: row.startedAt }])));
}

/** This host's live facts in the demo: the open runs of the demo status on this host. */
export function demoHostLive(now: number): HostLive {
  const status = demoStatus(now);
  return {
    host: "demo",
    version: "demo",
    runtime: "bun",
    runtimeVersion: "1.3.0",
    serveStartedAt: ago(now, 26 * 60 * MINUTE),
    now: new Date(now).toISOString(),
    uptimeSeconds: 12 * 86_400 + 3 * 3600,
    load: [0.42, 0.31, 0.27],
    openRuns: demoOpenRuns(status, "demo"),
    boxCheck: { outcome: "pass", at: ago(now, 20 * 60 * MINUTE), darius: "demo" },
    nextDue: [{ project: "atlas-docs", slug: "link-audit", nextDueAt: ago(now, -2 * 60 * MINUTE) }],
  };
}

/** Three hosts besides this one: host-b answers and runs another darius, host-c syncs but its serve does not answer, host-d answers and has nothing to look at. */
export function demoPeers(now: number): PeerHost[] {
  const checkedAt = new Date(now).toISOString();
  const hostB: HostLive = {
    host: "host-b",
    version: "demo-next",
    runtime: "node",
    runtimeVersion: "24.0.0",
    serveStartedAt: ago(now, 3 * DAY),
    now: checkedAt,
    uptimeSeconds: 4 * 86_400,
    load: [1.2, 0.9, 0.8],
    openRuns: demoOpenRuns(demoStatus(now), "host-b"),
    boxCheck: { outcome: "fail", at: ago(now, 2 * DAY), darius: "demo-next" },
    nextDue: [{ project: "demo-shop", slug: "price-sync", nextDueAt: ago(now, -5 * 60 * MINUTE) }],
  };
  const hostD: HostLive = {
    host: "host-d",
    version: "demo",
    runtime: "bun",
    runtimeVersion: "1.3.0",
    serveStartedAt: ago(now, 6 * DAY),
    now: checkedAt,
    uptimeSeconds: 6 * 86_400,
    load: [0.1, 0.08, 0.05],
    openRuns: [],
    boxCheck: { outcome: "pass", at: ago(now, DAY), darius: "demo" },
    nextDue: [],
  };
  return [
    { host: "demo", self: true, state: "self", live: demoHostLive(now), lastSeen: ago(now, MINUTE), version: "demo", reason: null, checkedAt },
    { host: "host-b", self: false, state: "online", live: hostB, lastSeen: ago(now, 4 * MINUTE), version: "demo-next", reason: null, checkedAt },
    { host: "host-c", self: false, state: "unreachable", live: null, lastSeen: ago(now, 12 * MINUTE), version: "demo", reason: "connection refused", checkedAt },
    { host: "host-d", self: false, state: "online", live: hostD, lastSeen: ago(now, 2 * MINUTE), version: "demo", reason: null, checkedAt },
  ];
}

function demoFleetHost(now: number, host: string, lastSeen: string, versions: FleetHost["versions"], boxCheck: FleetHost["boxCheck"]): FleetHost {
  const projects = DEMO_HOLDS.get(host) ?? [];
  return { host, self: host === "demo", lastSeen, chunks: projects.length * 7, projects, backup: demoHostBackups(now).get(host) ?? null, version: versions[0]?.version ?? null, versions, boxCheck, retired: false };
}

/** The ledger view of the demo: four hosts, where each ritual and vigil last ran. */
export function demoFleet(now: number): FleetView {
  const status = demoStatus(now);
  // The newest run of each ritual, as the demo ledgers say it, on the machine its djinn runs on.
  const lastRuns = demoLedgers(now).flatMap((facts) =>
    facts.rituals.flatMap((row): FleetLast[] => {
      if (row.last === null) return [];
      const open = row.last.outcome === "running" || row.last.outcome === "held";
      const entry: FleetLast = { project: facts.name, item: `ritual/${row.slug}`, host: demoRunHost(now, facts.name, row.slug), at: row.last.at, outcome: open ? null : row.last.outcome, run: row.last.run };
      return [row.last.outcome === "held" ? Object.assign(entry, { phase: "held" as const }) : row.last.outcome === "running" ? Object.assign(entry, { phase: "running" as const }) : entry];
    }),
  );
  // Every vigil but each third was swept; every fourth sweep ran on host-c.
  const lastSweeps = status.projects.flatMap((one) =>
    one.vigils.flatMap((row, index): FleetLast[] => {
      if (index % 3 === 2) return [];
      return [{ project: one.name, item: `vigil/${row.slug}`, host: index % 4 === 0 ? "host-c" : "demo", at: ago(now, (index + 1) * 60 * MINUTE), outcome: row.lastOutcome ?? "held" }];
    }),
  );
  return {
    self: "demo",
    generatedAt: new Date(now).toISOString(),
    hosts: [
      demoFleetHost(now, "demo", ago(now, MINUTE), [{ version: "demo", at: ago(now, 2 * DAY) }, { version: "demo-old", at: ago(now, 9 * DAY) }], { outcome: "pass", at: ago(now, 20 * 60 * MINUTE), darius: "demo" }),
      demoFleetHost(now, "host-b", ago(now, 4 * MINUTE), [{ version: "demo-next", at: ago(now, 3 * DAY) }], { outcome: "fail", at: ago(now, 2 * DAY), darius: "demo-next" }),
      demoFleetHost(now, "host-c", ago(now, 12 * MINUTE), [{ version: "demo", at: ago(now, 2 * DAY) }], null),
      demoFleetHost(now, "host-d", ago(now, 2 * MINUTE), [{ version: "demo", at: ago(now, 6 * DAY) }], { outcome: "pass", at: ago(now, DAY), darius: "demo" }),
    ],
    lastRuns,
    lastSweeps,
    openRuns: ["demo", "host-b"].flatMap((host) => demoOpenRuns(status, host).map((row) => Object.assign({}, row, { host }))),
    // The newest runs of each machine, at most 15 each, as the fleet view keeps them.
    recentRuns: status.projects
      .flatMap((one) => one.runs.filter((row) => row.who !== "import").map((row) => Object.assign({ project: one.name }, row)))
      .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt))
      .filter((row, index, all) => all.slice(0, index).filter((other) => other.host === row.host).length < 15),
  };
}

// --- the fleet of workspaces (0.140.0) ---------------------------------------------------

function demoRuns(slug: string, last: { run: string; outcome: string | null; at: string } | null, failedStreak = 0): RitualRuns {
  return { slug, last, failedStreak };
}

/** The places of a demo workspace: this host first, then the others. */
function here(kind: "checkout" | "copy", ...others: Array<[string, "checkout" | "copy"]>): WorkspaceLedgerFacts["places"] {
  return [{ host: "demo", kind }, ...others.map(([host, other]) => ({ host, kind: other }))];
}

/** What the ledgers say in the demo: where each workspace lives, its last activity, and the failed streaks that set its health. */
function demoLedgers(now: number): WorkspaceLedgerFacts[] {
  const plain = (name: string, places: WorkspaceLedgerFacts["places"], lastAgo: number, rituals: RitualRuns[] = [], extra: Partial<WorkspaceLedgerFacts> = {}): WorkspaceLedgerFacts => ({ name, lastActivity: ago(now, lastAgo), rituals, places, treeConflicts: 0, cannotStart: [], ...extra });
  // The rituals of demo-shop and atlas-docs ran as their status runs say: the djinn rows and the Running now list agree.
  const statusRuns = (name: string): RitualRuns[] => {
    const one = demoStatus(now).projects.find((candidate) => candidate.name === name);
    return (one?.rituals ?? []).flatMap((row) => {
      const newest = one?.runs.find((candidate) => candidate.item === `ritual/${row.slug}`);
      return newest === undefined ? [] : [demoRuns(row.slug, { run: newest.run, outcome: newest.phase === "closed" ? newest.outcome : newest.phase, at: newest.startedAt }, newest.outcome === "failed" ? 1 : 0)];
    });
  };
  return [
    plain("demo-shop", here("checkout", ["host-b", "copy"], ["host-c", "copy"]), 6 * MINUTE, statusRuns("demo-shop")),
    plain("atlas-docs", here("checkout", ["host-c", "copy"]), 3 * MINUTE, [...statusRuns("atlas-docs").filter((row) => row.slug !== "release-notes"), demoRuns("release-notes", { run: "01DEMOATLAS0000000000000001", outcome: "complete", at: ago(now, 9 * 60 * MINUTE) })]),
    plain("field-notes", here("checkout"), 5 * 60 * MINUTE, [demoRuns("notes-index", { run: "01DEMONOTES0000000000000001", outcome: "complete", at: ago(now, 5 * 60 * MINUTE) })]),
    plain("mail-relay", here("checkout", ["host-c", "copy"]), 40 * MINUTE, [demoRuns("bounce-scan", { run: "01DEMOMAIL00000000000000002", outcome: "failed", at: ago(now, 40 * MINUTE) }, 2), demoRuns("dns-check", { run: "01DEMOMAIL00000000000000003", outcome: "complete", at: ago(now, 2 * 60 * MINUTE) })]),
    plain("ledger-tools", here("checkout"), 2 * 60 * MINUTE, [demoRuns("import-check", { run: "01DEMOLEDGER000000000000001", outcome: "failed", at: ago(now, 2 * 60 * MINUTE) }, 1)], { treeConflicts: 1 }),
    plain("infra-notes", here("copy", ["host-b", "checkout"]), 3 * 60 * MINUTE, [demoRuns("cert-scan", { run: "01DEMOINFRA0000000000000001", outcome: "complete", at: ago(now, 3 * 60 * MINUTE) })]),
    plain("status-page", here("copy", ["host-c", "checkout"]), 30 * MINUTE, [demoRuns("probe-review", { run: "01DEMOSTATUS000000000000001", outcome: "complete", at: ago(now, 30 * MINUTE) })]),
    plain("old-site", here("checkout"), 40 * DAY),
    plain("archive-2025", here("copy", ["host-b", "checkout"]), 90 * DAY),
  ];
}

/** The fleet view of the demo: nine workspaces of every health on three hosts, and one workspace the mirror could not pull. */
export function demoWorkspaces(now: number): FleetWorkspaces {
  const status = demoStatus(now);
  return buildWorkspaces({
    self: "demo",
    now,
    today: status.today,
    generatedAt: status.generatedAt,
    projects: status.projects,
    ledgers: demoLedgers(now),
    litCandles: demoCandles(now).filter((row) => row.status === "lit"),
    hosts: ["demo", "host-b", "host-c"],
    mirrorFailures: [{ project: "big-media", error: "bucket answered 403 for the project prefix", at: ago(now, 3 * 60 * MINUTE) }],
  });
}

// --- demo writes (0.104.0) ---------------------------------------------------------------

/** How long a demo start stays `starting`. */
export const DEMO_START_MS = 45_000;
/** How long a demo write takes to answer, so the busy button and the wait line can be seen. */
export const DEMO_REPLY_MS = 1_000;
const DEMO_HOST = "demo";

/** The in-memory pending starts of the demo: `starting` for DEMO_START_MS, then `started`. */
export interface DemoStarts {
  ask(kind: PendingKind, projectName: string, item: string, parent?: string): PendingStart;
  list(projectName: string | null): PendingStart[];
  poll(ids: readonly string[]): PendingPollEntry[];
}

/** Ids and run ids come from a counter, so the demo is the same on each run. `clock` is injectable for tests. */
export function createDemoStarts(clock: () => number = Date.now): DemoStarts {
  let counter = 0;
  const asked: Array<{ start: PendingStart; at: number }> = [];
  const resolve = (entry: { start: PendingStart; at: number }): PendingStart => {
    if (clock() - entry.at < DEMO_START_MS) return entry.start;
    const started: PendingStart = { ...entry.start, state: "started" };
    if (entry.start.kind !== "vigil-check") started.run = entry.start.parent !== undefined && entry.start.kind === "resume" ? entry.start.parent : `01DEMORUN${entry.start.id.slice(-17)}`;
    return started;
  };
  return {
    ask(kind, projectName, item, parent) {
      counter += 1;
      const at = clock();
      const start: PendingStart = { id: `01DEMOSTART${String(counter).padStart(15, "0")}`, at: new Date(at).toISOString(), who: "web:demo", from: "web", kind, project: projectName, host: DEMO_HOST, state: "starting" };
      if (kind === "vigil-check") start.vigil = item;
      else start.ritual = item;
      if (parent !== undefined) start.parent = parent;
      asked.push({ start, at });
      return start;
    },
    list: (projectName) => asked.filter((entry) => projectName === null || entry.start.project === projectName).map(resolve).toReversed(),
    poll: (ids) =>
      ids.map((id): PendingPollEntry => {
        const entry = asked.find((one) => one.start.id === id);
        if (entry === undefined) return { id, state: "unknown" };
        const start = resolve(entry);
        const out: PendingPollEntry = { id, state: start.state, host: start.host, at: start.at, kind: start.kind, project: start.project, item: start.vigil ?? start.ritual ?? "" };
        if (start.run !== undefined) out.run = start.run;
        return out;
      }),
  };
}

/** The ritual a demo run belongs to, when the demo status still holds the run; else the project's first ritual. */
function ritualOfRun(projectName: string, runId: string): string {
  const status = demoStatus().projects.find((one) => one.name === projectName);
  const item = status?.runs.find((one) => one.run === runId)?.item;
  if (item !== undefined && item.startsWith("ritual/")) return item.slice("ritual/".length);
  return status?.rituals[0]?.slug ?? "demo-ritual";
}

function isRecord(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string" && value !== "";
}

/** The paths the demo answers instead of the real writers. */
export const DEMO_WRITE_PATHS: ReadonlySet<string> = new Set(["/api/vigil/check", "/api/run/ack", "/api/run/ack-earlier", "/api/run/answer", "/api/run/follow-up", "/api/finding/close", "/api/finding/reopen", "/api/candle/answer", "/api/candle/accept", "/api/key/set", "/api/key/check", "/api/key/remove", "/api/key/budget", "/api/key/unblock", "/api/login/set", "/api/login/unset"]);

/** One demo answer: the HTTP status and the JSON body. */
export interface DemoReply {
  status: number;
  body: { [key: string]: JsonValue };
}

function pendingReply(status: number, start: PendingStart): DemoReply {
  return { status, body: { ok: true, pending: true, host: start.host, id: start.id, at: start.at, message: pendingMessage(start.host) } };
}

/** The sentence the demo gives for a follow-up it refuses: a candle of atlas-docs has no ritual host that is ready. */
export const DEMO_FOLLOW_UP_REFUSAL = "the follow-up did not start: demo has no ready host for the ritual of this candle";

/** A candle follow-up: atlas-docs refuses it, so the refusal line can be seen; any other project starts it (pending, then started after 45 s). */
function candleFollowUp(projectName: string, key: string, starts: DemoStarts): DemoReply {
  if (projectName === "atlas-docs") return { status: 409, body: { ok: false, error: DEMO_FOLLOW_UP_REFUSAL } };
  const row = demoCandles(Date.now()).find((one) => one.project === projectName && one.key === key);
  return pendingReply(202, starts.ask("follow-up", projectName, row?.ritual ?? "site-report", row?.run));
}

/** The demo answers a key write with the sentence the real one gives, without touching a key file: nothing is stored. */
function demoKeyReply(path: string, body: { readonly [key: string]: JsonValue }): DemoReply {
  const verb = path.slice("/api/key/".length);
  const provider = isText(body.provider) ? body.provider : "anthropic";
  if (verb === "set") return { status: 200, body: { ok: true, message: `The ${provider} key is stored for all workspaces. The check: accepted, credit unknown. HTTP 200.`, state: "accepted", notes: [] } };
  if (verb === "check") return { status: 200, body: { ok: true, message: `The ${provider} key: accepted, credit unknown. HTTP 200.`, state: "accepted", notes: [] } };
  if (verb === "remove") return { status: 200, body: { ok: true, message: `The ${provider} key is removed from this machine.`, notes: [] } };
  if (verb === "budget") return { status: 200, body: { ok: true, message: `The ${provider} key has a new budget.`, notes: [] } };
  return { status: 200, body: { ok: true, message: `The ${provider} key is unblocked.`, notes: [] } };
}

/** The demo answers a login default write with the sentence the real one gives, without writing a line. */
function demoLoginReply(path: string, body: { readonly [key: string]: JsonValue }): DemoReply {
  const where = isText(body.workspace) ? `the workspace ${body.workspace}` : "all workspaces";
  if (path === "/api/login/unset") return { status: 200, body: { ok: true, message: `The login default for ${where} is unset.` } };
  const order = Array.isArray(body.order) ? body.order.filter((entry) => isText(entry)).join(", ") : "";
  return { status: 200, body: { ok: true, message: `Runs in ${where} now take the login order ${order === "" ? "plan" : order}.` } };
}

/**
 * The reply the demo gives to one write POST (the caller waits DEMO_REPLY_MS first). A vigil check, a follow-up,
 * "Send and run now" and "Answer and resume" answer `pending` and record a `starting` entry; the rest answer ok.
 */
export function demoWrite(path: string, bodyText: string, starts: DemoStarts): DemoReply {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400, body: { ok: false, error: "not valid JSON" } };
  }
  const body = isRecord(parsed) ? parsed : {};
  const projectName = isText(body.project) ? body.project : "demo-shop";
  const runId = isText(body.run) ? body.run : "";
  if (path === "/api/candle/answer" && body.followUp === true) return candleFollowUp(projectName, isText(body.key) ? body.key : "", starts);
  if (path === "/api/vigil/check") return pendingReply(202, starts.ask("vigil-check", projectName, isText(body.slug) ? body.slug : "demo-vigil"));
  if (path === "/api/run/follow-up") return pendingReply(202, starts.ask("follow-up", projectName, ritualOfRun(projectName, runId), runId));
  if (path === "/api/run/answer") return pendingReply(200, starts.ask("resume", projectName, ritualOfRun(projectName, runId), runId));
  if (path === "/api/run/ack" && body.runNow === true) return pendingReply(200, starts.ask("run-now", projectName, ritualOfRun(projectName, runId), runId));
  if (path.startsWith("/api/key/")) return demoKeyReply(path, body);
  if (path.startsWith("/api/login/")) return demoLoginReply(path, body);
  if (path === "/api/run/ack-earlier") return { status: 200, body: { ok: true, count: Array.isArray(body.runs) ? body.runs.length : 0 } };
  return { status: 200, body: { ok: true } };
}

/** The real context with the demo status; run and ritual detail pages answer 404, and only M12 of demo-shop has a detail page. */
/** The demo workspace as the status has it: `demoStatus` restarts the run ids, so a page finds the run the list showed. */
function demoShop(): ProjectStatus {
  const shop = demoStatus().projects.find((entry) => entry.name === "demo-shop");
  if (shop === undefined) throw new Error("the demo has no demo-shop workspace");
  return shop;
}

/** The page of one run of the demo workspace, for the runs the demo lists: the facts and the cost, no report (0.146.0). */
function demoRunDetail(name: string, id: string): RunDetail | null {
  const found = demoShop().runs.find((row) => row.run === id);
  if (name !== "demo-shop" || found === undefined) return null;
  const [itemKind = "ritual", itemSlug = ""] = found.item.split("/");
  return { project: name, row: found, itemKind, itemSlug, findings: null, result: null, followUpOf: found.followUpOf, followUps: [], origin: { kind: "schedule", who: found.who }, readBy: [], children: [], skillHash: null };
}

/** The page of one ritual of the demo workspace: its runs, with the costs of the runs, and a plain policy (0.146.0). */
function demoRitualDetail(name: string, slug: string): RitualDetail | null {
  const shop = demoShop();
  const row = shop.rituals.find((entry) => entry.slug === slug);
  if (name !== "demo-shop" || row === undefined) return null;
  const policy = { mode: row.mode, may: [], hold: [], onHold: "stop" as const, followUpMay: [], followUp: "headless" as const, notes: null, model: null, maxTurns: null, profile: null };
  return { project: name, row, anchor: "due", policy, body: [], runs: shop.runs.filter((entry) => entry.item === `ritual/${slug}`), handoff: null };
}

export function demoContext(base: WebContext, starts: DemoStarts = createDemoStarts()): WebContext {
  return {
    ...base,
    // The dev server answers the demo's POSTs with a stub, so the demo shows the write buttons to every viewer.
    canWrite: true,
    status: () => demoStatus(),
    inbox: () => inboxOfStatus(demoStatus(), demoCandles(Date.now())),
    ritual: (name, slug) => demoRitualDetail(name, slug),
    vigil: () => null,
    run: (name, id) => demoRunDetail(name, id),
    milestone: (name, milestone) => (name === "demo-shop" && milestone.toUpperCase() === "M12" ? demoMilestone(Date.now()) : null),
    system: () => demoSystem(Date.now()),
    backups: () => demoBackups(Date.now()),
    findings: () => Promise.resolve(demoFindings(Date.now())),
    candles: () => Promise.resolve(demoCandles(Date.now())),
    candle: (name, key) => demoCandleDetail(Date.now(), name, key),
    emailSetUp: () => false,
    emailProblem: () => null,
    activity: () => [],
    pending: (name) => starts.list(name),
    followUp: () => Promise.resolve({ ready: false, host: "demo", reason: "the demo has no runs" }),
    peers: () => Promise.resolve(demoPeers(Date.now())),
    fleet: () => demoFleet(Date.now()),
    workspaces: () => demoWorkspaces(Date.now()),
    keys: () => demoKeys(Date.now()),
    login: () => demoLogin(Date.now()),
  };
}
