/**
 * The committed web app build (web/build/server/index.js): every page
 * renders through the WebHandler with a fake WebContext built from
 * literals, every inline script carries the nonce, store text stays text,
 * unknown items answer 404 and the 0.9 run URL redirects. The handler must
 * load under Node and Bun, so run this file under both:
 *   node --no-warnings --test test/web-app.test.ts
 *   bun test test/web-app.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ActivityEntry, Acknowledgement, BackupsStatus, FleetView, HostLive, PeerHost, FindingRow, CandleDetail, CandleRow, FollowUpReadiness, HostStatus, KeysStatus, MilestoneDetail, PendingPollEntry, PendingStart, ProjectStatus, RitualDetail, RitualRow, RunDetail, RunResult, ResultQuestion, RunOrigin, RunResultSummary, RunRow, SystemStatus, VigilDetail, VigilRow, WebContext, WebHandler, WorkspaceIcon } from "../src/web/api.ts";
import { inboxOfStatus } from "../web/server/status-inbox.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-web-app-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");

const built: { default: WebHandler } = await import("../web/build/server/index.js");
const { buildWorkspaces } = await import("../src/web/workspaces.ts");
const handler = built.default;

const NONCE = "bm9uY2Utb2YtdGhlLXRlc3Q=";
const DONE = "01KAAAAAAAAAAAAAAAAAAAAAAA";
const HELD = "01KBBBBBBBBBBBBBBBBBBBBBBB";
const FAILED = "01KCCCCCCCCCCCCCCCCCCCCCCC";
const EVIL = "<script>alert(1)</script>";

function runRow(run: string, phase: RunRow["phase"], outcome: string | null): RunRow {
  return {
    run,
    item: "ritual/daily-report",
    phase,
    outcome,
    startedAt: "2026-09-28T08:00:00.000Z",
    endedAt: phase === "closed" ? "2026-09-28T08:04:30.000Z" : null,
    who: "timer",
    questions: phase === "held" ? [`may I push ${EVIL}?`, "which branch?"] : [],
    findingsSha: phase === "closed" ? "abc" : null,
    result: null,
    acknowledged: null,
    followUpOf: null,
    startedBy: "timer",
    ackKind: null,
    cost: null,
    login: null,
    key: null,
    failure: null,
  };
}

const RUNS: RunRow[] = [runRow(HELD, "held", null), runRow(FAILED, "closed", "failed"), runRow(DONE, "closed", "complete")];

const SOAK_FAILURE = { index: 1, text: `the page ${EVIL} loads`, exit: 1, outcome: "fail", at: "2026-09-28T04:31:00.000Z", failKind: "broken" } as const;

const SOAK: VigilRow = { slug: "soak", title: "Guard soak", state: "open", verdict: null, flagged: true, lastOutcome: "failed", due: "2026-10-01", until: null, lastFailure: SOAK_FAILURE, failKind: "broken", paused: false, pausedUntil: null };

const STATUS: HostStatus = {
  host: "testhost",
  version: "9.9.9",
  generatedAt: "2026-09-28T09:00:00.000Z",
  today: "2026-09-28",
  utcOffset: 120,
  profiles: [{ name: "careful", harness: "claude", model: "opus", effort: "high", permissions: "gated", surface: "headless" }],
  projects: [
    {
      name: "demo",
      icon: null,
      checkout: "/home/test/demo",
      maxMode: "report",
      lastSync: "2026-09-28T08:55:00.000Z",
      rituals: [
        {
          slug: "daily-report",
          title: `Daily ${EVIL} report`,
          lifecycle: "active",
          mode: "report",
          cadence: "1d",
          nextDue: "2026-09-27",
          isDue: false,
          overdueDays: 1,
          skill: "daily-report",
          profile: "careful",
          lastCompleted: "2026-09-26",
          heldRun: HELD,
          openRun: null,
          failedToday: null,
          host: null,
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
        },
      ],
      runs: RUNS,
      vigils: [SOAK],
      milestones: [
        {
          source: "legacy",
          id: "M7",
          label: "M7",
          slug: "cart",
          title: `Cart ${EVIL} survives`,
          started: "2026-09-01",
          target: "2026-09-10",
          status: "In Progress",
          done: 7,
          total: 10,
          specs: [
            { source: "legacy", slug: "m7-01-keep", label: "M7/01", number: 1, title: "Keep items", status: "Complete", done: 6, total: 6, verified: false, verifiedAt: null, dependsOn: [] },
            { source: "legacy", slug: "m7-02-tax", label: "M7/02", number: 2, title: "Tax rules", status: "Waiting", done: 1, total: 4, verified: false, verifiedAt: null, dependsOn: ["m7-01-keep"] },
          ],
        },
      ],
      milestonesArchived: 3,
      findings: { needsYou: 2, open: 3 },
      candles: { lit: 0 },
      error: null,
    },
  ],
  hosts: [
    { host: "testhost", self: true, backup: { state: "ok", lastOkAt: "2026-09-28T06:00:00.000Z", ageMs: 3 * 3600_000, name: "darius-testhost-20260928T060000Z.tar.gz", error: null, reason: null, bucket: "s3.example.com/backups" } },
    { host: "other-host", self: false, backup: null },
  ],
  keys: [],
};

/** The keys of the fake store: one accepted key here for all workspaces, and one on host-b for a workspace. Placeholders, no real key. */
const KEYS: KeysStatus = {
  host: "testhost",
  providers: [
    { id: "anthropic", label: "Anthropic" },
    { id: "openai", label: "OpenAI" },
  ],
  workspaces: ["demo"],
  keys: [
    { host: "testhost", self: true, provider: "anthropic", providerLabel: "Anthropic", workspace: null, label: "team", fingerprint: "a1b2c3d4e5f6", state: "accepted", words: "accepted, credit unknown", checkedAt: "2026-09-28T08:00:00.000Z", blockedUntil: null, budget: { monthlyUsd: 200, resetDay: 1, spendUsd: 40, nextReset: "2026-10-01T00:00:00.000Z" } },
    { host: "host-b", self: false, provider: "openai", providerLabel: "OpenAI", workspace: "demo", label: "", fingerprint: "0f9e8d7c6b5a", state: "accepted", words: "accepted", checkedAt: "2026-09-28T07:00:00.000Z", blockedUntil: null, budget: null },
  ],
  unreadable: null,
  budgetWarn: 0.8,
};

function finding(key: string, extra: Partial<FindingRow>): FindingRow {
  return {
    project: "demo",
    ritual: "daily-report",
    key,
    auto: false,
    title: `Finding ${key}`,
    severity: "medium",
    state: "open",
    firstSeen: { run: DONE, at: "2026-09-26T08:00:00.000Z" },
    lastSeen: { run: DONE, at: "2026-09-28T08:00:00.000Z" },
    runs: 2,
    history: [
      { run: DONE, at: "2026-09-26T08:00:00.000Z", state: "open", severity: "medium", kind: "report" },
      { run: HELD, at: "2026-09-28T08:00:00.000Z", state: "open", severity: "medium", kind: "report" },
    ],
    stale: false,
    reopened: false,
    status: "open",
    ...extra,
  };
}

const FINDINGS: FindingRow[] = [
  finding("link-12", { title: `Broken ${EVIL} link`, severity: "high", state: "needs-code", status: "needs-you", group: "site-a", target: "page 12", detail: `Seen twice ${EVIL}`,
    reopened: true,
    history: [
      { run: DONE, at: "2026-09-26T08:00:00.000Z", state: "open", severity: "medium", kind: "report" },
      { run: "", at: "2026-09-27T08:00:00.000Z", state: "open", severity: "medium", kind: "closed", who: "web:op" },
      { run: HELD, at: "2026-09-28T08:00:00.000Z", state: "needs-code", severity: "high", kind: "report" },
      { run: HELD, at: "2026-09-28T08:00:00.000Z", state: "needs-code", severity: "high", kind: "reopened" },
    ],
  }),
  finding("tax-1", { title: "Tax rate missing", severity: "critical", state: "needs-decision", status: "needs-you" }),
  finding("banner-3", { title: "Old banner", severity: "medium" }),
  finding("feed-9", { title: "Old feed", severity: "low", stale: true }),
  finding("shut-1", {
    title: "Shut thing",
    status: "closed",
    closed: { at: "2026-09-27T08:00:00.000Z", who: "web:op", note: "known", severity: "medium" },
    history: [
      { run: DONE, at: "2026-09-26T08:00:00.000Z", state: "open", severity: "medium", kind: "report" },
      { run: "", at: "2026-09-27T08:00:00.000Z", state: "open", severity: "medium", kind: "closed", who: "web:op", note: "known" },
      { run: HELD, at: "2026-09-28T08:00:00.000Z", state: "open", severity: "medium", kind: "report" },
    ],
  }),
  finding("done-1", { title: "Done thing", state: "fixed", status: "fixed" }),
];

const RITUAL: RitualDetail = {
  project: "demo",
  row: STATUS.projects[0]!.rituals[0]!,
  anchor: "due",
  policy: { mode: "report", may: ["git fetch"], hold: ["git push"], onHold: "stop", followUpMay: [], followUp: "attended", notes: "Be brief.", model: null, maxTurns: 40, profile: "careful" },
  body: [
    { kind: "heading", level: 1, content: [{ kind: "text", text: "Steps" }] },
    { kind: "list", ordered: true, start: 1, items: [[{ kind: "text", text: "Read the log" }], [{ kind: "code", text: "darius due" }]] },
  ],
  runs: RUNS,
  handoff: null,
};

const MILESTONE_ROW = STATUS.projects[0]!.milestones[0]!;

const MILESTONE: MilestoneDetail = {
  project: "demo",
  row: MILESTONE_ROW,
  dir: "M7-cart",
  readme: {
    path: "00-README.md",
    size: 120,
    modifiedAt: "2026-09-20T08:00:00.000Z",
    lines: 5,
    body: [
      { kind: "heading", level: 1, content: [{ kind: "text", text: "The cart" }] },
      { kind: "paragraph", lines: [[{ kind: "text", text: `Readme ${EVIL} goal` }]] },
    ],
    omitted: null,
  },
  specs: [
    {
      row: MILESTONE_ROW.specs[0]!,
      file: {
        path: "01-keep.md",
        size: 80,
        modifiedAt: "2026-09-21T08:00:00.000Z",
        lines: 6,
        body: [{ kind: "list", ordered: false, start: 1, items: [[{ kind: "text", text: "Keep the cart id" }], [{ kind: "text", text: "Reload test" }]], checks: ["done", "open"] }],
        omitted: null,
      },
    },
    {
      row: MILESTONE_ROW.specs[1]!,
      file: { path: "02-tax.md", size: 9000, modifiedAt: "2026-09-22T08:00:00.000Z", lines: 300, body: [{ kind: "paragraph", lines: [[{ kind: "text", text: "Tax spec text" }]] }], omitted: null },
    },
  ],
  others: [{ path: "art/sketch.png", size: 48213, modifiedAt: "2026-09-19T08:00:00.000Z", lines: 0, body: null, omitted: "binary" }],
  worklogs: [
    {
      path: "M7-cart.md",
      size: 2048,
      modifiedAt: "2026-09-27T08:00:00.000Z",
      lines: 4,
      body: [{ kind: "paragraph", lines: [[{ kind: "text", text: "Worklog stub text" }]] }],
      omitted: null,
      link: "name",
      distilledAt: "2026-09-25T08:00:00Z",
    },
  ],
};

function runDetail(row: RunRow, result: RunResult | null = null): RunDetail {
  return {
    project: "demo",
    result,
    row,
    itemKind: "ritual",
    itemSlug: "daily-report",
    findings:
      row.findingsSha === null
        ? null
        : [
            { kind: "heading", level: 2, content: [{ kind: "text", text: "Findings heading" }] },
            { kind: "paragraph", lines: [[{ kind: "text", text: `store text ${EVIL} & more` }, { kind: "bold", text: "bold" }]] },
            { kind: "table", head: [[{ kind: "text", text: "Site" }], [{ kind: "text", text: "Visits" }]], rows: [[[{ kind: "text", text: "site-a" }], [{ kind: "text", text: "2281" }]]] },
            { kind: "list", ordered: true, start: 3, items: [[{ kind: "text", text: "third" }]] },
            { kind: "code", text: "echo </pre><script>x</script>" },
          ],
    followUpOf: null,
    followUps: [],
    origin: { kind: "schedule", who: "timer" },
    readBy: [],
    children: [],
    skillHash: null,
  };
}

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

const SYSTEM: SystemStatus = {
  host: "testhost",
  version: "9.9.9",
  runtime: "bun 1.3.0",
  platform: "linux x64",
  generatedAt: "2026-09-28T09:00:00.000Z",
  uptimeSeconds: 90_000,
  load: [0.5, 0.4, 0.3],
  memory: { totalBytes: 8 * 1024 ** 3, freeBytes: 3 * 1024 ** 3 },
  disks: [{ label: "store", path: "/home/test/.local/share/darius", freeBytes: 100 * 1024 ** 3, totalBytes: 200 * 1024 ** 3 }],
  store: { path: "/home/test/.local/share/darius", bytes: 5 * 1024 ** 2, files: 90, projects: 1, rituals: 1, vigils: 1, profiles: 1, runs: 3, milestones: 1, specs: 2 },
  hosts: [
    { host: "testhost", self: true, lastSeen: "2026-09-28T08:59:00.000Z", chunks: 4, projects: ["demo"], backup: { state: "ok", lastOkAt: "2026-09-28T06:00:00.000Z", ageMs: 3 * 3600_000, name: "darius-testhost-20260928T060000Z.tar.gz", error: null, reason: null, bucket: "s3.example.com/backups" } },
    { host: "other-host", self: false, lastSeen: null, chunks: 0, projects: [], backup: { state: "stale", lastOkAt: "2026-09-25T06:00:00.000Z", ageMs: 75 * 3600_000, name: null, error: null, reason: "no upload for 75 h", bucket: null } },
    { host: "third-host", self: false, lastSeen: null, chunks: 0, projects: [], backup: null },
  ],
  projects: [{ project: "demo", lastSync: "2026-09-28T08:55:00.000Z", rituals: 1, vigils: 1, profiles: 1, runs: 3, bytes: 1024 ** 2 }],
  syncRemote: { endpoint: "https://sync.example.com", bucket: "sync-bucket" },
  backupBucketsDiffer: false,
};

const BACKUPS: BackupsStatus = {
  generatedAt: "2026-09-28T09:00:00.000Z",
  host: "testhost",
  settings: {
    enabled: { value: true, source: "file" },
    dir: { value: "~/backups", source: "default" },
    keep: { value: 7, source: "default" },
    keepRemote: { value: 14, source: "default" },
    remotePrune: { value: true, source: "default" },
    endpoint: { value: "https://s3.example.com", source: "env" },
    bucket: { value: "darius-backups", source: "file" },
    region: { value: "us-east-1", source: "default" },
    prefix: { value: "", source: "default" },
    pathStyle: { value: true, source: "default" },
    allowHttp: { value: false, source: "default" },
    sse: { value: false, source: "default" },
    pingUrl: { value: "https://hc.example.com/...", source: "file" },
  },
  problems: [`the folder is not writable ${EVIL}`],
  credentials: "file",
  remoteConfigured: true,
  running: null,
  last: { at: "2026-09-28T07:00:00.000Z", ok: true, name: "darius-testhost-20260928T070000Z.tar.gz", error: null },
  remote: { at: "2026-09-28T07:00:10.000Z", ok: true, error: null, count: 2 },
  check: null,
  snapshots: [
    { name: "darius-testhost-20260928T070000Z.tar.gz", at: "2026-09-28T07:00:00.000Z", bytes: 52_428_800, files: 90, sha256: "ab".repeat(32), local: true, remote: true },
    { name: "darius-testhost-20260927T070000Z.tar.gz", at: "2026-09-27T07:00:00.000Z", bytes: 1024, files: null, sha256: null, local: false, remote: true },
  ],
  localBytes: 52_428_800,
  storePath: "/home/test/.local/share/darius",
  envFile: "/home/test/.config/darius/web.env",
};

const OUTPUT = `curl: (22) the page said <b>bold</b> & "more"\n<script>alert(1)</script>`;

const VIGIL: VigilDetail = {
  project: "demo",
  row: SOAK,
  closedReason: null,
  pausedReason: null,
  failure: { ...SOAK_FAILURE, command: `curl -sf http://localhost/${EVIL}`, expected: "exit 0", source: "evidence", host: "host-a", outputTail: OUTPUT },
  sweeps: [
    { at: "2026-09-28T04:31:00.000Z", who: "timer", outcome: "failed", failKind: "broken", reason: null, checks: [{ index: 1, outcome: "fail", exit: 1 }] },
    { at: "2026-09-27T04:31:00.000Z", who: "timer", outcome: "held", failKind: null, reason: null, checks: [{ index: 1, outcome: "pass", exit: 0 }] },
  ],
  body: [{ kind: "paragraph", lines: [[{ kind: "text", text: `Check the page ${EVIL}` }]] }],
  activity: [
    { at: "2026-09-28T04:31:00.000Z", who: "timer", actor: "timer", kind: "vigil-swept", item: { type: "vigil", id: "soak", title: "Guard soak" }, text: "Checked by timer: failed", links: { vigil: "soak" }, tone: "bad" },
    { at: "2026-09-27T10:00:00.000Z", who: "web:robin", actor: "web", kind: "vigil-paused", item: { type: "vigil", id: "soak", title: "Guard soak" }, text: `Paused by web:robin until 2026-10-20: ${EVIL}`, links: { vigil: "soak" }, tone: "wait" },
  ],
  pending: null,
};

/** The events of the DONE run as the activity model gives them (newest first). */
const DONE_TRAIL: ActivityEntry[] = [
  { at: "2026-09-28T08:04:30.000Z", who: "claude:x", actor: "cli", kind: "run-completed", item: { type: "run", id: DONE, title: "Daily report" }, run: DONE, text: "Run completed", links: { ritual: "daily-report", run: DONE }, tone: "ok" },
  { at: "2026-09-28T08:00:00.000Z", who: "timer", actor: "timer", kind: "run-started", item: { type: "run", id: DONE, title: "Daily report" }, run: DONE, text: "Run started by timer", links: { ritual: "daily-report", run: DONE }, tone: "run" },
];

/** A candle of the fake host: every text that comes from outside holds markup, which must stay text. */
function candleRow(key: string, extra: Partial<CandleRow> = {}): CandleRow {
  return {
    project: "demo",
    key,
    title: `Title of ${key}`,
    severity: "high",
    status: "lit",
    source: "ci:nightly",
    firstSeen: { at: "2026-09-27T08:00:00.000Z", line: "01LINEFIRST" },
    lastSeen: { at: "2026-09-28T08:00:00.000Z", line: "01LINELAST" },
    reports: 3,
    stillReported: false,
    history: [{ at: "2026-09-27T08:00:00.000Z", kind: "lit", severity: "high", line: "01LINEFIRST" }],
    ...extra,
  };
}

const CANDLES: CandleRow[] = [
  candleRow(`tls ${EVIL}`, { title: `Certificate ${EVIL} expires`, target: `shop ${EVIL}`, source: "ritual:daily-report", ritual: "daily-report", run: DONE, bodySha: "body", deliver: ["push", "email"] }),
  candleRow("vigil:soak", { title: "Guard soak", severity: "medium", source: "vigil:soak", reports: 1 }),
  candleRow("nightly-audit", { title: "Nightly audit found a leak", severity: "critical", reports: 9 }),
  candleRow("answered-one", { status: "answered", stillReported: true, answered: { at: "2026-09-28T07:00:00.000Z", who: "web:op", note: `fix ${EVIL}`, severity: "high" } }),
  candleRow("accepted-one", { status: "accepted", severity: "low", accepted: { at: "2026-09-28T07:00:00.000Z", who: "web:op", severity: "low", note: "known" } }),
  candleRow("out-one", { status: "out", severity: "info" }),
];

/** A lit candle with a decision. It is not in the list, so the counts of the list tests stay; its page is served by `candleDetailOf`. */
const DECIDED: CandleRow = candleRow("decided", {
  title: "Dash in titles",
  source: "ritual:daily-report",
  ritual: "daily-report",
  run: DONE,
  detail: `Sample: article 12 ${EVIL}`,
  decision: {
    what: `3 of 40 titles show a dash ${EVIL}`,
    impact: "not known",
    done: "Held the digest.",
    options: [
      { choice: "Publish", effect: "Goes out as it is." },
      { choice: `Hold ${EVIL}`, effect: "Waits for a fix." },
    ],
    recommend: "Hold, because the feed is wrong.",
  },
});

const CANDLE_BODY = `The report says **bad** ${EVIL}`;

/** The detail of a fake candle: the row, its body parsed to one paragraph, and its delivery. */
function candleDetailOf(project: string, key: string): CandleDetail | null {
  const row = project === "demo" ? [...CANDLES, DECIDED].find((candidate) => candidate.key === key) : undefined;
  if (row === undefined) return null;
  const hasBody = row.bodySha !== undefined;
  return {
    row,
    body: hasBody ? CANDLE_BODY : null,
    blocks: hasBody ? [{ kind: "paragraph", lines: [[{ kind: "text", text: "The report says " }, { kind: "bold", text: "bad" }, { kind: "text", text: ` ${EVIL}` }]] }] : null,
    delivery: row.deliver === undefined ? [] : [{ channel: "push", state: "sent", host: "host-a", at: "2026-09-28T08:00:05.000Z", tries: 0 }, { channel: "email", state: "failed", host: "host-b", at: "2026-09-28T08:00:06.000Z", tries: 1, reason: "not set up on host" }],
  };
}

const PEER_LIVE: HostLive = {
  host: "testhost",
  version: "9.9.9",
  runtime: "bun",
  runtimeVersion: "1.3.0",
  serveStartedAt: "2026-09-28T07:00:00.000Z",
  now: "2026-09-28T09:00:00.000Z",
  uptimeSeconds: 86_400,
  load: [0.5, 0.4, 0.3],
  openRuns: [{ run: HELD, project: "demo", item: "ritual/daily-report", phase: "held", startedAt: "2026-09-28T08:00:00.000Z" }],
  boxCheck: { outcome: "pass", at: "2026-09-28T06:00:00.000Z", darius: "9.9.9" },
  nextDue: [],
};

const PEERS: PeerHost[] = [
  { host: "testhost", self: true, state: "self", live: PEER_LIVE, lastSeen: "2026-09-28T08:59:00.000Z", version: "9.9.9", reason: null, checkedAt: "2026-09-28T09:00:00.000Z" },
  { host: "host-b", self: false, state: "unreachable", live: null, lastSeen: "2026-09-28T08:50:00.000Z", version: "9.8.0", reason: "connection refused", checkedAt: "2026-09-28T09:00:00.000Z" },
];

const FLEET: FleetView = {
  self: "testhost",
  generatedAt: "2026-09-28T09:00:00.000Z",
  hosts: [
    { host: "testhost", self: true, lastSeen: "2026-09-28T08:59:00.000Z", chunks: 3, projects: ["demo"], backup: null, version: "9.9.9", versions: [{ version: "9.9.9", at: "2026-09-27T10:00:00.000Z" }], boxCheck: { outcome: "pass", at: "2026-09-28T06:00:00.000Z", darius: "9.9.9" }, retired: false },
    { host: "host-b", self: false, lastSeen: "2026-09-28T08:50:00.000Z", chunks: 2, projects: ["demo"], backup: null, version: "9.8.0", versions: [{ version: "9.8.0", at: "2026-09-20T10:00:00.000Z" }], boxCheck: null, retired: false },
    { host: "other-host", self: false, lastSeen: null, chunks: 0, projects: [], backup: null, version: null, versions: [], boxCheck: null, retired: true },
    { host: "third-host", self: false, lastSeen: null, chunks: 0, projects: [], backup: null, version: null, versions: [], boxCheck: null, retired: true },
  ],
  lastRuns: [{ project: "demo", item: "ritual/daily-report", host: "host-b", at: "2026-09-28T08:00:00.000Z", outcome: "complete", run: DONE }],
  lastSweeps: [{ project: "demo", item: "vigil/soak", host: "testhost", at: "2026-09-28T04:31:00.000Z", outcome: "failed" }],
  recentRuns: [],
  openRuns: [{ run: HELD, project: "demo", item: "ritual/daily-report", phase: "held", startedAt: "2026-09-28T08:00:00.000Z", host: "testhost" }],
};

const context: WebContext = {
  viewer: "owner on phone",
  nonce: NONCE,
  status: () => STATUS,
  // The inbox the server would build for the status of the context it is called on, so a test that swaps the status swaps the inbox too.
  inbox() {
    return inboxOfStatus(this.status(), CANDLES);
  },
  ritual: (project, slug) => (project === "demo" && slug === "daily-report" ? RITUAL : null),
  vigil: (project, slug) => (project === "demo" && slug === "soak" ? VIGIL : null),
  run: (project, run) => {
    const row = project === "demo" ? RUNS.find((candidate) => candidate.run === run) : undefined;
    return row === undefined ? null : runDetail(row);
  },
  milestone: (project, milestone) => (project === "demo" && milestone.toUpperCase() === "M7" ? MILESTONE : null),
  system: () => SYSTEM,
  backups: () => BACKUPS,
  findings: () => Promise.resolve(FINDINGS),
  candles: () => Promise.resolve(CANDLES),
  candle: (project, key) => candleDetailOf(project, key),
  emailSetUp: () => true,
  emailProblem: () => null,
  activity: (_project, options) => (options?.run === DONE ? DONE_TRAIL : []),
  pending: () => [],
  followUp: () => Promise.resolve({ ready: false, host: "host-a", reason: "no follow-up in this fake" }),
  peers: () => Promise.resolve(PEERS),
  fleet: () => FLEET,
  // From the status of the context it is called on, so a test that swaps the status swaps the fleet too.
  keys: () => KEYS,
  // 0.147.0: the login state of Settings, Keys.
  login: () => ({ host: "testhost", defaults: { global: null, workspaces: [] }, planLogin: { present: null, plan: null, method: null }, planBlock: null, otherBlocks: [], workspaces: [], sources: ["plan", "key"] }),
  workspaces() {
    const status = this.status();
    return buildWorkspaces({ self: "testhost", now: Date.parse(status.generatedAt), today: status.today, generatedAt: status.generatedAt, projects: status.projects, ledgers: [], litCandles: [], hosts: ["testhost", "host-b"], mirrorFailures: [] });
  },
  canWrite: true,
};

async function get(path: string): Promise<{ status: number; body: string; headers: Headers }> {
  const response = await handler(new Request(`http://darius.test${path}`), context);
  return { status: response.status, body: await response.text(), headers: response.headers };
}

function assertScriptsCarryNonce(body: string, path: string): void {
  const tags = body.match(/<script\b[^>]*>/gu) ?? [];
  assert.ok(tags.length > 0, `${path}: the page hydrates`);
  for (const tag of tags) assert.ok(tag.includes(`nonce="${NONCE}"`), `${path}: ${tag}`);
  assert.equal(/\sstyle="/u.test(body), false, `${path}: no inline style attribute`);
  assert.equal(/(?:src|href)="(?:https?:)?\/\//u.test(body), false, `${path}: no external URL`);
}

const PAGES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["/all", ["1 run to answer", "1 flagged vigil", "Needs you", `darius run answer ${HELD} 1 &quot;your answer&quot; --project demo`, `darius run answer ${HELD} 2`, "Guard soak", "seen by", "owner on phone", "testhost"]],
  ["/findings", ["Findings", "2 findings to decide", "needs you (2)", "open (4)", "all (6)", "Broken &lt;script&gt;alert(1)&lt;/script&gt; link", "Tax rate missing", "Needs code", "reopened", `/w/demo/runs/${DONE}`, "Detail and history", "Close"]],
  ["/findings?view=all", ["Closed by web:op on 27 Sep: known", "Reopen the finding: Shut thing", "27 Sep, closed by web:op: known", "27 Sep, closed by web:op<", "Reopened by the run of 28 Sep, now high"]],
  ["/w/demo/findings", ["Findings", "to decide", "Tax rate missing"]],
  ["/runs", ["Runs", `/w/demo/runs/${DONE}`, `/w/demo/runs/${FAILED}`, "Failed", "Complete"]],
  ["/w/demo/runs?state=failed", [`/w/demo/runs/${FAILED}`]],
  ["/w/demo/runs", ["Runs", `/w/demo/runs/${DONE}`, "All runs in demo, newest first."]],
  ["/w/demo/milestones", ["Milestones", "In progress", "M7", "7 of 10 checks done", "<details", "M7/01", "6 of 6 checks", "M7/02", "Waiting", "depends on M7/01", "target 10 Sep, past", "3 archived", "Cart &lt;script&gt;alert(1)&lt;/script&gt; survives", 'href="/w/demo/milestones/M7"']],
  [
    "/w/demo/milestones/M7",
    [
      "Cart &lt;script&gt;alert(1)&lt;/script&gt; survives",
      "In progress",
      "target 10 Sep, past",
      "7 of 10 checks done",
      ">M7-cart/</code>",
      "README",
      "Readme &lt;script&gt;alert(1)&lt;/script&gt; goal",
      "Specs (2)",
      "M7/01",
      "Keep the cart id",
      "md-box-done",
      'aria-label="Open"',
      "depends on M7/01",
      "Tax spec text",
      "Worklogs (1)",
      "M7-cart.md",
      "2.0 KB",
      "distilled 2026-09-25",
      "Worklog stub text",
      "Other files (1)",
      "art/sketch.png",
      "not text, not shown",
      'href="#worklogs"',
    ],
  ],
  ["/milestones", ["demo", "/w/demo/milestones", "M7/02", "3 archived"]],
  ["/profiles", ["careful", "opus", "headless"]],
  ["/all", ["1 run to answer", "1 flagged vigil", "Needs you", "Guard soak"]],
  ["/w/demo", ["/home/test/demo", "/w/demo/rituals/daily-report", "Latest reports", "Recent runs", "synced"]],
  ["/vigils", ["Vigils", "Coming up", "Guard soak", "step 1 failed, exit 1, 06:31", "/w/demo/vigils/soak"]],
  ["/w/demo/vigils", ["Vigils", "Guard soak", "Check broken"]],
  ["/rituals", ["Rituals", "Coming up", "/w/demo/rituals/daily-report", "Recent runs"]],
  ["/w/demo/rituals", ["Rituals", "/w/demo/rituals/daily-report", "/w/demo/runs"]],
  ["/milestones", ["Milestones"]],
  ["/w/demo/milestones", ["Milestones"]],
  ["/settings", ["Settings", "Appearance"]],
  ["/settings/notifications", ["Settings", "Notifications"]],
  ["/settings/backups", ["Settings", "Backups", "Back up now"]],
  ["/settings/keys", ["Settings", "Keys", "1 key on this machine: 1 accepted.", "Keys on this machine", "team", "a1b2c3d4e5f6", "40.00 of 200 USD, resets on the 1st", "Add or replace a key", "Other machines", "host-b", "/machines/host-b"]],
  ["/settings/about", ["Settings", "About", "testhost"]],
  ["/w/demo/rituals/daily-report", ["Rules", "git fetch", "git push", "Be brief.", "Read the log", "darius due", "History", "report mode"]],
  [`/w/demo/runs/${DONE}`, ["Findings heading", "site-a", "2281", '<ol start="3">', "Run completed", "Run started by timer", "5 min", "Complete"]],
  [`/w/demo/runs/${HELD}`, ["Needs you", "which branch?", `darius run answer ${HELD} 2 &quot;your answer&quot; --project demo`]],
];

test("every page renders with the nonce on each script and store text as text", async () => {
  for (const [path, texts] of PAGES) {
    const page = await get(path);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/u, path);
    for (const text of texts) assert.ok(page.body.includes(text), `${path}: ${text}`);
    assertScriptsCarryNonce(page.body, path);
    assert.equal(page.body.includes(EVIL), false, `${path}: store text never becomes a script`);
  }
  const run = await get(`/w/demo/runs/${DONE}`);
  assert.ok(run.body.includes("store text &lt;script&gt;alert(1)&lt;/script&gt; &amp; more"), "escaped findings");
  const overview = await get("/all");
  assert.ok(overview.body.includes("may I push &lt;script&gt;alert(1)&lt;/script&gt;?"), "escaped question");
});

test("milestone detail: a short spec starts open, a long one folded; worklogs start folded; the Milestones tab is lit", async () => {
  const body = (await get("/w/demo/milestones/m7")).body;
  const folds = [...body.matchAll(/<details class="msd-fold"( id="[^"]*")?( open="")?/gu)].map((match) => [match[1] ?? "", match[2] !== undefined]);
  assert.deepEqual(folds, [[' id="m7-01-keep"', true], [' id="m7-02-tax"', false], ["", false]], "01 (6 lines) open, 02 (300 lines) folded, the worklog folded");
  assert.match(body, /<a [^>]*aria-current="page"[^>]*href="\/w\/demo\/milestones"|<a [^>]*href="\/w\/demo\/milestones"[^>]*aria-current="page"/u, "the Milestones tab of the workspace");
});

interface Crumb {
  text: string;
  href: string | null;
}

/** The steps of the breadcrumb nav of a page: text and link target (null for the current page). */
function crumbsOf(body: string): Crumb[] {
  const nav = /<nav aria-label="Breadcrumb"[^>]*>(.*?)<\/nav>/su.exec(body)?.[1] ?? "";
  assert.match(nav, /^<ol[ >]/u, "an ordered list");
  return [...nav.matchAll(/<li[^>]*>(.*?)<\/li>/gsu)].map((item) => {
    const inner = item[1] ?? "";
    return { text: inner.replaceAll("<!-- -->", "").replaceAll(/<[^>]+>/gu, ""), href: /<a [^>]*href="([^"]*)"/u.exec(inner)?.[1] ?? null };
  });
}

test("the breadcrumb nav: Workspaces, workspace, section, item, with the current page last and not a link", async () => {
  const ritual = await get("/w/demo/rituals/daily-report");
  const ritualTitle = RITUAL.row.title.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  assert.deepEqual(crumbsOf(ritual.body), [
    { text: "Workspaces", href: "/workspaces" },
    { text: "demo", href: "/w/demo" },
    { text: "Rituals", href: "/w/demo/rituals" },
    { text: ritualTitle, href: null },
  ]);
  assert.match(ritual.body, /<span aria-current="page">/u, "the current step says so");

  const run = await get(`/w/demo/runs/${DONE}`);
  const steps = crumbsOf(run.body);
  assert.deepEqual(steps.map((step) => step.href), ["/workspaces", "/w/demo", "/w/demo/rituals", "/w/demo/rituals/daily-report", null], "Workspaces / ws / Rituals / ritual / run, a ritual run is filed under Rituals");
  assert.equal(steps[1]?.text, "demo");
  assert.equal(steps[2]?.text, "Rituals");
  assert.equal(steps[3]?.text, ritualTitle);
  assert.equal(steps[4]?.text, "Findings heading", "the run's own title");

  const held = crumbsOf((await get(`/w/demo/runs/${HELD}`)).body);
  assert.deepEqual(held.map((step) => step.href), ["/workspaces", "/w/demo", "/w/demo/rituals", null], "a run titled by its ritual has no separate ritual step");
  assert.equal(held.at(-1)?.text, ritualTitle);

  assert.deepEqual(crumbsOf((await get("/w/demo/milestones/M7")).body), [
    { text: "Workspaces", href: "/workspaces" },
    { text: "demo", href: "/w/demo" },
    { text: "Milestones", href: "/w/demo/milestones" },
    { text: "M7", href: null },
  ]);

  assert.deepEqual(crumbsOf((await get("/w/demo/runs")).body), [
    { text: "Workspaces", href: "/workspaces" },
    { text: "demo", href: "/w/demo" },
    { text: "Runs", href: null },
  ]);
  assert.deepEqual(crumbsOf((await get("/runs")).body), [
    { text: "Overview", href: "/all" },
    { text: "Runs", href: null },
  ]);
  assert.deepEqual(
    crumbsOf((await get("/w/demo/rituals")).body).map((step) => step.text),
    ["Workspaces", "demo", "Rituals"],
    "a section list starts its trail with Workspaces too (0.141.0)",
  );
});

test("a vigil run is filed under Vigils, and the ritual page shows Next due as a clock time, not raw ISO", async () => {
  const vigilRun = { ...RUNS[2]!, item: "vigil/guard-soak" };
  const vigilContext: WebContext = { ...context, run: (project, run) => (project === "demo" && run === DONE ? runDetail(vigilRun) : context.run(project, run)) };
  const page = await (await handler(new Request(`http://darius.test/w/demo/runs/${DONE}`), vigilContext)).text();
  const steps = crumbsOf(page);
  assert.equal(steps[2]?.text, "Vigils");
  assert.equal(steps[2]?.href, "/w/demo/vigils");
  const repo = { ...RITUAL.row, heldRun: null, args: "--site acme", nextDueAt: "2026-09-29T05:00:00.000Z" };
  const ritual = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), { ...context, ritual: () => ({ ...RITUAL, row: repo }) })).text()).replaceAll("<!-- -->", "");
  assert.ok(ritual.includes("Next due") && /Next due.*?(29 Sep )?07:00/u.test(ritual.replaceAll(/<[^>]+>/gu, "")), "the host clock (UTC+2): a time, with the day when it is not today");
  assert.equal(ritual.replaceAll(/<script.*?<\/script>/gsu, "").replaceAll(/<[^>]+>/gu, "").includes("2026-09-29T05:00:00.000Z"), false, "no raw ISO date in the page text (the hydration data keeps it)");
});

test("the run filter keeps only matching runs", async () => {
  const page = await get("/runs?state=held");
  assert.ok(page.body.includes(`/w/demo/runs/${HELD}`));
  assert.equal(page.body.includes(`/w/demo/runs/${DONE}`), false);
});

test("a late manual ritual sits in the quiet Off group of Coming up, not in Overdue or the late count, and imported runs never show", async () => {
  const project = STATUS.projects[0]!;
  const manual = { ...project.rituals[0]!, slug: "by-hand", title: "Done by hand", mode: "off", skill: null, heldRun: null, overdueDays: 4, nextDue: "2026-09-24" };
  const imported = { ...RUNS[2]!, run: "01KDDDDDDDDDDDDDDDDDDDDDDD", item: "ritual/by-hand", who: "import" };
  const busy: HostStatus = { ...STATUS, projects: [{ ...project, rituals: [...project.rituals, manual], runs: [...project.runs, imported] }] };
  const response = await handler(new Request("http://darius.test/all"), { ...context, status: () => busy });
  const body = await response.text();
  assert.equal(body.includes("<article id=\"done-demo-by-hand"), false, "no card for a manual ritual");
  assert.equal(body.includes(imported.run), false, "no imported run");
  const rituals = (await (await handler(new Request("http://darius.test/rituals"), { ...context, status: () => busy })).text()).replaceAll("<!-- -->", "");
  const coming = comingOf(rituals).replaceAll(/<[^>]+>/gu, "");
  assert.ok(coming.includes("Done by hand") && coming.includes("manual"), "the late manual ritual is still a row of Coming up, marked manual");
  assert.equal(coming.includes("4 days late") || coming.includes("Overdue"), false, "it is not late: it cannot run");
  assert.ok(coming.indexOf("Off") !== -1 && coming.indexOf("Off") < coming.indexOf("Done by hand"), "under the Off label");
  assert.equal(/\blate\b/u.test(calmOf(body)), false, "and the late count of the calm line does not count it");
  const workspacePage = await (await handler(new Request("http://darius.test/w/demo/rituals"), { ...context, status: () => busy })).text();
  assert.ok(workspacePage.replaceAll("<!-- -->", "").includes("Done by hand"), "the workspace section lists it in the same Coming up");
  const runs = await (await handler(new Request("http://darius.test/runs?imported=1"), { ...context, status: () => busy })).text();
  assert.ok(runs.includes(imported.run), "the runs page shows them on request");
});

test("every list page's title starts with the mark of its noun, the same glyph as the tab (0.134.0, 0.145.0)", async () => {
  const { GLYPHS } = await import("../web/app/lib/glyphs.ts");
  const marks = [
    ["/candles", "Candles", "candle"],
    ["/w/demo/candles", "Candles", "candle"],
    ["/vigils", "Vigils", "vigil"],
    ["/w/demo/vigils", "Vigils", "vigil"],
    ["/rituals", "Rituals", "ritual"],
    ["/w/demo/rituals", "Rituals", "ritual"],
    ["/findings", "Findings", "finding"],
    ["/w/demo/findings", "Findings", "finding"],
    ["/milestones", "Milestones", "milestone"],
    ["/w/demo/milestones", "Milestones", "milestone"],
    ["/w/demo", "demo", "workspace"],
  ] as const;
  for (const [path, title, glyph] of marks) {
    const body = (await get(path)).body.replaceAll("<!-- -->", "");
    const h1 = /<h1 class="page-title has-title-icon">(.*?)<\/h1>/su.exec(body)?.[1] ?? "";
    assert.match(h1, /^<svg width="24" height="24" viewBox="0 0 16 16"[^>]*aria-hidden="true"/u, `${path}: the mark leads the title`);
    assert.ok(h1.includes(`<path d="${GLYPHS[glyph][0]}"`), `${path}: the mark is the glyph of ${glyph}`);
    assert.ok(h1.endsWith(`</svg>${title}`), `${path}: the title stays text`);
  }
});

test("the ritual page of a repo ritual shows where git defines it, the schedule and the warnings, and points edits to git", async () => {
  const repo = { ...RITUAL.row, mode: "off", heldRun: null, source: "repo" as const, defCommit: "abcdef123456", defHost: "host-a", defAt: "2026-09-28T07:00:00.000Z", defDirty: true, at: "07:00", zone: "Europe/Berlin", args: "--site acme", timeout: "30m", nextDueAt: "2026-09-29T05:00:00.000Z", warnings: ["mirror is from host-b, this checkout differs: darius ritual reconcile"] };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: repo } : null) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), ctx)).text()).replaceAll("<!-- -->", "");
  const text = page.replaceAll(/<[^>]+>/gu, "");
  assert.ok(text.includes("Defined in .darius.toml at commit abcdef123456, machine host-a"), "the source line");
  assert.ok(text.includes("(uncommitted changes)"), "dirty");
  assert.ok(text.includes("07:00 Europe/Berlin") && text.includes("30m"), "at, zone and timeout");
  assert.ok(text.includes("Arguments") && text.includes("--site acme"), "the skill arguments");
  assert.ok(text.includes("mirror is from host-b, this checkout differs"), "the warning");
  assert.ok(text.includes("set mode = ") && text.includes("in .darius.toml and commit"), "the off notice points to git");
  assert.equal(text.includes("darius ritual set daily-report --mode"), false, "no edit command for a git-owned field");
  const unmanaged = { ...RITUAL.row, source: "unmanaged" as const };
  const other = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), { ...context, ritual: () => ({ ...RITUAL, row: unmanaged }) })).text()).replaceAll("<!-- -->", "");
  assert.ok(other.includes("Not in .darius.toml"), "unmanaged");
});

test("unknown projects, rituals, runs and paths answer a themed 404", async () => {
  for (const path of ["/w/ghost", "/w/ghost/vigils", "/w/ghost/rituals", "/w/ghost/milestones", "/w/ghost/milestones/M7", "/w/demo/milestones/M99", "/w/demo/milestones/..%2FM7", "/w/demo/rituals/nope", "/w/ghost/rituals/daily-report", "/w/demo/runs/NOPE", "/w/ghost/runs", "/nowhere", "/p/demo/runs"]) {
    const page = await get(path);
    assert.equal(page.status, 404, path);
    assert.ok(page.body.includes("Nothing here"), path);
    assertScriptsCarryNonce(page.body, path);
  }
});

test("the 0.9 run URL redirects to the workspace run page", async () => {
  const response = await handler(new Request(`http://darius.test/runs/demo/${DONE}`), context);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), `/w/demo/runs/${DONE}`);
});

test("client navigation fetches route data from the same handler", async () => {
  const response = await handler(new Request("http://darius.test/w/demo.data"), context);
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes("/home/test/demo"));
});

/** The Coming up section of the Rituals or Vigils page: from its id to its end. */
function comingOf(body: string): string {
  const start = body.indexOf('id="coming-up"');
  return body.slice(start, body.indexOf("</section>", start));
}

/** The Needs a look block of the Rituals or Vigils page (0.145.0): from its id to the start of Coming up. */
function lookOf(body: string): string {
  const start = body.indexOf('id="attention"');
  return start === -1 ? "" : body.slice(start, body.indexOf('id="coming-up"', start));
}

function h1Of(body: string): string {
  return (/<h1\b[^>]*>(.*?)<\/h1>/su.exec(body)?.[1] ?? "").replaceAll(/<[^>]+>/gu, "").replaceAll("<!-- -->", "");
}

test("the workspace pages split rituals like the home page: djinns follow a skill, scheduled checks do not", async () => {
  const project = STATUS.projects[0]!;
  const heartbeat = { ...project.rituals[0]!, slug: "heartbeat", title: "Heartbeat check", skill: null, heldRun: null };
  const split: HostStatus = { ...STATUS, projects: [{ ...project, rituals: [...project.rituals, heartbeat] }] };
  const read = async (path: string): Promise<string> => await (await handler(new Request(`http://darius.test${path}`), { ...context, status: () => split })).text();
  const section = await read("/w/demo/rituals");
  assert.ok(section.includes("Heartbeat check"), "a scheduled check is listed in the Rituals section (in Needs a look when it needs a look, else in Coming up)");
  const overview = await read("/w/demo");
  const reports = overview.indexOf('id="reports"');
  assert.ok(reports !== -1, "the Overview has Latest reports");
  assert.doesNotMatch(overview.slice(reports), /<article[^>]*>(?:(?!<\/article>).)*Heartbeat check/su, "no skill, no report row");
  assert.equal(overview.includes('id="coming-up"'), false, "what is coming up lives in the sections, not on the Overview");
});

test("a run open far past the run timeout shows as possibly stuck, against the status time", async () => {
  const { DEFAULT_RUN_TIMEOUT_MS } = await import("../src/runner/run-due.ts");
  assert.equal(DEFAULT_RUN_TIMEOUT_MS, 20 * 60_000, "the page says runs stop after 20 min");
  const project = STATUS.projects[0]!;
  const STUCK = "01KEEEEEEEEEEEEEEEEEEEEEEE";
  const FRESH = "01KFFFFFFFFFFFFFFFFFFFFFFF";
  const stuck = { ...runRow(STUCK, "running", null), startedAt: "2026-09-27T21:00:00.000Z" };
  const fresh = { ...runRow(FRESH, "running", null), startedAt: "2026-09-28T08:30:00.000Z" };
  const busy: HostStatus = { ...STATUS, projects: [{ ...project, runs: [stuck, fresh, ...project.runs] }] };
  const busyContext: WebContext = {
    ...context,
    status: () => busy,
    run: (name, run) => {
      const row = busy.projects[0]!.runs.find((candidate) => candidate.run === run);
      return name === "demo" && row !== undefined ? runDetail(row) : null;
    },
  };
  const read = async (path: string): Promise<string> => (await (await handler(new Request(`http://darius.test${path}`), busyContext)).text()).replaceAll("<!-- -->", "");
  const page = await read(`/w/demo/runs/${STUCK}`);
  assert.ok(page.includes("Running for 12 h. Runs stop after 20 min, so this one may be stuck."), "the warning line");
  assert.ok(page.includes("May be stuck"), "the warning state");
  const young = await read(`/w/demo/runs/${FRESH}`);
  assert.equal(young.includes("may be stuck"), false, "a run half an hour old is just running");
  const home = await read("/all");
  const needs = home.slice(home.indexOf("Needs you"), home.indexOf('id="now"'));
  const nowRows = home.slice(home.indexOf('id="now"'), home.indexOf("<aside"));
  assert.match(nowRows, new RegExp(`/w/demo/runs/${FRESH}`, "u"), "Now lists the fresh run");
  assert.doesNotMatch(nowRows, new RegExp(STUCK, "u"), "the stuck run has its card in Needs you, not a row in Now");
  assert.match(needs, new RegExp(`id="stuck-${STUCK}".*href="/w/demo/runs/${STUCK}".*Running for 12 h`, "su"), "a Needs you row that opens the run and says how long it ran");
  assert.doesNotMatch(needs, new RegExp(FRESH, "u"), "none for the fresh run");
  assert.equal(headlineOf(home), "1 run to answer, 1 stuck run and 1 flagged vigil need you.", "held, stuck and flagged count");
});

test("the run page title: the report heading for a complete run, the ritual title otherwise", async () => {
  const done = await get(`/w/demo/runs/${DONE}`);
  assert.equal(h1Of(done.body), "Findings heading");
  for (const run of [FAILED, HELD]) {
    const page = await get(`/w/demo/runs/${run}`);
    assert.equal(h1Of(page.body), "Daily &lt;script&gt;alert(1)&lt;/script&gt; report", run);
  }
});

test("Places counts the things that need you, like the headline: not questions", async () => {
  const page = await get("/w/demo");
  assert.ok(page.body.includes("2 needs you") || page.body.includes("2 need you"), "the workspace entry names the number");
  assert.match(page.body, /<span class="places-need">2 need you<\/span>/u, "All workspaces says 2 need you");
  assert.equal(headlineOf((await get("/all")).body), "1 run to answer and 1 flagged vigil need you.", "the same number as the badges");
});

/** The headline sentence under the title of an Overview (0.145.0), as plain text: the counted parts and the calm end. */
function headlineOf(body: string): string {
  return (/<p class="fl-headline headline">(.*?)<\/p>/su.exec(body.replaceAll("<!-- -->", ""))?.[1] ?? "").replaceAll(/<[^>]+>/gu, "");
}

/** The calm line under the headline (0.145.0): the running, late and due counts, the next item and the machines, as plain text. */
function calmOf(body: string): string {
  return (/<p class="ov-calm text-muted">(.*?)<\/p>/su.exec(body.replaceAll("<!-- -->", ""))?.[1] ?? "").replaceAll(/<[^>]+>/gu, "");
}

test("the busy home page: the headline with its counted parts, one Attention row per thing, the calm line, the health line", async () => {
  const body = (await get("/all")).body.replaceAll("<!-- -->", "");
  assert.equal(headlineOf(body), "1 run to answer and 1 flagged vigil need you.");
  assert.equal(h1Of(body), "Overview", "the title is the page, not a verdict");
  assert.equal(body.includes("verdict-h"), false, "no verdict in words");
  assert.equal(body.includes("pulse-line"), false, "no status strip: the headline is the one summary");
  assert.ok(body.includes('<a class="term term-run term-link" href="/all#needs"'), "each counted part links to the Needs you block");
  assert.match(body, /<section class="section sec-needs" id="needs">.*?Needs you.*?<span class="block-head-count"> 2<\/span>/su, "the block counts the same two");
  assert.match(body, /<li id="held-[A-Z0-9]+" class="att tone-wait">.*?Waits for your answer/su, "the held run is an Attention card");
  assert.ok(body.includes('id="flagged-demo-soak"'), "the flagged vigil is a row with its anchor");
  assert.equal(calmOf(body).includes("running"), false, "a zero is left out of the calm line");
  assert.match(body.replaceAll(/<[^>]+>/gu, ""), /Timer ok, last run 1 h ago\. Synced 5 min ago\./u, "the newest run the timer started, and the sync");
  assert.equal(body.includes("Watch"), false, "no gauges");
  assert.equal(body.includes("Recent runs"), false, "the run list lives on /runs");
  assert.equal(body.match(/<li id="(?:held|flagged)-[^"]+" class="att(?: tone-[a-z]+)?"/gu)?.length, 2, "one row per thing: the held run and the flagged vigil");
  assert.equal(body.includes(`/w/demo/runs/${DONE}`), false, "an older run of a held djinn does not show");
});

test("the quiet home page: Nothing needs you, the last night card, and the self-test as one line in the host line of Places", async () => {
  const demo = STATUS.projects[0]!;
  const selftest = {
    ...demo,
    name: "darius-selftest",
    checkout: null,
    rituals: [{ ...demo.rituals[0]!, slug: "heartbeat", title: "Heartbeat", skill: null, heldRun: null, overdueDays: 0, nextDue: "2026-09-29" }],
    runs: [{ ...RUNS[2]!, run: "01KGGGGGGGGGGGGGGGGGGGGGGG", item: "ritual/heartbeat" }],
    vigils: [{ slug: "date-failed", title: "date failed", state: "open", verdict: null, flagged: true, lastOutcome: "failed", due: "2026-09-27", until: null, lastFailure: null, failKind: null, paused: false, pausedUntil: null }],
  };
  const quiet: HostStatus = {
    ...STATUS,
    projects: [
      { ...demo, rituals: [{ ...demo.rituals[0]!, heldRun: null, overdueDays: 0, isDue: false, nextDue: "2026-09-29" }], runs: [RUNS[2]!], vigils: [{ ...demo.vigils[0]!, flagged: false }] },
      selftest,
    ],
  };
  const body = (await (await handler(new Request("http://darius.test/all"), { ...context, status: () => quiet })).text()).replaceAll("<!-- -->", "");
  assert.equal(headlineOf(body), "Nothing needs you.");
  assert.match(calmOf(body), /Next: Daily &lt;script&gt;alert\(1\)&lt;\/script&gt; report, tomorrow\./u, "the Next item ends the calm line: what is next, derived from nextDue");
  assert.equal(body.includes('id="needs"'), false, "nothing needs you: no Needs you section, and no Quiet line");
  assert.equal(body.includes("Quiet."), false);
  assert.ok(body.includes("Last ritual run 1 h ago, complete."), "the last run moved into the health line");
  assert.ok(body.includes("Done lately"), "the completed djinn");
  assert.equal(body.includes("Findings heading"), false, "Done lately rows carry no report excerpt (ui-next)");
  assert.equal(body.includes("flagged vigil"), false, "the self-test vigil does not count");
  assert.ok(body.includes("Self-test: heartbeat ran 1 h ago. 1 vigil flagged."), "one muted line at the end of Places");
  assert.equal(body.includes("date failed"), false, "no card for the self-test vigil");
  const page = await (await handler(new Request("http://darius.test/w/darius-selftest"), { ...context, status: () => quiet })).text();
  assert.ok(page.includes("date failed") && page.includes("last check failed"), "its own Overview shows it in full");
});

test("a failed run: both pages say what happens next, then who acknowledged it; the board drops an acknowledged failure", async () => {
  const project = STATUS.projects[0]!;
  const failedRow: RunRow = { ...runRow(FAILED, "closed", "failed"), startedAt: "2026-09-28T08:10:00.000Z" };
  const ack = { at: "2026-09-28T08:30:00.000Z", who: "owner", note: `known ${EVIL} outage` };
  const setup = (acknowledged: typeof ack | null): WebContext => {
    const row = { ...failedRow, acknowledged };
    const ritualRow = { ...project.rituals[0]!, heldRun: null, isDue: true, failedToday: { run: FAILED, acknowledged } };
    const runs = [row, RUNS[2]!];
    const status: HostStatus = { ...STATUS, projects: [{ ...project, rituals: [ritualRow], runs, vigils: [{ ...project.vigils[0]!, flagged: false }] }] };
    return {
      ...context,
      status: () => status,
      ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: ritualRow, runs } : null),
      run: (name, run) => {
        const found = runs.find((candidate) => candidate.run === run);
        return name === "demo" && found !== undefined ? runDetail(found) : null;
      },
    };
  };
  const read = async (path: string, ctx: WebContext): Promise<string> => (await (await handler(new Request(`http://darius.test${path}`), ctx)).text()).replaceAll("<!-- -->", "");

  const open = setup(null);
  for (const path of [`/w/demo/runs/${FAILED}`, "/w/demo/rituals/daily-report"]) {
    const page = await read(path, open);
    assert.ok(page.includes("What happens next"), path);
    assert.ok(page.includes("This run failed. darius does not retry it today. The timer starts the ritual again when it is next due, tomorrow for a daily ritual."), path);
    assert.ok(page.includes("darius run now daily-report --project demo"), path);
    assert.ok(page.includes(`darius run ack ${FAILED} --project demo`), path);
  }
  const done = await read(`/w/demo/runs/${DONE}`, open);
  assert.equal(done.includes("What happens next"), false, "a complete run has no next step");
  assert.match(await read("/w/demo", open), /id="reports".*<tr class="lt-row lt-rail tone-bad">.*<span class="state-mark tone-bad[^"]*">.*?<span class="state-mark-word">Failed<\/span>/su, "the latest-report row shows an open failure in the failure colour, with a rail");
  const needed = await read("/all", open);
  assert.equal(headlineOf(needed), "1 failed ritual needs you.");
  assert.ok(needed.includes(`id="failed-demo-daily-report"`), "an open failure needs the operator");
  const rituals = await read("/rituals", open);
  assert.match(lookOf(rituals), /<span class="state-mark tone-bad">.*?<span class="state-mark-word">Failed<\/span>.*Its last run failed today/su, "Needs a look leads with the failed ritual, in the failure colour");
  assert.equal(comingOf(rituals).includes("Failed"), false, "a problem shows once: Coming up leaves the failed ritual out");

  const seen = setup(ack);
  for (const path of [`/w/demo/runs/${FAILED}`, "/w/demo/rituals/daily-report"]) {
    const page = await read(path, seen);
    assert.ok(page.includes("What happens next"), path);
    assert.ok(page.includes("Acknowledged by owner at 10:30: known &lt;script&gt;alert(1)&lt;/script&gt; outage."), path);
    assert.equal(page.includes("darius run ack"), false, path);
    assert.equal(page.includes(EVIL), false, `${path}: the note stays text`);
  }
  // Every page shows an acknowledged failure quietly: grey "Failed, seen", never the failure colour.
  for (const path of ["/all", "/rituals", "/runs", "/w/demo", "/w/demo/rituals/daily-report", `/w/demo/runs/${FAILED}`]) {
    const page = await read(path, seen);
    assert.match(page, /<span class="(?:status|rw-state) tone-idle">Failed, seen<\/span>|<span class="state-mark tone-idle(?: lt-word)?"><svg class="state-mark-ico"[^>]*>.*?<\/svg><span class="state-mark-word">Failed, seen<\/span><\/span>/su, `${path}: the grey word`);
    // The state chips of the Runs filter are controls, not the failure: each has the mark of its state.
    const items = page.replace(/<nav aria-label="Filter".*?<\/nav>/su, "");
    for (const red of ["tone-bad", "edge-bad", "ink-bad"]) assert.equal(items.includes(red), false, `${path}: no ${red}`);
  }
  const card = await read("/w/demo", seen);
  assert.match(card, /id="reports".*<tr class="lt-row">.*Acknowledged by owner at 10:30: known &lt;script&gt;alert\(1\)&lt;\/script&gt; outage\..*Failed, seen/su, "the latest-report row is grey and has no rail, with the acknowledgement");
  const home = await read("/all", seen);
  assert.equal(headlineOf(home), "Nothing needs you.");
  const coming = comingOf(await read("/rituals", seen));
  assert.match(coming, /<li class="rw">.*<span class="state-mark tone-idle">.*?<span class="state-mark-word">Failed, seen<\/span>/su, "Coming up says so, in grey");
  assert.equal(coming.includes("tone-bad"), false, "no failure colour in Coming up");
  assert.equal(home.includes(`id="failed-`), false, "no Needs you card");
  assert.match(home, /Done lately.*<li id="done-demo-daily-report" class="rw">/su, "a plain Done lately row");
  assert.equal(home.includes("known &lt;script&gt;alert(1)&lt;/script&gt; outage"), false, "a Done lately row is one line: the acknowledgement text is not repeated (ui-next)");
});

test("the ritual page says where a pinned ritual runs", async () => {
  const project = STATUS.projects[0]!;
  const pinned = { ...project.rituals[0]!, host: "host-b" };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: pinned } : null) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), ctx)).text()).replaceAll("<!-- -->", "");
  assert.match(page, /Runs on <span class="entity entity-machine">.*?<a href="\/machines\/host-b"[^>]*>host-b<\/a><\/span> only; the timer of any other machine skips it\./su, "the machine is an entity link to its page");
  assert.equal((await get("/w/demo/rituals/daily-report")).body.includes("Runs on"), false, "no pin, no line");
});

test("the ritual page says what a hold match does: holds the run, or with on_hold deny refuses the command (0.66.0)", async () => {
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, policy: { ...RITUAL.policy, onHold: "deny" } } : null) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), ctx)).text()).replaceAll("<!-- -->", "");
  assert.ok(page.includes("On a match"));
  assert.ok(page.includes("refuses the command; the run goes on and records it for a decision"));
  assert.ok((await get("/w/demo/rituals/daily-report")).body.includes("holds the run until someone answers"), "the default");
});

test("a manual ritual reads \"manual ritual\" with the hand, has a note box with the way to automate it, and its instructions open", async () => {
  const project = STATUS.projects[0]!;
  const manual = { ...project.rituals[0]!, slug: "by-hand", title: "Done by hand", mode: "off", skill: null, heldRun: null, overdueDays: 13, nextDue: "2026-09-15" };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "by-hand" ? { ...RITUAL, row: manual, policy: { ...RITUAL.policy, mode: "off" } } : null) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/rituals/by-hand"), ctx)).text()).replaceAll("<!-- -->", "");
  assert.match(page, /<span class="term term-ritual"><svg class="term-ico term-ico-state"[^>]*>.*?<\/svg><span class="term-text">manual ritual<\/span><\/span>/su, "one word with the hand: manual ritual");
  assert.equal(page.includes("chip-x c-ritual"), false, "no kind chip boxes");
  assert.match(page, /<span class="state-mark tone-late"><svg [^>]*>.*?<\/svg><span class="state-mark-word">13 days late<\/span>/su, "the state word in the vocabulary");
  assert.ok(page.includes('<h1 class="page-title page-title-sans">'), "the title is sans");
  assert.ok(page.includes("darius does not start this ritual (mode off). You run it by hand; darius tracks the schedule."), "the note box");
  assert.ok(page.includes('<code class="inline-code">darius ritual set by-hand --mode report ...</code>'), "and the way to let darius run it");
  assert.match(page, /<details class="fold scroll-mt-20" open=""><summary>Instructions<\/summary>/u, "Instructions are open for a ritual done by hand");
  assert.match(page, /<details class="fold scroll-mt-20"><summary>Rules/u, "Rules stay closed");
  const auto = (await get("/w/demo/rituals/daily-report")).body;
  assert.match(auto, /<span class="term term-ritual"><svg [^>]*>.*?<\/svg><span class="term-text">ritual<\/span>/su, "an automatic ritual reads ritual");
  assert.equal(auto.includes("c-manual"), false, "and has no manual mark");
  assert.match(auto, /<details class="fold scroll-mt-20"><summary>Instructions/u, "its instructions stay closed");
});

test("the ritual page shows the note for the next run, with the operator's answer (0.26.0)", async () => {
  const from = "01KJJJJJJJJJJJJJJJJJJJJJJJ";
  const handoff = {
    run: from,
    at: "2026-09-30T10:12:00.000Z",
    note: "Check post 7 again.",
    questions: [{ text: "Delete the card?" }],
    operator: { who: "owner", at: "2026-09-30T11:00:00.000Z", note: "yes, delete it" },
    dismissed: null,
    answers: [],
    openAsks: [],
    lapsed: [],
  };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, handoff } : null) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/rituals/daily-report"), ctx)).text()).replaceAll("<!-- -->", "");
  assert.ok(page.includes("Note for the next run"));
  assert.ok(page.includes("<p>Check post 7 again.</p>"));
  assert.ok(page.includes("Your answer, owner: yes, delete it"));
  assert.ok(page.includes(`href="/w/demo/runs/${from}"`), "the card links the run that left the note");
  assert.equal((await get("/w/demo/rituals/daily-report")).body.includes("Note for the next run"), false, "no handoff, no card");
});

// --- run results (0.22.0) -------------------------------------------------------------

const ASKS = "01KHHHHHHHHHHHHHHHHHHHHHHH";

const RESULT: RunResult = {
  v: 1,
  status: "attention",
  summary: `37 posts checked ${EVIL}; 1 critical fixed, 1 question.`,
  metrics: [
    { label: "Posts checked", value: 37 },
    { label: "Stale cards", value: 2, unit: "cards", tone: "warn" },
  ],
  items: [
    { title: "Minor typo", severity: "low", state: "open", group: "site-a", target: "post 1039890" },
    { title: "Broken link on the pricing page", severity: "critical", state: "fixed", group: "site-a", target: `post ${EVIL}`, detail: `first line\nsecond ${EVIL} line` },
    { title: "Wrong opening hours", severity: "high", state: "open", group: "site-a", target: "post 1039887" },
    { title: "Price table outdated", severity: "high", state: "needs-decision", group: "site-c" },
    { title: "Loose item", severity: "medium", state: "not-verified" },
  ],
  questions: [{ text: `Delete the two old landing pages ${EVIL} now?`, recommendation: "Yes, delete them." }],
  actions: [
    { text: "Removed the link from the price table", state: "done", target: "site-a post 1039886" },
    { text: "Left the archive alone", state: "skipped" },
  ],
};

const SUMMARY: RunResultSummary = { status: "attention", questions: 1, open: { critical: 0, high: 2, medium: 1, low: 1, info: 0 }, fixed: 1 };

/** The demo project with one complete run whose result asks a question, acknowledged or not. */
function asksContext(acknowledged: Acknowledgement | null): WebContext {
  const project = STATUS.projects[0]!;
  const row: RunRow = { ...runRow(ASKS, "closed", "complete"), startedAt: "2026-09-28T08:10:00.000Z", endedAt: "2026-09-28T08:14:00.000Z", result: SUMMARY, acknowledged };
  const ritualRow = { ...project.rituals[0]!, heldRun: null, overdueDays: 0, nextDue: "2026-09-29" };
  const runs = [row, RUNS[2]!];
  const status: HostStatus = { ...STATUS, projects: [{ ...project, rituals: [ritualRow], runs, vigils: [{ ...project.vigils[0]!, flagged: false }] }] };
  return {
    ...context,
    status: () => status,
    ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: ritualRow, runs } : null),
    run: (name, run) => {
      const found = runs.find((candidate) => candidate.run === run);
      if (name !== "demo" || found === undefined) return null;
      return runDetail(found, found.run === ASKS ? RESULT : null);
    },
  };
}

/** The part of `text` from `start` up to `end`. */
function between(text: string, start: number, end: number): string {
  return text.slice(start, end);
}

async function readPage(path: string, ctx: WebContext): Promise<string> {
  return (await (await handler(new Request(`http://darius.test${path}`), ctx)).text()).replaceAll("<!-- -->", "");
}

function textOf(html: string): string {
  return html.replaceAll(/<[^>]+>/gu, "");
}

test("a run with a result: the banner, tiles, the question with the ack command, grouped items and actions, above the report", async () => {
  const ctx = asksContext(null);
  const page = await readPage(`/w/demo/runs/${ASKS}`, ctx);
  assert.equal(page.includes(EVIL), false, "result text never becomes a script");
  assert.equal(h1Of(page), "Findings heading", "the report heading stays the title");
  assert.match(page, /<span class="state-mark tone-wait"><svg [^>]*>.*?<\/svg><span class="state-mark-word">Waits for your answer<\/span>/su, "the run state asks");

  const result = page.indexOf('<h2 class="label">Result</h2>');
  const questions = page.indexOf('<h2 class="label">Questions for you</h2>');
  const found = page.indexOf('<h2 class="label">What it found</h2>');
  const changed = page.indexOf('<h2 class="label">What it changed</h2>');
  const report = page.indexOf('<h2 class="label">Report</h2>');
  assert.ok(result !== -1 && result < questions && questions < found && found < changed && changed < report, JSON.stringify([result, questions, found, changed, report]));

  assert.match(page, /<div class="card card-accent result-banner edge-wait"><span class="state-mark tone-wait">.*?Needs attention<\/span>/su, "the banner in the waiting tone, with the word");
  assert.ok(page.includes("37 posts checked &lt;script&gt;alert(1)&lt;/script&gt;; 1 critical fixed, 1 question."), "the summary as text");
  assert.match(textOf(page), /Posts checked37/u);
  assert.match(page, /<div class="tile tone-late">.*?Stale cards.*?2<span class="tile-u">cards<\/span>.*?warning/su, "a toned tile says its tone in words");

  const asked = between(page, questions, found);
  assert.ok(asked.includes("Delete the two old landing pages &lt;script&gt;alert(1)&lt;/script&gt; now?"));
  assert.ok(asked.includes("Recommended:") && asked.includes("Yes, delete them."));
  assert.ok(asked.includes(`darius run ack ${ASKS} --answer 1=&quot;your answer&quot; --project demo`), "the command that records the decision");
  assert.ok(asked.includes('class="att tone-wait"') && asked.includes("1 question waits for your answer."), "the question is an Attention card in the waiting tone, with its sentence");
  assert.ok(/<details class="att-foot" open="">\s*<summary class="act-btn att-foot-sum">Answer<\/summary>/u.test(asked), "its Answer form is the open foot of the row");

  const items = textOf(between(page, found, changed));
  const order = ["site-a", "Broken link on the pricing page", "Wrong opening hours", "Minor typo", "site-c", "Price table outdated", "Other items", "Loose item"].map((text) => items.indexOf(text));
  assert.ok(order.every((at, index) => at !== -1 && (index === 0 || at > (order[index - 1] ?? 0))), `grouped, the worst first: ${JSON.stringify(order)}`);
  for (const word of ["critical", "high", "low", "medium", "fixed", "open", "needs decision", "not verified"]) assert.ok(items.includes(word), word);
  assert.ok(page.includes("post &lt;script&gt;alert(1)&lt;/script&gt;"), "the target as text");
  assert.match(page, /<details class="fold scroll-mt-20"><summary>Detail<\/summary><div class="fold-body"><p class="ritem-detail">first line\nsecond &lt;script&gt;alert\(1\)&lt;\/script&gt; line<\/p>/su, "the detail folds away, as text");
  assert.ok(page.includes('<li class="ritem ritem-done">'), "a fixed item is quiet");

  const actions = textOf(between(page, changed, report));
  assert.ok(actions.includes("Removed the link from the price table") && actions.includes("site-a post 1039886") && actions.includes("done") && actions.includes("skipped"));
  assertScriptsCarryNonce(page, "run page with a result");

  const calm = await readPage(`/w/demo/runs/${DONE}`, ctx);
  assert.equal(calm.includes('<h2 class="label">Result</h2>'), false, "no result, no panel");
});

// --- the answer form and the earlier asks (0.80.0) -----------------------------------------

interface AskSeed {
  id: string;
  at: string;
  questions: number;
  acknowledged?: Acknowledgement | null;
  item?: string;
}

const ASK_ID = (n: number): string => `01KA${String(n).padStart(2, "0")}AAAAAAAAAAAAAAAAAAAAAA`;

/** The demo ritual with these complete runs (newest first by their times); the ritual row may be changed. */
function stackContext(seeds: readonly AskSeed[], ritual: Partial<RitualRow> = {}): WebContext & { project: ProjectStatus } {
  const base = STATUS.projects[0]!;
  const rows = seeds.map((seed): RunRow => ({ ...runRow(seed.id, "closed", "complete"), item: seed.item ?? "ritual/daily-report", startedAt: seed.at, endedAt: seed.at, result: seed.questions === 0 ? null : { ...SUMMARY, questions: seed.questions }, acknowledged: seed.acknowledged ?? null }));
  const ritualRow = { ...base.rituals[0]!, heldRun: null, overdueDays: 0, nextDue: "2026-09-29", ...ritual };
  const project: ProjectStatus = { ...base, rituals: [ritualRow], runs: rows, vigils: [{ ...base.vigils[0]!, flagged: false }] };
  return {
    ...context,
    project,
    status: () => ({ ...STATUS, projects: [project] }),
    ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: ritualRow, runs: rows } : null),
    run: (name, run) => {
      const found = rows.find((candidate) => candidate.run === run);
      if (name !== "demo" || found === undefined) return null;
      const seed = seeds.find((candidate) => candidate.id === run);
      const questions: ResultQuestion[] = Array.from({ length: seed?.questions ?? 0 }, (_, index) => ({ text: `Question ${index + 1} of ${run.slice(-6)}?` }));
      const first = questions[0];
      if (first !== undefined) first.recommendation = "Take option 1.";
      return runDetail(found, seed === undefined || seed.questions === 0 ? null : { ...RESULT, summary: `Summary of ${run.slice(-6)}`, questions });
    },
  };
}

const TWO_QUESTIONS: AskSeed[] = [{ id: ASK_ID(1), at: "2026-09-28T08:10:00.000Z", questions: 2 }];

test("the card has a box per question, one Use recommendation for the question that has one, the next-run line and three actions", async () => {
  const ctx = stackContext(TWO_QUESTIONS, { cadence: "7d", at: "09:00", zone: "Europe/Berlin", nextDueAt: "2026-10-05T07:00:00.000Z" });
  const home = await readPage("/all", ctx);
  const card = cardOf(home, `asks-${ASK_ID(1)}`);
  assert.equal([...card.matchAll(/<input id="ask-[^"]+" class="st-input"/gu)].length, 2, "one box per question");
  assert.ok(card.includes(`for="ask-${ASK_ID(1)}-1">Your answer to question 1</label>`) && card.includes(`for="ask-${ASK_ID(1)}-2">Your answer to question 2</label>`), "each box has its label");
  assert.equal([...card.matchAll(/>Use recommendation</gu)].length, 1, "only question 1 has a recommendation");
  assert.ok(card.includes('aria-label="Use recommendation, question 1"'));
  assert.ok(card.indexOf("Take option 1.") < card.indexOf(">Use recommendation<") && card.indexOf(">Use recommendation<") < card.indexOf("Question 2 of"), "the button sits under its own question");
  assert.ok(card.includes("Applies to the next run only. Next run: Mon 5 Oct 09:00 Europe/Berlin"), "the next run in the ritual's zone");
  assert.match(card, /<button type="submit" class="st-btn st-btn-main"[^>]*disabled=""[^>]*>Send answer<\/button>/u, "Send answer is the primary action, off while every box is empty");
  assert.match(card, /<button type="button" class="st-btn"[^>]*disabled=""[^>]*>Send and run now<\/button>/u);
  assert.match(card, /<button type="button" class="st-link"[^>]*>Dismiss, no action<\/button>/u, "the quiet dismissal is enabled");
  assert.ok(card.indexOf("Send answer") < card.indexOf("Send and run now") && card.indexOf("Send and run now") < card.indexOf("Dismiss, no action"));
  assert.equal(card.includes("earlier ask"), false, "no fold without older asks");
  assert.equal(card.includes("Acknowledge"), false);
  assertScriptsCarryNonce(home, "home with the answer form");
});

test("the next-run line: on demand without a cadence, due now when the time passed, the host clock without a zone", async () => {
  const onDemand = await readPage("/all", stackContext(TWO_QUESTIONS, { cadence: null, nextDueAt: null }));
  assert.ok(onDemand.includes("Applies to the next run only. Next run: on demand"));
  const off = await readPage("/all", stackContext(TWO_QUESTIONS, { mode: "off", cadence: "1d", nextDueAt: "2026-10-05T07:00:00.000Z" }));
  assert.ok(off.includes("Next run: on demand"), "darius never starts a mode-off ritual");
  const late = await readPage("/all", stackContext(TWO_QUESTIONS, { cadence: "1d", nextDueAt: "2026-09-28T07:00:00.000Z" }));
  assert.ok(late.includes("Next run: due now"));
  const noZone = await readPage("/all", stackContext(TWO_QUESTIONS, { cadence: "1d", nextDueAt: "2026-09-29T07:00:00.000Z", zone: null }));
  assert.ok(noZone.includes("Next run: 29 Sep 09:00"), "the host clock (UTC+2), no zone name");
  const badZone = await readPage("/all", stackContext(TWO_QUESTIONS, { cadence: "1d", nextDueAt: "2026-09-29T07:00:00.000Z", zone: "Mars/Olympus" }));
  assert.ok(badZone.includes("Next run: 29 Sep 09:00"), "an unknown zone falls back to the host clock");
  const runPage = await readPage(`/w/demo/runs/${ASK_ID(1)}`, stackContext(TWO_QUESTIONS, { cadence: "7d", zone: "Europe/Berlin", nextDueAt: "2026-10-05T07:00:00.000Z" }));
  assert.ok(runPage.includes("Next run: Mon 5 Oct 09:00 Europe/Berlin"), "the run page says it too");
});

test("a run of a vigil has no Send and run now, and the loopback viewer sees no form at all", async () => {
  const vigil = await readPage("/all", stackContext([{ ...TWO_QUESTIONS[0]!, item: "vigil/soak" }]));
  const card = cardOf(vigil, `asks-${ASK_ID(1)}`);
  assert.ok(card.includes("Send answer") && card.includes("Dismiss, no action"));
  assert.equal(card.includes("Send and run now"), false, "only a ritual can run again");
  const local = await readPage("/all", { ...stackContext(TWO_QUESTIONS), canWrite: false });
  const bare = cardOf(local, `asks-${ASK_ID(1)}`);
  assert.equal(bare.includes("<input"), false);
  assert.equal(bare.includes("Send answer"), false);
  assert.ok(bare.includes("this page was opened from this machine") && bare.includes("Answer from a terminal"), "a line says why, and the command stays");
});

const EARLIER: AskSeed[] = [
  { id: ASK_ID(9), at: "2026-09-28T08:10:00.000Z", questions: 1 },
  { id: ASK_ID(8), at: "2026-09-27T08:10:00.000Z", questions: 1 },
  { id: ASK_ID(7), at: "2026-09-26T08:10:00.000Z", questions: 2 },
  { id: ASK_ID(6), at: "2026-09-25T08:10:00.000Z", questions: 1, acknowledged: { at: "2026-09-25T09:00:00.000Z", who: "owner", note: null } },
  { id: ASK_ID(5), at: "2026-09-24T08:10:00.000Z", questions: 1 },
  { id: ASK_ID(4), at: "2026-09-23T08:10:00.000Z", questions: 1, item: "ritual/other" },
  { id: ASK_ID(3), at: "2026-09-22T08:10:00.000Z", questions: 0 },
];

test("older open asks of the same ritual fold under the newest card: a count, an answer form each, and one confirm with the real count", async () => {
  const ctx = stackContext(EARLIER);
  const home = await readPage("/all", ctx);
  assert.equal(headlineOf(home), "2 runs to answer need you.", "the ritual shows once, the other ritual's ask is its own card");
  const card = cardOf(home, `asks-${ASK_ID(9)}`);
  assert.ok(card.includes("<summary>3 earlier asks</summary>"), "the acknowledged, the other ritual's and the no-question runs do not count");
  const fold = between(card, card.indexOf("<summary>3 earlier asks</summary>"), card.length);
  for (const id of [ASK_ID(8), ASK_ID(7), ASK_ID(5)]) assert.ok(fold.includes(`href="/w/demo/runs/${id}"`), `an entry for ${id}`);
  assert.equal(fold.includes(ASK_ID(6)), false, "an acknowledged ask is not open");
  assert.equal(fold.includes(ASK_ID(4)), false, "another ritual's ask stays out");
  assert.ok(fold.indexOf(ASK_ID(8)) < fold.indexOf(ASK_ID(7)) && fold.indexOf(ASK_ID(7)) < fold.indexOf(ASK_ID(5)), "newest first");
  assert.equal([...fold.matchAll(/A newer run exists\. Your answer goes to the next run with its question\./gu)].length, 3, "every entry says so");
  assert.equal([...fold.matchAll(/>Send answer<\/button>/gu)].length, 3, "each entry is answerable");
  assert.equal([...fold.matchAll(/>Dismiss, no action<\/button>/gu)].length, 3);
  assert.equal(fold.includes("Send and run now"), false, "an earlier ask has no run now");
  assert.equal([...fold.matchAll(/Summary of AAAAAA/gu)].length, 3, "each entry carries its summary");
  assert.ok(fold.includes("<summary>Dismiss all earlier asks</summary>"));
  assert.ok(fold.includes("Dismiss 3 earlier asks? This cannot be undone."), "the confirm shows the real count");
  assert.ok(fold.includes("Yes, dismiss 3"));
  assert.equal(home.includes(`id="asks-${ASK_ID(8)}"`), false, "an older ask has no card of its own");
  assertScriptsCarryNonce(home, "home with earlier asks");

  const one = await readPage("/all", stackContext(EARLIER.slice(0, 2)));
  assert.ok(one.includes("<summary>1 earlier ask</summary>") && one.includes("Dismiss 1 earlier ask? This cannot be undone."), "the singular");
  const none = await readPage("/all", stackContext(EARLIER.slice(0, 1)));
  assert.equal(none.includes("earlier ask"), false);
});

test("at most 10 earlier asks show, and the count in the confirm is the number shown", async () => {
  const many: AskSeed[] = Array.from({ length: 14 }, (_, index) => ({ id: ASK_ID(40 - index), at: `2026-09-${String(28 - index).padStart(2, "0")}T08:10:00.000Z`, questions: 1 }));
  const home = await readPage("/all", stackContext(many));
  assert.ok(home.includes("<summary>10 earlier asks</summary>") && home.includes("Dismiss 10 earlier asks? This cannot be undone."));
  assert.equal(home.includes(`/w/demo/runs/${ASK_ID(40 - 11)}"`), false, "the 12th is not shown");
});

test("when the newest run asks nothing, the newest older open ask is the card, so nothing open is hidden", async () => {
  const seeds: AskSeed[] = [
    { id: ASK_ID(12), at: "2026-09-28T08:30:00.000Z", questions: 0 },
    { id: ASK_ID(11), at: "2026-09-27T08:10:00.000Z", questions: 1 },
    { id: ASK_ID(10), at: "2026-09-26T08:10:00.000Z", questions: 1 },
  ];
  const home = await readPage("/all", stackContext(seeds));
  assert.equal(headlineOf(home), "1 run to answer needs you.");
  const card = cardOf(home, `asks-${ASK_ID(11)}`);
  assert.ok(card.includes("Send answer") && card.includes("<summary>1 earlier ask</summary>") && card.includes(`href="/w/demo/runs/${ASK_ID(10)}"`));
  assert.equal(home.includes(`id="asks-${ASK_ID(10)}"`), false);
  assert.ok(home.includes('id="done-demo-daily-report"'), "the newest run, which asked nothing, is still last night's card");
});

test("view helpers: open asks, the stack order and cap, the confirm words, the next run", () => {
  const row = (run: string, at: string, over: Partial<RunRow> = {}): RunRow => ({ ...runRow(run, "closed", "complete"), startedAt: at, result: SUMMARY, ...over });
  const stacks = view.askStacks([
    row("a", "2026-09-01T00:00:00.000Z"),
    row("b", "2026-09-03T00:00:00.000Z"),
    row("c", "2026-09-02T00:00:00.000Z", { acknowledged: { at: "2026-09-02T01:00:00.000Z", who: "x", note: null } }),
    row("d", "2026-09-04T00:00:00.000Z", { result: null }),
    row("e", "2026-09-05T00:00:00.000Z", { item: "ritual/other" }),
    row("f", "2026-09-06T00:00:00.000Z", { phase: "held", outcome: null }),
  ]);
  assert.deepEqual(stacks.map((stack) => [stack.main.run, stack.earlier.map((run) => run.run)]), [["b", ["a"]], ["e", []]]);
  const crowd = view.askStacks(Array.from({ length: 15 }, (_, index) => row(`r${index}`, `2026-09-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`)));
  assert.equal(crowd[0]?.main.run, "r14");
  assert.equal(crowd[0]?.earlier.length, view.EARLIER_MAX);
  assert.equal(view.askStacks([{ ...row("p", "2026-09-01T00:00:00.000Z"), project: "one" }, { ...row("q", "2026-09-02T00:00:00.000Z"), project: "two" }]).length, 2, "two projects never stack");
  assert.deepEqual([view.dismissAllText(4), view.dismissAllText(1), view.earlierText(4), view.earlierText(1)], ["Dismiss 4 earlier asks? This cannot be undone.", "Dismiss 1 earlier ask? This cannot be undone.", "4 earlier asks", "1 earlier ask"]);
  const host = { now: Date.parse("2026-09-28T09:00:00.000Z"), today: "2026-09-28", offset: 120 };
  assert.equal(view.nextRunText(undefined, host), "on demand");
  const ritual = (over: Partial<RitualRow>): RitualRow => ({ ...STATUS.projects[0]!.rituals[0]!, cadence: "1d", mode: "report", zone: "Europe/Berlin", nextDueAt: "2026-09-29T07:00:00.000Z", ...over });
  assert.equal(view.nextRunText(ritual({}), host), "Tue 29 Sep 09:00 Europe/Berlin");
  assert.equal(view.nextRunText(ritual({ zone: "America/New_York" }), host), "Tue 29 Sep 03:00 America/New_York");
  assert.equal(view.nextRunText(ritual({ cadence: null }), host), "on demand");
  assert.equal(view.nextRunText(ritual({ mode: "off" }), host), "on demand");
  assert.equal(view.nextRunText(ritual({ nextDueAt: null }), host), "on demand");
  assert.equal(view.nextRunText(ritual({ nextDueAt: "2026-09-28T09:00:00.000Z" }), host), "due now");
});

test("the form's rules: Use recommendation fills one box, each button posts its own body, the notice tells what the run did", () => {
  const rules = askRules;
  const questions = [{ text: "One?", recommendation: " Yes,\n do it. " }, { text: "Two?" }, { text: "Three?", recommendation: "x".repeat(600) }];
  assert.equal(rules.recommendedText(questions[0]!), "Yes, do it.", "one line, trimmed");
  assert.equal(rules.recommendedText(questions[1]!), "", "no recommendation, no fill");
  assert.equal(rules.recommendedText(questions[2]!).length, 500, "never longer than the server takes");

  const boxes = ["", "typed", ""];
  const filled = rules.withText(boxes, 0, rules.recommendedText(questions[0]!));
  assert.deepEqual(filled, ["Yes, do it.", "typed", ""], "only box 1 changed");
  assert.deepEqual(boxes, ["", "typed", ""], "the old boxes are not touched");

  assert.deepEqual(rules.answersOf(["  a ", "   ", "c"]), [{ n: 1, text: "a" }, { n: 3, text: "c" }], "empty boxes send nothing, numbers follow the questions");
  const at = { project: "demo", run: "01KAAAAAAAAAAAAAAAAAAAAAAA" };
  assert.deepEqual(rules.askBody("send", at, ["a", ""]), { ...at, answers: [{ n: 1, text: "a" }] });
  assert.deepEqual(rules.askBody("now", at, ["a", ""]), { ...at, answers: [{ n: 1, text: "a" }], runNow: true });
  assert.deepEqual(rules.askBody("dismiss", at, ["a", "b"]), at, "Dismiss sends no answers, whatever is typed");
  assert.deepEqual(rules.earlierBody(at, ["r1", "r2"]), { ...at, runs: ["r1", "r2"] }, "the ids shown, nothing else");

  const ok = { ok: true as const, status: 200, started: false, count: null, run: null, host: null, message: null, runNowError: null, resumed: false, resumeError: null, id: null, at: null, pending: false };
  const started = rules.runNowNotice({ ...ok, run: "01KQQQQQQQQQQQQQQQQQQQQQQQ", host: "host-b", id: "01KIDIDIDIDIDIDIDIDIDIDIDI" });
  assert.equal(started.text, "Run QQQQQQQQ started on host-b.", "the design sentence, with the short run id");
  assert.equal(started.child, "01KQQQQQQQQQQQQQQQQQQQQQQQ");
  assert.equal(started.follow, undefined, "a started run needs no follower");
  const slow = rules.runNowNotice({ ...ok, pending: true, host: "host-b", id: "01KIDIDIDIDIDIDIDIDIDIDIDI", message: "host-b has not confirmed the start yet. It shows in Now when it starts." });
  assert.equal(slow.text, "host-b has not confirmed the start yet. It shows in Now when it starts.", "the server's sentence");
  assert.equal(slow.follow, "01KIDIDIDIDIDIDIDIDIDIDIDI", "the page follows the start");
  assert.equal(slow.child, undefined);
  const refused = rules.runNowNotice({ ...ok, host: "host-b", runNowError: "host-b did not start it: run 01KX is held." });
  assert.equal(refused.tone, "bad");
  assert.equal(refused.text, "host-b did not start it: run 01KX is held.", "the server's wording stays as it is");
  assert.equal(rules.runNowNotice({ ...ok, runNowError: "ssh to host-c failed" }).text, "The machine did not start it: ssh to host-c failed.", "any other error gets the same words");
  assert.equal(rules.refusedStartText("The host did not answer.", null, 0), "The host did not answer.", "a reply that never came is no refusal of the host");
  // Once the page follows the start, the line changes with it.
  assert.equal(rules.followedNotice(slow, undefined), slow);
  assert.equal(rules.followedNotice(slow, pollEntry("starting", null)), slow);
  assert.deepEqual([rules.followedNotice(slow, pollEntry("started", "01KRRRRRRRRRRRRRRRRRRRRRRR")).text, rules.followedNotice(slow, pollEntry("started", "01KRRRRRRRRRRRRRRRRRRRRRRR")).child], ["Run RRRRRRRR started on host-b.", "01KRRRRRRRRRRRRRRRRRRRRRRR"]);
  assert.equal(rules.followedNotice(slow, pollEntry("refused", null)).text, "host-b did not start it.");
  assert.equal(rules.followedNotice(slow, pollEntry("lost", null)).text, "No sign of this run on host-b after 15 minutes. Start it again from the ritual.");
  assert.equal(rules.runNowNotice(ok).tone, "ok");
});

/** One answer of `GET /api/pending` for the run-now start `x`. */
function pollEntry(state: "starting" | "started" | "refused" | "lost", run: string | null): PendingPollEntry {
  const entry: PendingPollEntry = { id: "x", state, host: "host-b", at: "2026-10-19T07:18:00.000Z", kind: "run-now", project: "demo", item: "daily" };
  if (run !== null) entry.run = run;
  return entry;
}

/** `size` answers of 500 characters. */
const longAnswers = (size: number): string[] => Array.from({ length: size }, () => "x".repeat(500));

test("the forms know when the answers together would not fit one request (the server reads 4096 characters)", () => {
  const at = { project: "demo", run: HELD };
  assert.equal(rules().isTooLong(rules().askBody("send", at, longAnswers(3))), false, "three long answers fit");
  assert.equal(rules().isTooLong(rules().askBody("send", at, longAnswers(10))), true, "ten do not");
  assert.equal(rules().isTooLong(rules().askBody("now", at, longAnswers(8))), true, "the run-now flag counts too");
  const hold = Array.from({ length: 10 }, (_, index) => ({ n: index + 1 }));
  assert.equal(rules().isTooLong(rules().heldBody(at, hold, longAnswers(10))), true);
  assert.equal(rules().isTooLong(rules().heldBody(at, hold, ["short"])), false);
  assert.equal(rules().BODY_LIMIT, 4096);
  assert.equal(rules().ANSWERS_TOO_LONG, "The answers are too long together. Shorten them.");
});

// --- the held run's answer form (0.80.0) ----------------------------------------------------

/** The demo project with the held run changed: more holds, or other questions. */
function heldContext(over: Partial<RunRow>): WebContext {
  const project = STATUS.projects[0]!;
  const runs = RUNS.map((row) => (row.run === HELD ? { ...row, ...over } : row));
  return {
    ...context,
    status: () => ({ ...STATUS, projects: [{ ...project, runs }] }),
    run: (name, run) => {
      const found = runs.find((candidate) => candidate.run === run);
      return name === "demo" && found !== undefined ? runDetail(found) : null;
    },
  };
}

test("a held card has a box per question of the hold, one Answer and resume button, no recommendation, and the commands behind a fold", async () => {
  const home = await readPage("/all", context);
  const card = cardOf(home, `held-${HELD}`);
  assert.equal([...card.matchAll(/<input id="held-[^"]+" class="st-input"/gu)].length, 2, "one box per question");
  assert.ok(card.includes(`for="held-${HELD}-1">Your answer to question 1</label>`) && card.includes(`for="held-${HELD}-2">Your answer to question 2</label>`));
  assert.match(card, /<button type="submit" class="st-btn st-btn-main"[^>]*disabled=""[^>]*>Answer and resume<\/button>/u, "off while every box is empty");
  assert.equal([...card.matchAll(/class="st-btn st-btn-main"/gu)].length, 1, "one button");
  for (const absent of ["Use recommendation", "Send answer", "Send and run now", "Dismiss", "Acknowledge", "Applies to the next run only"]) assert.equal(card.includes(absent), false, absent);
  assert.ok(card.includes("may I push &lt;script&gt;alert(1)&lt;/script&gt;?"), "the question as text");
  assert.ok(card.includes("Answer from a terminal") && card.includes(`darius run answer ${HELD} 1 &quot;your answer&quot; --project demo`), "the command fold stays");
  assertScriptsCarryNonce(home, "home with a held form");
});

test("the run page and the ritual page of a held run carry the form with the commands behind a fold; the loopback viewer gets the commands only", async () => {
  for (const path of [`/w/demo/runs/${HELD}`, "/w/demo/rituals/daily-report"]) {
    const page = await readPage(path, context);
    const needs = between(page, page.indexOf('<h2 class="label">Needs you</h2>'), page.length);
    assert.ok(needs.includes("Answer and resume"), path);
    assert.match(needs, /<summary>Answer from a terminal<\/summary>.*darius run answer \S+ 2 &quot;your answer&quot;/su, `${path}: the commands wait in a fold`);
    assert.ok(needs.indexOf("Answer and resume") < needs.indexOf("Answer from a terminal"), path);
    const local = await readPage(path, { ...context, canWrite: false });
    assert.equal(local.includes("Answer and resume"), false, `${path}: no form for the loopback viewer`);
    assert.equal(local.includes("<input"), false, path);
    assert.ok(local.includes(`darius run answer ${HELD} 2 &quot;your answer&quot; --project demo`), `${path}: the command stays`);
  }
  const homeLocal = await readPage("/all", { ...context, canWrite: false });
  assert.equal(cardOf(homeLocal, `held-${HELD}`).includes("Answer and resume"), false);
  assert.ok(cardOf(homeLocal, `held-${HELD}`).includes("which branch?"), "the questions still show");
});

test("after a second hold the form asks only the questions of the newest hold, numbered on", async () => {
  const ctx = heldContext({ questions: ["old one?", "old two?", "new one?", "new two?"], holdFrom: 2 });
  const home = await readPage("/all", ctx);
  const card = cardOf(home, `held-${HELD}`);
  const form = between(card, card.indexOf("<form"), card.indexOf("</form>"));
  assert.ok(form.includes("new one?") && form.includes("new two?"));
  assert.equal(form.includes("old one?"), false, "an earlier hold is not asked again");
  assert.ok(form.includes(`id="held-${HELD}-3"`) && form.includes(`id="held-${HELD}-4"`) && !form.includes(`id="held-${HELD}-1"`), "the boxes carry the real question numbers");
  const run = await readPage(`/w/demo/runs/${HELD}`, ctx);
  assert.equal(between(run, run.indexOf("<form"), run.indexOf("</form>")).includes("old one?"), false);
  const foldAt = run.indexOf("<summary>Answer from a terminal</summary>");
  const fold = between(run, foldAt, run.indexOf("</details>", foldAt));
  assert.ok(fold.includes(`darius run answer ${HELD} 3 &quot;your answer&quot;`) && fold.includes(`darius run answer ${HELD} 4 `), "the fold lists the current hold, with the real numbers");
  assert.equal(fold.includes("old one?") || fold.includes("old two?"), false, "not the earlier hold");
  const single = await readPage("/all", heldContext({ questions: ["only one?"], holdFrom: 0 }));
  assert.ok(cardOf(single, `held-${HELD}`).includes(">Your answer</label>"), "one question: no number in the label");
});

test("a held run without a question shows no form", async () => {
  const home = await readPage("/all", heldContext({ questions: [], holdFrom: 0 }));
  const card = cardOf(home, `held-${HELD}`);
  assert.equal(card.includes("<form"), false);
  assert.ok(card.includes("but it has no question. Resume or close it from the command line."));
});

test("the held form's rules: the current hold, the body Answer and resume posts, the notice", () => {
  const rules = askRules;
  assert.notEqual(rules.heldKey({ run: HELD, holdFrom: 0 }), rules.heldKey({ run: HELD, holdFrom: 2 }), "a second hold of the same run gets a fresh form");
  assert.equal(rules.heldKey({ run: HELD }), rules.heldKey({ run: HELD, holdFrom: 0 }), "no holdFrom is the first hold");
  assert.notEqual(rules.heldKey({ run: HELD, holdFrom: 2 }), rules.heldKey({ run: ASKS, holdFrom: 2 }));
  assert.deepEqual(rules.currentHold({ questions: ["a", "b", "c", "d"], holdFrom: 2 }), [{ n: 3, text: "c" }, { n: 4, text: "d" }]);
  assert.deepEqual(rules.currentHold({ questions: ["a", "b"] }), [{ n: 1, text: "a" }, { n: 2, text: "b" }], "no holdFrom: the first hold");
  const hold = rules.currentHold({ questions: ["a", "b", "c"], holdFrom: 1 });
  const at = { project: "demo", run: HELD };
  assert.deepEqual(rules.heldBody(at, hold, [" yes ", ""]), { ...at, answers: [{ n: 2, text: "yes" }], resume: true }, "numbers are the real ones; an empty box sends nothing");
  assert.deepEqual(rules.heldBody(at, hold, ["x", "y"]), { ...at, answers: [{ n: 2, text: "x" }, { n: 3, text: "y" }], resume: true });
  const ok = { ok: true as const, status: 200, started: false, count: null, run: null, host: null, message: null, runNowError: null, resumed: false, resumeError: null, id: null, at: null, pending: false };
  const went = rules.resumeNotice({ ...ok, resumed: true, run: HELD, host: "host-b" });
  assert.deepEqual([went.tone, went.text, went.child], ["ok", `Run ${HELD.slice(-8)} started on host-b.`, HELD]);
  const refused = rules.resumeNotice({ ...ok, host: "host-b", resumeError: "host-b did not start it: run is not held." });
  assert.deepEqual([refused.tone, refused.text], ["bad", "host-b did not start it: run is not held."]);
  const slow = rules.resumeNotice({ ...ok, pending: true, id: "01KIDIDIDIDIDIDIDIDIDIDIDI", host: "host-b", message: "host-b has not confirmed the start yet. It shows in Now when it starts." });
  assert.deepEqual([slow.text, slow.follow], ["host-b has not confirmed the start yet. It shows in Now when it starts.", "01KIDIDIDIDIDIDIDIDIDIDIDI"]);
});

// --- follow-up (0.48.0) -----------------------------------------------------------------

const PARENT = "01KPPPPPPPPPPPPPPPPPPPPPPP";
const CHILD = "01KQQQQQQQQQQQQQQQQQQQQQQQ";
const COMMAND = `pnpm -C tools cli fc --post 12 --confirm 'site <b>a</b>'`;
const WITH_COMMANDS: RunResult = {
  ...RESULT,
  questions: [{ text: "Post the fix to site-a?", recommendation: "Yes.", commands: [COMMAND, "git push origin main"] }, { text: "Rename the page?" }],
};

/** The asks run with a question that lists commands, and the readiness given; `calls` counts the readiness checks. */
function followUpContext(readiness: FollowUpReadiness, links: { followUpOf?: string; followUps?: string[]; origin?: RunOrigin } = {}): WebContext & { calls: string[] } {
  const base = asksContext(null);
  const calls: string[] = [];
  return {
    ...base,
    calls,
    run: (name, run) => {
      const detail = base.run(name, run);
      if (detail === null || run !== ASKS) return detail;
      const linked: RunDetail = { ...detail, result: WITH_COMMANDS, followUpOf: links.followUpOf ?? null, followUps: links.followUps ?? [] };
      if (links.origin !== undefined) linked.origin = links.origin;
      return linked;
    },
    followUp: (project, run) => {
      calls.push(`${project}/${run}`);
      return Promise.resolve(readiness);
    },
  };
}

// Since 0.98.0 the run page renders without the readiness check: the card asks `GET /api/run/follow-up/ready` after it
// mounts, so the server-side page holds the place of a certain card with one gem line and draws nothing for a possible one.
// The ready and off bodies of the card are client state; the rules are tested in test/web-follow-up-ready.test.ts, the
// endpoint there too, and the page without a wait in test/web-serve-run-fast.test.ts.

test("a question's command lines show as written, and the follow-up card holds its place with the busy gem", async () => {
  const ctx = followUpContext({ ready: true, host: "host-a", profile: "opus-skip", surface: "herdr", questions: [{ n: 1, commands: [COMMAND, "git push origin main"] }], items: [] });
  const page = await readPage(`/w/demo/runs/${ASKS}`, ctx);
  assert.deepEqual(ctx.calls, [], "0.98.0: the loader does not run the readiness check");
  assert.ok(page.includes("A yes runs, as written:"));
  assert.ok(page.includes("pnpm -C tools cli fc --post 12 --confirm &#x27;site &lt;b&gt;a&lt;/b&gt;&#x27;\ngit push origin main"), "the lines verbatim, as text");
  assert.equal(page.includes("<b>a</b>"), false, "a command line never becomes markup");
  const section = page.indexOf('<h2 class="label">Follow-up</h2>');
  const found = page.indexOf('<h2 class="label">What it found</h2>');
  assert.ok(section !== -1 && section < found, "the card follows the questions");
  const card = between(page, section, found);
  assert.match(textOf(card), /Checking whether a follow-up can start on testhost…/u, "the host of the page: the ritual has no pin");
  assert.match(card, /<svg[^>]*class="gem gem-busy"/u);
  assert.equal(textOf(card).includes("Start follow-up"), false, "no button before the check answers");
  assertScriptsCarryNonce(page, "run page with a follow-up card");
});

test("a ritual pinned to another host: the waiting line names that host", async () => {
  const base = followUpContext({ ready: false, host: "host-a", reason: "x" });
  const pinned: WebContext & { calls: string[] } = {
    ...base,
    status: () => {
      const status = base.status();
      const project = status.projects[0]!;
      const rituals = project.rituals.map((ritual) => Object.assign({}, ritual, { host: "host-b" }));
      return { ...status, projects: [{ ...project, rituals }] };
    },
  };
  const card = textOf(between(await readPage(`/w/demo/runs/${ASKS}`, pinned), 0, Number.MAX_SAFE_INTEGER));
  assert.match(card, /Checking whether a follow-up can start on host-b…/u);
  assert.deepEqual(pinned.calls, []);
});

test("a run without commands or proposals draws no Follow-up section before the check passes (no card that shows and vanishes)", async () => {
  const plainCtx = { ...asksContext(null), followUp: () => Promise.reject(new Error("the loader must not ask")) };
  const page = await readPage(`/w/demo/runs/${ASKS}`, plainCtx);
  assert.equal(page.includes('<h2 class="label">Follow-up</h2>'), false);
  assert.equal(textOf(page).includes("Checking whether a follow-up"), false);
});

test("a follow-up links its parent, and the parent lists its follow-ups", async () => {
  const off: FollowUpReadiness = { ready: false, host: "host-a", reason: "x" };
  const child = await readPage(`/w/demo/runs/${ASKS}`, followUpContext(off, { followUpOf: PARENT, origin: { kind: "follow-up", run: PARENT, who: "web:robin" } }));
  assert.match(child, new RegExp(`Follow-up of <a[^>]*href="/w/demo/runs/${PARENT}"[^>]*>${PARENT.slice(-8)}</a>, started by web:robin`, "u"));
  const parent = await readPage(`/w/demo/runs/${ASKS}`, followUpContext(off, { followUps: [CHILD] }));
  assert.match(textOf(parent), new RegExp(`Follow-ups${CHILD.slice(-8)}`, "u"));
  assert.ok(parent.includes(`href="/w/demo/runs/${CHILD}"`));
});

test("the run page shows the skill hash, 12 characters with the full value in the title, and no row without one", async () => {
  const hash = "0123456789abcdef".repeat(4);
  const withHash: WebContext = { ...context, run: (name, run) => (name === "demo" && run === DONE ? { ...runDetail(RUNS[2]!), skillHash: hash } : null) };
  const shown = await readPage(`/w/demo/runs/${DONE}`, withHash);
  assert.ok(shown.includes(`<code title="${hash}">${hash.slice(0, 12)}</code>`), "short code, full title");
  assert.match(textOf(shown), /Skill hash0123456789ab/u);
  const bare: WebContext = { ...context, run: (name, run) => (name === "demo" && run === DONE ? runDetail(RUNS[2]!) : null) };
  assert.equal((await readPage(`/w/demo/runs/${DONE}`, bare)).includes("Skill hash"), false);
});

test("a result without questions shows no question card and no ack command", async () => {
  const quiet: RunResult = { ...RESULT, status: "ok", questions: [], items: [], actions: [], metrics: [] };
  const ctx: WebContext = { ...context, run: (name, run) => (name === "demo" && run === DONE ? runDetail(RUNS[2]!, quiet) : null) };
  const page = await readPage(`/w/demo/runs/${DONE}`, ctx);
  assert.match(page, /<div class="card card-accent result-banner edge-ok"><span class="state-mark tone-ok">.*?Result ok<\/span>/su);
  for (const absent of ["Questions for you", "What it found", "What it changed", "darius run ack"]) assert.equal(page.includes(absent), false, absent);
});

test("a run that asks: an Asks you card on home, tags in the lists, and no page calls it complete", async () => {
  const ctx = asksContext(null);
  const home = await readPage("/all", ctx);
  assert.equal(headlineOf(home), "1 run to answer needs you.");
  assert.ok(home.includes('href="/all#needs"') && home.includes(`id="asks-${ASKS}"`), "the headline links the Needs you block, which holds the card");
  const card = cardOf(home, `asks-${ASKS}`);
  assert.ok(card.includes('class="att tone-wait"'), "a waiting card");
  assert.ok(card.includes("Waits for your answer"));
  assert.ok(card.includes(`href="/w/demo/runs/${ASKS}"`), "it opens the run");
  assert.ok(card.includes("Daily &lt;script&gt;alert(1)&lt;/script&gt; report"), "the ritual label");
  assert.ok(card.includes("asks you 1 question."), "the question count, in the sentence");
  assert.ok(card.includes('href="/w/demo"'), "the workspace is a link");
  assert.ok(card.includes("Delete the two old landing pages &lt;script&gt;alert(1)&lt;/script&gt; now?") && card.includes("Yes, delete them."), "the question and its recommendation");
  assert.equal(card.includes("darius run ack"), false, "the terminal command moved to the run page");
  assert.equal(home.includes('id="done-demo-daily-report"'), false, "the run shows once, not also under Done lately");
  assert.match(lookOf(await readPage("/rituals", ctx)), /<span class="state-mark tone-wait">.*?<span class="state-mark-word">Waits for your answer<\/span>/su, "Needs a look says so");
  assert.match(home, /<span class="places-need">1 needs you<\/span>/u, "Places counts the thing that needs you");

  const runs = await readPage("/runs", ctx);
  assert.ok(runs.includes('<span class="chip-x c-late">2 high open</span>'), "open high items");
  assert.ok(runs.includes('<span class="chip-x c-wait">1 question</span>'), "the question, waiting");
  assert.equal(runs.includes("critical open"), false, "no critical item is open");

  const ritual = await readPage("/w/demo/rituals/daily-report", ctx);
  assert.ok(ritual.includes('<h2 class="label">Needs you</h2>'), "the ritual page leads with the question");
  assert.ok(ritual.includes(`darius run ack ${ASKS} --answer 1=&quot;your answer&quot; --project demo`));
  assert.ok(ritual.includes('<div class="card card-accent edge-wait">'), "the latest report card waits");

  const project = await readPage("/w/demo", ctx);
  assert.match(project, /id="reports".*?<tr class="lt-row lt-rail tone-wait">.*?Waits for your answer/su, "the latest-report row waits, with a rail");
  for (const page of [home, runs, ritual, project]) assert.equal(page.includes(EVIL), false);
});

test("the ritual page shows what the next run gets: answers with their questions, dismissals folded with a count, open asks, lapsed answers (0.80.0)", async () => {
  const from = "01KJJJJJJJJJJJJJJJJJJJJJJJ";
  const older = "01KKKKKKKKKKKKKKKKKKKKKKKK";
  const handoff = {
    run: from,
    at: "2026-09-30T10:12:00.000Z",
    note: "Check post 7 again.",
    questions: [],
    operator: null,
    dismissed: null,
    answers: [
      { run: older, runAt: "2026-09-28T05:00:00.000Z", who: "web:owner", at: "2026-09-29T07:30:00.000Z", kind: "answer" as const, note: null, followUp: null, items: [{ n: 1, question: `Delete the card ${EVIL}?`, answer: "No, keep it" }, { n: 2, question: "Rename it?", answer: null }] },
      { run: "01KLLLLLLLLLLLLLLLLLLLLLLL", runAt: "2026-09-27T05:00:00.000Z", who: "web:owner", at: "2026-09-28T07:30:00.000Z", kind: "dismissed" as const, note: null, followUp: null, items: [] },
      { run: "01KMMMMMMMMMMMMMMMMMMMMMMM", runAt: "2026-09-26T05:00:00.000Z", who: "web:owner", at: "2026-09-27T07:30:00.000Z", kind: "dismissed" as const, note: null, followUp: null, items: [] },
    ],
    openAsks: [{ run: "01KNNNNNNNNNNNNNNNNNNNNNNN", at: "2026-09-30T05:00:00.000Z", questions: ["Publish the draft?", "Which date?"] }],
    lapsed: [{ run: "01KPPPPPPPPPPPPPPPPPPPPPPP", who: "web:owner", at: "2026-08-01T07:30:00.000Z" }],
  };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, handoff } : null) };
  const page = (await readPage("/w/demo/rituals/daily-report", ctx));
  const card = between(page, page.indexOf("Note for the next run"), page.indexOf('<h2 class="label">History</h2>'));
  assert.ok(card.includes("Check post 7 again."), "the latest run's note stays");
  assert.ok(card.includes("1 answer waits for the next run, oldest first"));
  assert.ok(card.includes("Delete the card &lt;script&gt;alert(1)&lt;/script&gt;?") && card.includes("No, keep it"), "the question and its answer, as text");
  assert.ok(card.includes("Answer:</span> none given"), "an empty answer says so");
  assert.ok(card.includes("web:owner, 29 Sep 09:30, on the run of 07:00"), "who, when, and which run (a time alone is today)");
  assert.ok(card.includes("<summary>2 dismissed asks</summary>"), "the dismissals fold with a count");
  assert.ok(card.includes("Still open, not answered") && card.includes("Publish the draft? / Which date?"));
  assert.ok(card.includes(`href="/w/demo/runs/01KNNNNNNNNNNNNNNNNNNNNNNN"`), "an open ask links its run");
  assert.ok(card.includes("An answer from web:owner on 1 Aug 09:30 lapsed unread and is not delivered."));
  assert.equal(page.includes(EVIL), false);
  assertScriptsCarryNonce(page, "ritual page with a handoff");

  const one = { ...handoff, answers: handoff.answers.slice(1, 2), openAsks: [], lapsed: [] };
  const quiet = await readPage("/w/demo/rituals/daily-report", { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, handoff: one } : null) });
  assert.ok(quiet.includes("<summary>1 dismissed ask</summary>"));
  assert.equal(quiet.includes("waits for the next run"), false);
  assert.equal(quiet.includes("Still open, not answered"), false);
  assert.equal(quiet.includes("lapsed unread"), false);
});

// --- the Acknowledge button (0.68.0) ------------------------------------------------------

/** The demo project with one failed run (`outcome`), acknowledged or not; the run shows on home, the run page and the ritual page. */
function failedContext(outcome: string, acknowledged: Acknowledgement | null): WebContext {
  const project = STATUS.projects[0]!;
  const row: RunRow = { ...runRow(FAILED, "closed", outcome), startedAt: "2026-09-28T08:10:00.000Z", acknowledged };
  const ritualRow = { ...project.rituals[0]!, heldRun: null, isDue: true, failedToday: { run: FAILED, acknowledged } };
  const runs = [row, RUNS[2]!];
  const status: HostStatus = { ...STATUS, projects: [{ ...project, rituals: [ritualRow], runs, vigils: [{ ...project.vigils[0]!, flagged: false }] }] };
  return {
    ...context,
    status: () => status,
    ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, row: ritualRow, runs } : null),
    run: (name, run) => {
      const found = runs.find((candidate) => candidate.run === run);
      return name === "demo" && found !== undefined ? runDetail(found) : null;
    },
  };
}

/** The Needs you row with `id` (0.145.0: an Attention card or a row of one), from its opening tag to the next row or the end of the block. */
function cardOf(home: string, id: string): string {
  const at = home.indexOf(`<li id="${id}"`);
  assert.notEqual(at, -1, `a card ${id}`);
  const ends = [home.indexOf('<li id="', at + 1), home.indexOf('<li class="att', at + 1), home.indexOf("</section>", at)].filter((end) => end !== -1);
  return between(home, at, Math.min(...ends));
}

const ACK_BUTTON = /<button type="submit" class="st-btn st-btn-small" aria-label="Acknowledge: [^"]*">Acknowledge<\/button>/u;

test("a question card carries the answer form and a failed card the Acknowledge button; a held card neither", async () => {
  const asks = await readPage("/all", asksContext(null));
  const asksCard = cardOf(asks, `asks-${ASKS}`);
  assert.equal(asksCard.includes("Acknowledge"), false, "a question card has Dismiss, no action, not Acknowledge");
  assert.equal(asksCard.includes("Add a note"), false, "the note fold is gone");
  assert.equal(asksCard.includes("Answer from a terminal"), false, "so is the terminal fold, for a viewer who can write");
  assert.ok(asksCard.includes("Dismiss, no action"));

  const failed = await readPage("/all", failedContext("failed", null));
  assert.match(cardOf(failed, "failed-demo-daily-report"), ACK_BUTTON, "the failed card");

  const held = await readPage("/all", context);
  assert.ok(held.includes(`id="held-${HELD}"`), "the held card is there");
  assert.equal(cardOf(held, `held-${HELD}`).includes("Acknowledge"), false, "a held run is answered and resumed, never acknowledged");
});

test("a failed card whose outcome the CLI would refuse (a refused start) has no Acknowledge button", async () => {
  const home = await readPage("/all", failedContext("refused", null));
  assert.ok(home.includes('id="failed-demo-daily-report"'), "it still needs the operator");
  assert.equal(cardOf(home, "failed-demo-daily-report").includes("Acknowledge"), false);
});

test("the run page and the ritual page carry the answer form with the command under it, and the failure card the button", async () => {
  const ask = await readPage(`/w/demo/runs/${ASKS}`, asksContext(null));
  const questions = between(ask, ask.indexOf('<h2 class="label">Questions for you</h2>'), ask.indexOf('<h2 class="label">What it found</h2>'));
  assert.ok(questions.includes("Or answer from a terminal:"), "the command stays");
  assert.ok(questions.includes("Send answer") && questions.includes("Send and run now") && questions.includes("Dismiss, no action"), "the three actions");
  assert.equal(questions.includes("Acknowledge"), false);
  assert.ok(questions.indexOf("Send answer") < questions.indexOf("Or answer from a terminal:"), "the form first, then the command");
  const ritual = await readPage("/w/demo/rituals/daily-report", asksContext(null));
  const needs = between(ritual, ritual.indexOf('<h2 class="label">Needs you</h2>'), ritual.length);
  assert.ok(needs.includes("Send answer") && needs.includes("Send and run now"), "the ritual page's question card");

  for (const path of [`/w/demo/runs/${FAILED}`, "/w/demo/rituals/daily-report"]) {
    const page = await readPage(path, failedContext("failed", null));
    const next = between(page, page.indexOf("What happens next"), page.length);
    assert.match(next, ACK_BUTTON, path);
    assert.ok(next.indexOf("Seen it:") < next.search(ACK_BUTTON), `${path}: under "Seen it:"`);
    assert.ok(next.includes(`darius run ack ${FAILED} --project demo`), `${path}: the command stays`);
  }
  assertScriptsCarryNonce(await readPage(`/w/demo/runs/${FAILED}`, failedContext("failed", null)), "run page with an Acknowledge button");
});

test("the loopback viewer sees no Acknowledge button, a line that says why, and the terminal commands (canWrite false)", async () => {
  const asks: WebContext = { ...asksContext(null), canWrite: false };
  const failed: WebContext = { ...failedContext("failed", null), canWrite: false };
  const pages: [string, WebContext, string][] = [
    ["/all", asks, `darius run ack ${ASKS} --answer 1=&quot;your answer&quot; --project demo`],
    [`/w/demo/runs/${ASKS}`, asks, `darius run ack ${ASKS} --answer 1=&quot;your answer&quot; --project demo`],
    ["/w/demo/rituals/daily-report", asks, `darius run ack ${ASKS} --answer 1=&quot;your answer&quot; --project demo`],
    [`/w/demo/runs/${FAILED}`, failed, `darius run ack ${FAILED} --project demo`],
    ["/w/demo/rituals/daily-report", failed, `darius run ack ${FAILED} --project demo`],
  ];
  for (const [path, ctx, command] of pages) {
    const page = await readPage(path, ctx);
    assert.equal(page.includes("Acknowledge"), false, `${path}: no button`);
    assert.equal(page.includes("Add a note"), false, `${path}: no note fold`);
    assert.ok(page.includes("this page was opened from this machine"), `${path}: a line says why there is no button`);
    assert.ok(page.includes(command), `${path}: the command stays`);
  }
  const failedHome = await readPage("/all", failed);
  assert.ok(failedHome.includes('id="failed-demo-daily-report"'), "the failed card is still there");
  assert.equal(failedHome.includes("Acknowledge"), false);
  assert.ok(failedHome.includes("this page was opened from this machine"), "the failed card says why too");
});

test("an acknowledged run has no button: the card is plain and the run page says who", async () => {
  const seen = { at: "2026-09-28T08:30:00.000Z", who: "owner", note: null };
  const answered = asksContext({ ...seen, note: "no, keep them" });
  const failed = failedContext("failed", seen);
  const cases = [
    ["/all", answered, "Answered by owner at 10:30: no, keep them."],
    [`/w/demo/runs/${ASKS}`, answered, "Answered by owner at 10:30: no, keep them."],
    ["/all", failed, "Acknowledged by owner at 10:30."],
    [`/w/demo/runs/${FAILED}`, failed, "Acknowledged by owner at 10:30."],
    ["/w/demo/rituals/daily-report", failed, "Acknowledged by owner at 10:30."],
  ] as const;
  for (const [path, ctx, said] of cases) {
    const page = await readPage(path, ctx);
    assert.ok(page.includes(said), `${path}: the page rendered and says who`);
    assert.equal(page.includes("Acknowledge</button>"), false, `${path}: nothing left to acknowledge`);
  }
});

test("the ritual page says when the operator chose not to act on the questions (0.68.0)", async () => {
  const from = "01KJJJJJJJJJJJJJJJJJJJJJJJ";
  const handoff = { run: from, at: "2026-09-30T10:12:00.000Z", note: null, questions: [{ text: "Delete the card?" }], operator: null, dismissed: { who: "web:owner", at: "2026-09-30T11:00:00.000Z" }, answers: [], openAsks: [], lapsed: [] };
  const ctx: WebContext = { ...context, ritual: (name, slug) => (name === "demo" && slug === "daily-report" ? { ...RITUAL, handoff } : null) };
  const page = textOf(await readPage("/w/demo/rituals/daily-report", ctx));
  assert.ok(page.includes("web:owner saw the questions and chose not to act on them. The next run is told not to act on them or ask them again."));
  assert.equal(page.includes("Your answer,"), false, "the handoff shows no operator answer (the held form's label has no comma)");
});

test("an answered result: the decision replaces the command, home is quiet, the tag says answered", async () => {
  const ctx = asksContext({ at: "2026-09-28T08:30:00.000Z", who: "owner", note: `yes, delete ${EVIL}` });
  const page = await readPage(`/w/demo/runs/${ASKS}`, ctx);
  assert.ok(page.includes("Answered by owner at 10:30: yes, delete &lt;script&gt;alert(1)&lt;/script&gt;."), "who, when and the decision");
  assert.equal(page.includes("darius run ack"), false, "no command once answered");
  assert.ok(page.includes('<div class="card next">'), "the question card is quiet: a plain card, no Attention and no answer form");
  assert.equal(page.includes('class="att tone-wait"'), false, "nothing waits any more");
  assert.ok(page.includes("Complete</span>"), "the run is complete again");
  assert.equal(page.includes(EVIL), false);

  const home = await readPage("/all", ctx);
  assert.equal(headlineOf(home), "Nothing needs you.");
  assert.equal(home.includes(`id="asks-`), false);
  assert.match(home, /Done lately.*<li id="done-demo-daily-report" class="rw">.*Answered by owner at 10:30/su, "a plain Done lately row with the decision");
  assert.equal(home.includes('class="count tone-wait"'), false, "no badge");

  const runs = await readPage("/runs", ctx);
  assert.ok(runs.includes('<span class="chip-x c-idle">1 question, answered</span>'), "answered, in words and without the waiting tone");
});

test("the app can be installed, get push notices and open offline: manifest, icons, service worker, offline page, and the links to them", async () => {
  const client = join(import.meta.dirname, "..", "web", "build", "client");
  const manifest: { start_url: string; display: string; icons: { src: string; sizes: string; purpose: string }[] } = JSON.parse(readFileSync(join(client, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`), ["192x192 any", "512x512 any", "512x512 maskable"]);
  for (const icon of manifest.icons) assert.ok(existsSync(join(client, icon.src)), icon.src);
  for (const file of ["apple-touch-icon.png", "badge-72.png"]) assert.ok(existsSync(join(client, file)), file);
  const worker = readFileSync(join(client, "sw.js"), "utf8");
  for (const event of ["push", "notificationclick"]) assert.match(worker, new RegExp(`addEventListener\\("${event}"`, "u"), event);
  assert.match(worker, /addEventListener\("fetch"/u, "the worker keeps the last copy of each page (test/web-sw.test.ts holds its rules)");
  assert.match(readFileSync(join(client, "offline.html"), "utf8"), /No connection, and no saved page yet\./u, "the page for a first open with no connection");
  const home = await readPage("/all", context);
  assert.match(home, /<link [^>]*rel="manifest" href="\/manifest.webmanifest"/u);
  assert.match(home, /<link [^>]*rel="apple-touch-icon" href="\/apple-touch-icon.png"/u);
  assert.match(home, /<div class="conn-slot" role="status"><\/div>/u, "the live region of the connection strip is in the page, empty while connected");
  assert.match(home, /"routeDiscovery":\{"mode":"initial"/u, "the whole route manifest ships with the page, so the worker can save every route's files");
});

test("Coming up and Waiting on an event: dated vigils join the agenda, event vigils wait apart, the same on both pages", async () => {
  const project = STATUS.projects[0]!;
  const dated = { slug: "dated", title: "Dated soak", state: "armed", verdict: null, flagged: false, lastOutcome: null, due: "2026-09-28", until: "the next batch", lastFailure: null, failKind: null, paused: false, pausedUntil: null };
  const event = { slug: "event", title: "Event soak", state: "armed", verdict: null, flagged: false, lastOutcome: null, due: null, until: `the first deploy ${EVIL}`, lastFailure: null, failKind: null, paused: false, pausedUntil: null };
  const busy: HostStatus = { ...STATUS, projects: [{ ...project, vigils: [dated, event] }] };
  const read = async (path: string): Promise<string> => (await (await handler(new Request(`http://darius.test${path}`), { ...context, status: () => busy })).text()).replaceAll("<!-- -->", "");
  for (const path of ["/vigils", "/w/demo/vigils"]) {
    const body = await read(path);
    const coming = between(body, body.indexOf('id="coming-up"'), body.indexOf('id="waiting"'));
    assert.ok(coming.includes("Dated soak") && coming.includes("waits for: the next batch"), `${path}: the dated vigil is in Coming up`);
    assert.equal(coming.includes("Event soak"), false, `${path}: the event vigil is not`);
    const waiting = between(body, body.indexOf('id="waiting"'), body.length);
    assert.ok(waiting.includes("Event soak") && waiting.includes("the first deploy &lt;script&gt;"), `${path}: the event vigil waits, as text`);
    assert.equal(waiting.includes(EVIL), false, `${path}: store text stays text`);
  }
  assert.match(await read("/all"), /<a [^>]*href="\/vigils#coming-up"[^>]*>1 vigil due<\/a>/u, "the calm line counts the vigils that are late or due today, not the one that waits on an event");
});

test("a flagged vigil row names the failed step and why, and links to the vigil page (0.85.0)", async () => {
  const body = (await get("/w/demo/vigils")).body.replaceAll("<!-- -->", "");
  const row = between(body, body.indexOf('id="vigil-soak"'), body.indexOf("</li>", body.indexOf('id="vigil-soak"')));
  assert.ok(row.includes('href="/w/demo/vigils/soak"'), "the row links to the vigil page");
  assert.ok(row.includes("Check broken") && row.includes("step 1 failed, exit 1, 06:31"), "the word and the note, on the host clock");
  assert.equal(row.includes("last check failed"), false);
  const waiting = { ...SOAK, slug: "pending", title: "Pending soak", due: null, until: "the batch", failKind: "pending", lastFailure: { ...SOAK_FAILURE, failKind: "pending" } } as const;
  const paused = { ...SOAK, slug: "snoozed", title: "Snoozed soak", flagged: false, due: null, until: "the batch", lastFailure: null, failKind: null, paused: true, pausedUntil: "2026-10-20" };
  const busy: HostStatus = { ...STATUS, projects: [{ ...STATUS.projects[0]!, vigils: [waiting, paused] }] };
  const read = (await (await handler(new Request("http://darius.test/w/demo/vigils"), { ...context, status: () => busy })).text()).replaceAll("<!-- -->", "");
  const rail = between(read, read.indexOf('id="waiting"'), read.length);
  assert.ok(rail.includes("Pending") && rail.includes("step 1 failed, exit 1, 06:31"), "an event vigil that waits says Pending");
  assert.ok(rail.includes("Paused until 20 Oct"), "a paused vigil says until when");
});

test("the vigil page: the failure block, the output as text in a pre, the last sweeps and the checklist (0.85.0)", async () => {
  const page = await get("/w/demo/vigils/soak");
  assert.equal(page.status, 200);
  assertScriptsCarryNonce(page.body, "/w/demo/vigils/soak");
  const text = page.body.replaceAll("<!-- -->", "");
  assert.deepEqual(crumbsOf(page.body).map((step) => step.text), ["Workspaces", "demo", "Vigils", "Guard soak"]);
  assert.ok(text.includes("Why flagged") && text.includes("Last sweeps"));
  const plain = text.replaceAll(/<[^>]+>/gu, "");
  for (const part of ["Step 1: the page", "fail, exit 1.", "Commandcurl -sf http://localhost/", "Expectedexit 0", "Machinehost-a", "Check broken: the check itself failed"]) assert.ok(plain.includes(part), part);
  const pre = /<pre class="code-block">(.*?)<\/pre>/su.exec(text)?.[1] ?? "";
  assert.ok(pre.includes("curl: (22) the page said &lt;b&gt;bold&lt;/b&gt; &amp; &quot;more&quot;"), "the output is text in a pre");
  assert.ok(pre.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "HTML-looking output is escaped");
  assert.equal(text.includes(EVIL), false, "no store text becomes markup");
  assert.equal(text.includes("<b>bold</b>"), false);
  assert.ok(plain.includes("failed, broken") && plain.includes("held"), "the sweeps list their outcome and kind");
  assert.ok(plain.includes("Check the page"), "the checklist is there");
  assert.ok(plain.includes("Activity") && plain.includes("Checked by timer: failed"), "the vigil page has its Activity section");
  assert.ok(plain.includes("Paused by web:robin until 20 Oct:"), "a pause reads with a short date");
});

test("the vigil page of a vigil that is not flagged has no failure block; an older sweep says the Command comes from the body; unknown vigils answer 404 (0.85.0)", async () => {
  const quiet: WebContext = { ...context, vigil: () => ({ ...VIGIL, row: { ...SOAK, flagged: false, lastFailure: null, failKind: null }, failure: null, sweeps: [], closedReason: "done" }) };
  const calm = (await (await handler(new Request("http://darius.test/w/demo/vigils/soak"), quiet)).text()).replaceAll("<!-- -->", "");
  assert.equal(calm.includes("Why flagged"), false);
  assert.ok(calm.includes("This vigil has not been swept yet.") && calm.includes("Closed because: done"));
  const old: WebContext = { ...context, vigil: () => ({ ...VIGIL, failure: { ...VIGIL.failure!, source: "body", outputTail: null } }) };
  const text = (await (await handler(new Request("http://darius.test/w/demo/vigils/soak"), old)).text()).replaceAll("<!-- -->", "");
  assert.ok(text.includes("did not record Command and Expected") && text.includes("The output is not stored on this machine."));
  assert.equal((await get("/w/demo/vigils/ghost")).status, 404);
  assert.equal((await get("/w/ghost/vigils/soak")).status, 404);
});

test("the vigil page of a vigil only the legacy .tracker holds has a disabled Check now and says why (0.87.0)", async () => {
  const legacy: WebContext = { ...context, vigil: () => ({ ...VIGIL, row: { ...SOAK, legacy: true }, failure: null, sweeps: [], body: [] }) };
  const page = (await (await handler(new Request("http://darius.test/w/demo/vigils/soak"), legacy)).text()).replaceAll("<!-- -->", "");
  assert.ok(page.includes("only in the old .tracker folder"), "the page says why there is no check");
  assert.match(page, /<button[^>]*disabled[^>]*>[^<]*Check now/u, "the button is off");
});

// --- the information architecture (0.39.0, reworked 0.63.0): scopes, Places, tabs, settings -------------

const SETTINGS_COOKIE = "darius-settings";

/** A page read with a settings cookie, the way the browser sends it. */
async function readWith(path: string, settings: Record<string, string>, status: HostStatus = STATUS): Promise<{ status: number; body: string; location: string | null }> {
  const cookie = `${SETTINGS_COOKIE}=${encodeURIComponent(new URLSearchParams(settings).toString())}`;
  const response = await handler(new Request(`http://darius.test${path}`, { headers: { Cookie: cookie } }), { ...context, status: () => status });
  return { status: response.status, body: (await response.text()).replaceAll("<!-- -->", ""), location: response.headers.get("location") };
}

/** A second workspace and the self-test one, next to demo. */
function threeWorkspaces(): HostStatus {
  const demo = STATUS.projects[0]!;
  const other = { ...demo, name: "atlas", rituals: [], runs: [], vigils: [], checkout: null };
  const selftest = { ...demo, name: "darius-selftest", rituals: [], runs: [], vigils: [{ slug: "st", title: "Self-test vigil", state: "open", verdict: null, flagged: true, lastOutcome: "failed", due: "2026-09-27", until: null, lastFailure: null, failKind: null, paused: false, pausedUntil: null }], checkout: null };
  return { ...STATUS, projects: [demo, other, selftest] };
}

/** The status and the location of a request that is not followed. */
async function redirectOf(path: string): Promise<[number, string | null]> {
  const response = await handler(new Request(`http://darius.test${path}`), context);
  return [response.status, response.headers.get("location")];
}

test("the old addresses redirect with a 301 to the workspace forms; the query stays", async () => {
  assert.deepEqual(await redirectOf("/p/demo"), [301, "/w/demo"]);
  assert.deepEqual(await redirectOf("/p/ghost"), [301, "/w/ghost"], "the redirect does not look the workspace up; the new address answers 404");
  assert.deepEqual(await redirectOf("/p/demo/rituals/daily-report"), [301, "/w/demo/rituals/daily-report"]);
  assert.deepEqual(await redirectOf(`/p/demo/runs/${DONE}`), [301, `/w/demo/runs/${DONE}`]);
  assert.deepEqual(await redirectOf(`/runs/demo/${DONE}`), [301, `/w/demo/runs/${DONE}`]);
  assert.deepEqual(await redirectOf("/p/my%20project/rituals/a%20b"), [301, "/w/my%20project/rituals/a%20b"]);
  assert.deepEqual(await redirectOf("/runs?project=demo"), [301, "/w/demo/runs"]);
  assert.deepEqual(await redirectOf("/runs?project=demo&state=failed&imported=1"), [301, "/w/demo/runs?state=failed&imported=1"]);
  assert.deepEqual(await redirectOf("/findings?project=demo"), [301, "/w/demo/findings"]);
  assert.deepEqual(await redirectOf("/findings?project=demo&view=all&ritual=daily-report&severity=high"), [301, "/w/demo/findings?view=all&ritual=daily-report&severity=high"]);
  assert.equal((await get("/runs?project=")).status, 200, "an empty project is no filter");
  assert.equal((await get("/w/ghost")).status, 404);
  assert.equal((await get("/w/demo/rituals/daily-report")).status, 200);
});

test("/ is a 302 to the default workspace, or to /all when there is none", async () => {
  const status = threeWorkspaces();
  const plain = await readWith("/", {}, status);
  assert.deepEqual([plain.status, plain.location], [302, "/all"]);
  const set = await readWith("/", { ws: "demo" }, status);
  assert.deepEqual([set.status, set.location], [302, "/w/demo"]);
  const ghost = await readWith("/", { ws: "gone" }, status);
  assert.deepEqual([ghost.status, ghost.location], [302, "/all"], "a default that this host does not have is ignored");
});

/** The opening tag of the first link to an address, or null. */
function linkTo(body: string, href: string): string | null {
  return [...body.matchAll(/<a\b[^>]*>/gu)].map((match) => match[0]).find((tag) => tag.includes(` href="${href}"`)) ?? null;
}

/** The demo workspace with its ritual late by a day and nothing held. */
function lateStatus(status: HostStatus = STATUS): HostStatus {
  const [demo, ...rest] = status.projects;
  return { ...status, projects: [{ ...demo!, rituals: [{ ...demo!.rituals[0]!, heldRun: null }] }, ...rest] };
}

/** The inside of the nav with an aria-label, or "" when the page has none. */
function navOf(body: string, label: string): string {
  const from = body.indexOf(`<nav aria-label="${label}"`);
  return from === -1 ? "" : body.slice(from, body.indexOf("</nav>", from));
}

/** The opening tag of the one-line row of a workspace in Places, or null. */
function scopeRow(places: string, href: string): string | null {
  return [...places.matchAll(/<a\b[^>]*>/gu)].map((match) => match[0]).find((tag) => tag.includes("places-ws") && tag.includes(` href="${href}"`)) ?? null;
}

/** The addresses of the links in a piece of HTML, in order. */
function hrefsOf(html: string): string[] {
  return [...html.matchAll(/href="([^"]+)"/gu)].map((match) => match[1] ?? "");
}

test("the frame: a drawer button naming the scope, Places, and six tabs: Overview, Vigils, Rituals, Findings, Candles, Milestones", async () => {
  const { body } = await readWith("/w/demo", {}, lateStatus());
  assert.match(body, /<details data-menu="true" class="drawer"><summary class="topbar">.*?<span class="topbar-cap">Workspace<\/span><span class="topbar-now">demo<\/span>/u, "the top bar is the drawer button");
  assert.equal(body.includes("Sections"), false, "no section tabs under a top bar any more");
  assert.equal(body.includes("<footer"), false, "no footer");
  assert.equal(body.includes('class="gear'), false, "no gear in a bar");
  const tabs = navOf(body, "Tabs");
  assert.deepEqual(hrefsOf(tabs), ["/w/demo", "/w/demo/vigils", "/w/demo/rituals", "/w/demo/findings", "/w/demo/candles", "/w/demo/milestones"], "the six tabs in order, no Runs");
  assert.ok(linkTo(tabs, "/w/demo")?.includes('aria-current="page"'), "the Overview tab is lit on the Overview");
  assert.equal([...tabs.matchAll(/aria-current/gu)].length, 1, "one tab is lit");
  const all = await get("/milestones");
  const allTabs = navOf(all.body, "Tabs");
  assert.deepEqual(hrefsOf(allTabs), ["/all", "/vigils", "/rituals", "/findings", "/candles", "/milestones"], "the tabs of all workspaces have plain addresses");
  assert.ok(linkTo(allTabs, "/milestones")?.includes('aria-current="page"'), "the Milestones tab is lit");
  // The badges: vigils due today or late, rituals late.
  const rituals = await readWith("/rituals", {}, lateStatus());
  assert.match(navOf(rituals.body, "Tabs"), /<span class="state-mark tone-late state-mark-badge" title="1 late">/u, "the ritual is one day late");
  assert.ok(linkTo(navOf(rituals.body, "Tabs"), "/rituals")?.includes('aria-current="page"'), "the Rituals tab is lit");
  assert.equal(rituals.body.includes("due today or late"), false, "no vigil is due today or late");
  assert.match(navOf(rituals.body, "Tabs"), /<span class="state-mark tone-wait state-mark-badge" title="3 open findings">/u, "the Findings tab counts the open findings: needs-you (2) plus open (3 in all), the number of the calm line");
});

test("the host line says \"this machine\" for the loopback viewer, and the name of any other viewer as it is", async () => {
  const local = textOf(await readPage("/all", { ...context, viewer: "this host" }));
  assert.ok(local.includes("seen by this machine."), "the loopback viewer is this machine");
  assert.equal(local.includes("seen by this host"), false, "the app does not say host");
  assert.ok(textOf(await readPage("/all", context)).includes("seen by owner on phone."), "a tailnet viewer keeps its name");
});

test("both navs are in the HTML: the tab bar for a phone and Places for a desktop; the host line ends Places", async () => {
  const { body } = await readWith("/w/demo", {}, lateStatus());
  assert.ok(body.indexOf('aria-label="Places"') !== -1 && body.indexOf('aria-label="Tabs"') !== -1);
  const places = navOf(body, "Places");
  const hostLine = places.slice(places.indexOf('class="places-foot"'));
  assert.match(hostLine.replaceAll(/<[^>]+>/gu, ""), /testhost, darius [^,]+, updated \d\d:\d\d, seen by [^.]+\./u, "host, version, time, viewer");
  assert.ok(places.indexOf('class="places-foot"') > places.indexOf('class="places-tree"'), "the foot follows the tree");
});

test("Places: Overview, Machines, Workspaces, each workspace on one line; only the workspace you are in opens to its eight places, one lit", async () => {
  const status = threeWorkspaces();
  const { body } = await readWith("/w/demo/rituals", {}, status);
  const places = navOf(body, "Places");
  const names = [...places.matchAll(/<span class="places-name">([^<]+)<\/span>/gu)].map((match) => match[1]);
  assert.deepEqual(names.slice(0, 3), ["Overview", "Machines", "Workspaces"], "the three primary rows come first");
  assert.deepEqual(names.slice(-2), ["Profiles", "Settings"], "the foot holds Profiles and Settings");
  const demo = names.indexOf("demo");
  assert.deepEqual(names.slice(demo, demo + 9), ["demo", "Overview", "Vigils", "Rituals", "Findings", "Candles", "Milestones", "Runs", "Activity"], "the workspace you are in opens to its eight places");
  assert.ok(names.includes("atlas") && !names.includes("darius-selftest"), "the self-test workspace is not listed");
  assert.equal(names.filter((name) => name === "Vigils").length, 1, "the Overview branch is closed");
  assert.ok(linkTo(places, "/all") !== null && linkTo(places, "/w/atlas") !== null, "a workspace row opens its Overview");
  assert.ok(scopeRow(places, "/w/demo")?.includes("places-ws open"), "the workspace you are in is open");
  assert.equal(scopeRow(places, "/w/atlas")?.includes("open"), false, "another is not");
  assert.ok(linkTo(places, "/w/demo/rituals")?.includes('aria-current="page"'), "the Rituals row is lit");
  assert.equal([...places.matchAll(/aria-current="page"/gu)].length, 1, "one row is lit");
  assert.match(places, /<span class="places-need">2 need you<\/span>/u, "the Overview row counts what needs you");
  assert.match(places, /<span class="state-mark tone-wait state-mark-badge" title="2 need you">/u, "a workspace row and the section rows carry the counts");
  assert.doesNotMatch(places, /all clear/u, "a quiet workspace has no line of its own");
  assert.match(scopeRow(places, "/w/atlas") ?? "", /title="atlas: [A-Z]/u, "the health word is in the title");
  assert.deepEqual(hrefsOf(places.slice(places.indexOf('class="places-foot"'))).slice(0, 2), ["/profiles", "/settings"]);
  assert.equal(body.includes('class="topbar-dot"'), false, "no red square: the workspace you are in is the one that needs you");
  const other = await readWith("/w/atlas", {}, status);
  assert.ok(other.body.includes('class="topbar-dot"'), "a red square on the button when another workspace needs you");
  const all = await readWith("/all", {}, status);
  assert.equal(all.body.includes('class="topbar-dot"'), false, "All workspaces already holds every workspace");
});

test("the lit row of Places follows the page: a run lights its item's section, a page in no workspace lights its own row", async () => {
  const lit = (body: string): string[] => [...navOf(body, "Places").matchAll(/<a\b[^>]*aria-current="page"[^>]*href="([^"]+)"/gu)].map((match) => match[1] ?? "");
  const litTabs = (body: string): string[] => [...navOf(body, "Tabs").matchAll(/<a\b[^>]*aria-current="page"[^>]*href="([^"]+)"/gu)].map((match) => match[1] ?? "");
  const ritualRun = await get(`/w/demo/runs/${DONE}`);
  assert.deepEqual(lit(ritualRun.body), ["/w/demo/rituals"], "a ritual run lights Rituals");
  assert.deepEqual(litTabs(ritualRun.body), ["/w/demo/rituals"]);
  const runs = await get("/w/demo/runs");
  assert.deepEqual(lit(runs.body), ["/w/demo/runs"], "the Runs list lights Runs");
  assert.deepEqual(litTabs(runs.body), [], "Runs is not a tab");
  const ritual = await get("/w/demo/rituals/daily-report");
  assert.deepEqual(lit(ritual.body), ["/w/demo/rituals"]);
  const milestone = await get("/w/demo/milestones/M7");
  assert.deepEqual(litTabs(milestone.body), ["/w/demo/milestones"]);
  const machine = await get("/machines/testhost");
  assert.deepEqual(lit(machine.body), ["/machines"], "a machine page lights Machines");
  assert.deepEqual(litTabs(machine.body), [], "no tab on a page in no workspace");
  assert.deepEqual(lit((await get("/workspaces")).body), ["/workspaces"], "Workspaces lights its row");
  assert.deepEqual(lit((await get("/settings/backups")).body), ["/settings"], "every settings tab lights Settings");
});

test("a page in no workspace points the tabs at the last scope (the cookie darius_scope), and opens no branch of Places", async () => {
  const status = threeWorkspaces();
  const read = async (path: string, scope: string | null): Promise<string> => {
    const headers = scope === null ? undefined : { Cookie: `darius_scope=${encodeURIComponent(scope)}` };
    return (await (await handler(new Request(`http://darius.test${path}`, { headers }), { ...context, status: () => status })).text()).replaceAll("<!-- -->", "");
  };
  const atlas = await read("/machines", "atlas");
  assert.deepEqual(hrefsOf(navOf(atlas, "Tabs")), ["/w/atlas", "/w/atlas/vigils", "/w/atlas/rituals", "/w/atlas/findings", "/w/atlas/candles", "/w/atlas/milestones"]);
  assert.doesNotMatch(navOf(atlas, "Places"), /places-ws open|href="\/vigils"/u, "no workspace is open, and the Overview branch is closed");
  assert.match(atlas, /<span class="topbar-cap">darius<\/span><span class="topbar-now">Machines<\/span>/u, "the top bar names the page");
  assert.deepEqual(hrefsOf(navOf(await read("/profiles", "*"), "Tabs")), ["/all", "/vigils", "/rituals", "/findings", "/candles", "/milestones"], "* is all workspaces");
  const ghost = await read("/settings", "gone");
  assert.equal(hrefsOf(navOf(ghost, "Tabs"))[0], "/all", "a workspace this host lacks is ignored: no default, so all workspaces");
  const withDefault = await readWith("/machines", { ws: "demo" }, status);
  assert.equal(hrefsOf(navOf(withDefault.body, "Tabs"))[0], "/w/demo", "no cookie: the default workspace");
  assert.equal(hrefsOf(navOf((await get("/nope")).body, "Tabs"))[0], "/all", "an unknown path has no scope: the last one");
});

test("an error page offers a way back to the last scope", async () => {
  const response = await handler(new Request("http://darius.test/nope", { headers: { Cookie: "darius_scope=demo" } }), context);
  const body = (await response.text()).replaceAll("<!-- -->", "");
  assert.match(body, /<a class="act-btn[^"]*" href="\/w\/demo"[^>]*>Back to demo/u, "the button goes to the Overview of the last scope");
  assert.ok(body.includes("Back to demo"));
  assert.ok((await get("/nope")).body.includes("Back to All workspaces"));
});

test("a section page covers one scope: a workspace, or all of them", async () => {
  const status = threeWorkspaces();
  const extra = { ...status.projects[1]!, rituals: [{ ...status.projects[0]!.rituals[0]!, slug: "atlas-ritual", title: "Atlas ritual", heldRun: null }], vigils: [{ slug: "av", title: "Atlas vigil", state: "open", verdict: null, flagged: false, lastOutcome: null, due: "2026-09-29", until: null, lastFailure: null, failKind: null, paused: false, pausedUntil: null }] };
  const two: HostStatus = { ...status, projects: [status.projects[0]!, extra, status.projects[2]!] };
  const one = await readWith("/w/demo/rituals", {}, two);
  assert.ok(one.body.includes("Daily &lt;script&gt;") && !one.body.includes("Atlas ritual"), "one workspace: only its rituals");
  const everything = await readWith("/rituals", {}, two);
  assert.ok(everything.body.includes("Atlas ritual") && everything.body.includes("Daily &lt;script&gt;"), "all workspaces: every ritual");
  assert.ok(everything.body.includes("<span>All workspaces</span>"), "the head names the scope");
  const vigils = await readWith("/w/atlas/vigils", {}, two);
  assert.ok(vigils.body.includes("Atlas vigil") && !vigils.body.includes("Guard soak"), "vigils of one workspace");
  assert.equal(vigils.body.includes("Self-test vigil"), false, "never the self-test workspace");
});

test("showSelftest hides the self-test workspace from Places, the badges and the all-workspaces lists", async () => {
  const status = threeWorkspaces();
  const off = await readWith("/vigils", {}, status);
  assert.equal(off.body.includes("Self-test vigil"), false, "no row in the all-workspaces list");
  assert.equal(off.body.includes('<span class="places-name">darius-selftest</span>'), false, "not in Places");
  assert.equal(off.body.includes("due today or late"), false, "not in the badge");
  assert.equal(headlineOf((await readWith("/all", {}, status)).body), "1 run to answer and 1 flagged vigil need you.", "not in the headline");
  assert.ok(navOf((await readWith("/all", {}, status)).body, "Places").includes("Self-test:"), "its line stays in the host line of Places");
  const on = await readWith("/vigils", { selftest: "1" }, status);
  assert.ok(on.body.includes("Self-test vigil"), "the row shows");
  assert.ok(on.body.includes('<span class="places-name">darius-selftest</span>'), "it is in Places");
  assert.match(on.body, /<span class="state-mark tone-wait state-mark-badge" title="1 due today or late">/u, "it counts");
  assert.equal(headlineOf((await readWith("/all", { selftest: "1" }, status)).body), "1 run to answer and 2 flagged vigils need you.", "and needs you");
  assert.equal((await readWith("/w/darius-selftest", {}, status)).status, 200, "its own address always works");
});

test("/all is always all workspaces, whatever the default workspace is", async () => {
  const status = threeWorkspaces();
  const plain = await readWith("/all", {}, status);
  assert.match(plain.body, /<span class="topbar-cap">All workspaces<\/span><span class="topbar-now">Overview<\/span>/u, "no default: all workspaces");
  const set = await readWith("/w/demo", { ws: "demo" }, status);
  assert.match(set.body, /<span class="topbar-now">demo<\/span>/u, "the default workspace");
  assert.ok(set.body.includes("/home/test/demo"), "it is the workspace Overview, with its checkout");
  assert.ok(linkTo(set.body, "/all") !== null, "all workspaces have an address of their own");
  const all = await readWith("/all", { ws: "demo" }, status);
  assert.match(all.body, /<span class="topbar-now">Overview<\/span>/u);
  assert.equal(headlineOf(all.body), "1 run to answer and 1 flagged vigil need you.");
  const ghost = await readWith("/all", { ws: "gone" }, status);
  assert.match(ghost.body, /<span class="topbar-now">Overview<\/span>/u, "a default that this host does not have is ignored");
});

test("the page of this machine holds Store and disks: strip, machine facts, projects, a link to the backups, and no backup controls", async () => {
  const page = await get("/machines/testhost");
  assert.equal(page.status, 200);
  const body = page.body;
  for (const text of ["Store and disks", "sync-bucket", "Machine", "Projects and syncs", "since backup", "Last backup"]) {
    assert.ok(body.includes(text), `the page of this machine shows: ${text}`);
  }
  assert.equal(body.includes("more than one bucket"), false, "no warning while the machines agree");
  for (const text of ["Back up now", "Snapshots", "Test the bucket", "Delete in bucket", "bk-secret", "DARIUS_SNAPSHOT_ENDPOINT"]) {
    assert.equal(body.includes(text), false, `the page of this machine leaves out: ${text}`);
  }
  assert.ok(linkTo(body, "/settings/backups") !== null, "the pill and the notice link to the backups");
  assert.match(body, /<a\b[^>]*href="\/settings\/backups"[^>]*>(?:(?!<\/a>).)*since backup/u, "the since backup pill is a link");
  assert.ok(body.includes("One thing blocks backups."), "the backup problem shows as a one line notice");
  assert.equal(body.includes(EVIL), false, "store text never becomes a tag");
  assert.equal(body.includes(SECRET), false, "no secret on the page");
  assert.ok(linkTo(navOf(body, "Places"), "/machines")?.includes('aria-current="page"'), "the Machines row of Places is lit");
  assert.equal((await get("/machines/host-b")).body.includes("Store and disks"), false, "only the page of this machine has it");
  const moved = await get("/status");
  assert.equal(moved.status, 301, "the old Status page is a redirect");
  assert.equal(moved.headers.get("location"), "/machines/testhost");
  assertScriptsCarryNonce(body, "/machines/testhost");
});

/** The opening tag of the link in the settings tab row that goes to an address, or null. */
function settingsTab(body: string, href: string): string | null {
  const from = body.indexOf('aria-label="Settings sections"');
  if (from === -1) return null;
  return linkTo(body.slice(from, body.indexOf("</nav>", from)), href);
}

test("the settings tabs: a row of five, one lit, the other tabs' content not drawn", async () => {
  const general = (await get("/settings")).body;
  const hrefs = [...general.slice(general.indexOf('aria-label="Settings sections"')).matchAll(/href="([^"]+)"/gu)].slice(0, 5).map((match) => match[1]);
  assert.deepEqual(hrefs, ["/settings", "/settings/notifications", "/settings/backups", "/settings/keys", "/settings/about"], "the five tabs in order");
  assert.ok(settingsTab(general, "/settings")?.includes('aria-current="page"'), "General is lit on /settings");
  assert.equal(settingsTab(general, "/settings/backups")?.includes("aria-current"), false, "Backups is not lit on /settings");
  for (const text of ["Appearance", "Default workspace"]) assert.ok(general.includes(text), `General shows: ${text}`);
  for (const text of ["Back up now", "Test the bucket", "Seen by"]) assert.equal(general.includes(text), false, `General leaves out: ${text}`);

  const backups = (await get("/settings/backups")).body;
  assert.ok(settingsTab(backups, "/settings/backups")?.includes('aria-current="page"'), "Backups is lit on /settings/backups");
  assert.equal(settingsTab(backups, "/settings")?.includes("aria-current"), false, "General is not lit under it");
  assert.ok(linkTo(navOf(backups, "Places"), "/settings")?.includes('aria-current="page"'), "the Settings row of Places is lit on a settings tab");
  for (const text of ["Appearance", "Default workspace", "Seen by"]) assert.equal(backups.includes(text), false, `Backups leaves out: ${text}`);

  const notifications = (await get("/settings/notifications")).body;
  assert.ok(settingsTab(notifications, "/settings/notifications")?.includes('aria-current="page"'), "Notifications is lit");
  assert.equal(notifications.includes("Back up now"), false, "the backup controls stay on their own tab");
});

test("the backups tab: an env-locked field, no secret, the controls", async () => {
  const page = await get("/settings/backups");
  assert.equal(page.status, 200);
  const body = page.body;
  for (const text of ["Backups", "Back up now", "Snapshots", "this machine", "not on this machine", "bucket", "darius-testhost-20260928T070000Z.tar.gz", "50 MiB", "Delete here", "Delete in bucket", "Set by the environment", "DARIUS_SNAPSHOT_ENDPOINT", "Reset to default", "saved on this machine", "Remove the saved key", "Test the bucket", "Set these with environment variables", "DARIUS_SNAPSHOT_SECRET_ACCESS_KEY", "/home/test/.config/darius/web.env", "tar -xzf", "Copies go to bucket"]) {
    assert.ok(body.includes(text), `the backups tab shows: ${text}`);
  }
  const input = (id: string): string => [...body.matchAll(/<input\b[^>]*>/gu)].map((match) => match[0]).find((tag) => tag.includes(`id="${id}"`)) ?? "";
  for (const text of ["Dead-man ping", "Ping address"]) assert.ok(body.includes(text), `the backups tab shows: ${text}`);
  assert.match(input("bk-set-ping_url"), /value="https:\/\/hc\.example\.com\/\.\.\."/u, "the ping address shows in its masked form");
  assert.doesNotMatch(input("bk-set-ping_url"), /\bdisabled\b/u, "a saved ping address stays editable");
  assert.match(input("bk-set-endpoint"), /\bdisabled\b/u, "the endpoint is set by the environment, so its field is disabled");
  assert.doesNotMatch(input("bk-set-bucket"), /\bdisabled\b/u, "a saved field stays editable");
  assert.match(input("bk-secret"), /type="password"/u, "the secret field is a password field");
  assert.match(input("bk-secret"), /autoComplete="off"|autocomplete="off"/u, "the browser is told not to remember it");
  assert.doesNotMatch(input("bk-secret"), /\bvalue="[^"]/u, "the secret field is never prefilled");
  assert.equal(body.includes(SECRET), false, "no secret on the page");
  assert.equal(body.includes(EVIL), false, "store text never becomes a tag");
  assert.ok(body.includes("the folder is not writable &lt;script&gt;alert(1)&lt;/script&gt;"), "a problem shows, escaped");
  assert.match(body, /<button(?![^>]*\bdisabled\b)[^>]*>Back up now<\/button>/u, "the Back up now button is on while nothing runs");
  const secretAt = body.indexOf('id="bk-secret"');
  assert.ok(secretAt !== -1 && body.lastIndexOf("<form", secretAt) === -1, "the key pair sits in no form, so an early Enter cannot send the secret in a URL");
  assertScriptsCarryNonce(body, "/settings/backups");
});

/** The settings row around the control with this id: from its opening tag to the next row. */
function settingRow(body: string, id: string): string {
  const at = body.indexOf(`id="${id}"`);
  const starts = [...body.matchAll(/<div class="st-row(?: st-row-inline)?">/gu)].map((match) => match.index);
  const start = starts.findLast((index) => index < at) ?? 0;
  const end = starts.find((index) => index > at);
  return body.slice(start, end);
}

test("the backups tab: a marker only where a value is not the default", async () => {
  const body = (await get("/settings/backups")).body.replaceAll("<!-- -->", "");
  for (const id of ["bk-set-region", "bk-set-keep", "bk-set-dir", "bk-set-prefix"]) {
    const row = settingRow(body, id);
    assert.ok(row.includes(`id="${id}"`), `${id}: the row is found`);
    assert.equal(row.includes("st-mark"), false, `${id}: a default value carries no marker`);
    assert.equal(/\bdefault\b/iu.test(row.replace(/Reset to default/gu, "")), false, `${id}: no "default" badge`);
  }
  const bucket = settingRow(body, "bk-set-bucket");
  assert.ok(bucket.includes("Saved here") && bucket.includes("Reset to default"), "a value saved here says so and can be reset");
  const endpoint = settingRow(body, "bk-set-endpoint");
  assert.ok(endpoint.includes("Set by the environment") && endpoint.includes("DARIUS_SNAPSHOT_ENDPOINT"), "an environment value names its variable");
  assert.equal(endpoint.includes("Reset to default"), false, "an environment value cannot be reset here");
});

test("the backups tab: the remote copy says at once whether there is one", async () => {
  const set = (await get("/settings/backups")).body.replaceAll("<!-- -->", "");
  assert.ok(set.includes("Copies go to bucket"), "a remote copy shows its bucket in the summary");
  assert.match(set, /<div id="[^"]+" hidden="">/u, "the remote fields start folded");
  assert.match(set, /aria-expanded="false"[^>]*>Change<\/button>/u, "one button opens them");

  const none: BackupsStatus = { ...BACKUPS, remoteConfigured: false, remote: null, settings: { ...BACKUPS.settings, endpoint: { value: "", source: "default" }, bucket: { value: "", source: "default" } } };
  const response = await handler(new Request("http://darius.test/settings/backups"), { ...context, backups: () => none });
  const body = (await response.text()).replaceAll("<!-- -->", "");
  assert.ok(body.includes("No remote copy set up. Snapshots stay on this machine only."), "no remote copy is said plainly");
  assert.match(body, /aria-expanded="false"[^>]*>Set up a remote copy<\/button>/u, "the button offers to set one up");
  assert.equal(body.includes(">Test the bucket</button>"), false, "no bucket test without a bucket");
});

/** The ways to close a finding on a page: the button of an open row, and the "Close finding" fold of a row that needs you (0.145.0). */
function count(body: string): number {
  return body.split('aria-label="Close the finding').length - 1 + (body.match(/att-foot-sum">Close finding</gu) ?? []).length;
}

test("the findings page: the view, project, ritual and severity filters, closed and fixed rows without a Close button, store text as text", async () => {
  const needs = await get("/findings");
  assert.ok(needs.body.includes("Tax rate missing") && needs.body.includes("Broken"), "the default view lists what needs you");
  assert.equal(needs.body.includes("Old banner"), false);
  assert.equal(count(needs.body), 2, "a Close button on each");
  const open = await get("/findings?view=open");
  assert.ok(open.body.includes("Old banner") && open.body.includes("Old feed") && open.body.includes(">Stale<"));
  assert.equal(open.body.includes("Shut thing"), false);
  const all = await get("/findings?view=all");
  assert.ok(all.body.includes("Shut thing") && all.body.includes("Done thing"));
  assert.equal(count(all.body), 4, "no Close button on a closed or a fixed finding");
  assert.ok(all.body.includes("Closed by web:op on 27 Sep: known"), "the row says who closed it, and when");
  assert.equal(all.body.split("Reopen the finding: ").length - 1, 1, "a Reopen button on the closed finding only");
  assert.equal(needs.body.includes("Reopen the finding"), false);
  const severe = await get("/findings?view=open&severity=critical");
  assert.ok(severe.body.includes("Tax rate missing") && !severe.body.includes("Old banner"));
  const none = await get("/w/demo/findings?ritual=nothing");
  assert.ok(none.body.includes("No finding matches this filter."));
  const quiet = await handler(new Request("http://darius.test/findings"), { ...context, findings: () => Promise.resolve([]) });
  assert.ok((await quiet.text()).includes("Nothing needs you."));
  const strip = (await get("/all")).body.replaceAll("<!-- -->", "");
  assert.match(strip, /href="\/findings"[^>]*>\d+ open findings<\/a>/u, "the calm line counts the open findings, the number of the Findings badge, and opens the page");
  assert.match((await get("/w/demo")).body.replaceAll("<!-- -->", ""), /href="\/w\/demo\/findings"/u);
  assert.ok((await get("/vigils")).body.includes('href="/findings"'), "the Findings tab");
});

test("the run page shows an item's key and the needs-code state", async () => {
  const result: RunResult = {
    v: 1,
    status: "attention",
    summary: "one thing",
    metrics: [],
    items: [{ key: "link-12", title: "Broken link", severity: "high", state: "needs-code" }],
    questions: [],
    actions: [],
  };
  const response = await handler(new Request(`http://darius.test/w/demo/runs/${DONE}`), { ...context, run: (project, run) => (project === "demo" && run === DONE ? runDetail(RUNS[2]!, result) : null) });
  const body = (await response.text()).replaceAll("<!-- -->", "");
  assert.ok(body.includes("needs code") && body.includes("key link-12"));
});

const lib = await import("../web/app/lib/findings.ts");
const view = await import("../web/app/lib/view.ts");
const askRules = await import("../web/app/lib/ask.ts");
const rules = (): typeof askRules => askRules;

test("findings filter logic: views, narrowing, facet options, addresses and words", () => {
  const read = (search: string) => lib.readQuery(new URLSearchParams(search));
  assert.deepEqual(read(""), lib.DEFAULT_QUERY);
  assert.deepEqual(read("view=bogus&severity=bogus"), lib.DEFAULT_QUERY, "unknown values read as no filter");
  const keys = (query: string) => lib.filterFindings(FINDINGS, read(query)).map((row) => row.key);
  assert.deepEqual(keys(""), ["link-12", "tax-1"]);
  assert.deepEqual(keys("view=open"), ["link-12", "tax-1", "banner-3", "feed-9"]);
  assert.equal(keys("view=all").length, 6);
  assert.deepEqual(keys("view=all&severity=low"), ["feed-9"]);
  assert.deepEqual(keys("view=all&ritual=other"), []);
  assert.deepEqual(keys("view=all&project=demo&ritual=daily-report&severity=critical"), ["tax-1"]);
  const query = read("view=open");
  assert.deepEqual([lib.viewCount(FINDINGS, query, "needs-you"), lib.viewCount(FINDINGS, query, "open"), lib.viewCount(FINDINGS, query, "all")], [2, 4, 6]);
  assert.deepEqual(lib.facetOptions(FINDINGS, query, "severity"), ["critical", "high", "medium", "low"], "worst first, only those in the view");
  assert.deepEqual(lib.facetOptions(FINDINGS, read("severity=low"), "severity"), ["critical", "high", "low"], "a chosen value stays; the others come from the other filters");
  assert.deepEqual(lib.facetOptions(FINDINGS, read(""), "ritual"), ["daily-report"]);
  assert.equal(lib.findingsHref(null, lib.DEFAULT_QUERY), "/findings");
  assert.equal(lib.findingsHref("demo", { view: "open", project: "", ritual: "daily-report", severity: "high" }), "/w/demo/findings?view=open&ritual=daily-report&severity=high");
  assert.equal(lib.filterText(read("view=open&project=demo&severity=high"), null), "Open findings in demo, severity high, worst first.");
  assert.equal(lib.filterText(read(""), "demo"), "Findings that need you in demo, worst first.");
  assert.deepEqual([lib.emptyText(read("")), lib.emptyText(read("view=open")), lib.emptyText(read("severity=low"))], ["Nothing needs you.", "No open findings.", "No finding matches this filter."]);
});

/** The opening tags of the links inside the `Filter` nav of a page, as [href, tag]. */
function filterLinks(body: string): [string, string][] {
  const from = body.indexOf('aria-label="Filter"');
  const nav = body.slice(from, body.indexOf("</nav>", from));
  return [...nav.matchAll(/<a\b[^>]*>/gu)].map((match): [string, string] => [/href="([^"]+)"/u.exec(match[0])?.[1] ?? "", match[0]]);
}

test("on the all-workspaces Findings and Runs pages the chip row is Workspace, and each chip changes scope", async () => {
  const status = threeWorkspaces();
  const atlas = status.projects[1]!;
  const withAtlas: HostStatus = { ...status, projects: [status.projects[0]!, { ...atlas, runs: [{ ...RUNS[2]!, run: "01KHHHHHHHHHHHHHHHHHHHHHHH" }] }, status.projects[2]!] };
  const ctx: WebContext = { ...context, status: () => withAtlas, findings: () => Promise.resolve([...FINDINGS, finding("atlas-1", { project: "atlas", severity: "high", status: "needs-you", state: "needs-code" })]) };
  const read = async (path: string): Promise<string> => (await (await handler(new Request(`http://darius.test${path}`), ctx)).text()).replaceAll("<!-- -->", "");
  const findings = await read("/findings?view=open");
  assert.ok(findings.includes('aria-label="Workspace"') && !findings.includes('aria-label="Project"'), "the row is named Workspace");
  const chips = new Set(filterLinks(findings).map(([link]) => link));
  assert.ok(chips.has("/w/demo/findings?view=open") && chips.has("/w/atlas/findings?view=open"), "a chip opens the findings of that workspace, and keeps the view");
  assert.ok(filterLinks(findings).some(([link, tag]) => link === "/findings?view=open" && tag.includes('aria-current="true"')), "all workspaces is the lit chip");
  const workspace = await read("/w/atlas/findings");
  assert.equal(workspace.includes('aria-label="Workspace"'), false, "a workspace page has no workspace row");
  const runs = await read("/runs?state=failed");
  assert.ok(runs.includes('aria-label="Workspace"') && !runs.includes('aria-label="Project"'));
  const links = new Set(filterLinks(runs).map(([link]) => link));
  assert.ok(links.has("/runs?state=failed") && links.has("/w/demo/runs?state=failed") && links.has("/w/atlas/runs?state=failed"), "the chips keep the state filter and change scope");
  const one = await read("/w/atlas/runs");
  assert.equal(one.includes('aria-label="Workspace"'), false, "no workspace row inside a workspace");
  assert.ok(filterLinks(one).some(([link]) => link === "/w/atlas/runs?state=failed"), "the state chips stay in the workspace");
});

/** The part of a page from one section's opening tag to the next section. */
function sectionOf(body: string, id: string): string {
  const from = body.indexOf(`id="${id}"`);
  assert.ok(from !== -1, `the page has a section ${id}`);
  const next = body.indexOf("<section", from);
  return body.slice(from, next === -1 ? undefined : next);
}

function homesStatus(): HostStatus {
  const demo = STATUS.projects[0]!;
  const atlas = { ...demo, name: "atlas", rituals: [{ ...demo.rituals[0]!, slug: "sweep", title: "Atlas sweep", heldRun: null, overdueDays: 0, isDue: false, nextDue: "2026-10-02" }], runs: [], vigils: [], checkout: null };
  const spaced = { ...demo, name: "my shop", rituals: [], runs: [], vigils: [], checkout: null };
  const broken = { ...demo, name: "broken", rituals: [], runs: [], vigils: [], checkout: null, error: "cannot read the store" };
  const selftest = { ...demo, name: "darius-selftest", rituals: [], runs: [], vigils: [], checkout: null };
  return { ...STATUS, projects: [demo, atlas, spaced, broken, selftest] };
}

test("/all lists the workspaces that need you, most first, five at most, each with a working link, and ends with the rest", async () => {
  const status = homesStatus();
  const { body } = await readWith("/all", {}, status);
  const list = sectionOf(body, "workspaces");
  assert.ok(body.indexOf('id="needs"') < body.indexOf('id="workspaces"'), "after Needs you");
  assert.ok(list.includes("Workspaces that need you"));
  const names = [...list.matchAll(/<a class="lt-title lt-link"[^>]*>([^<]*)<\/a>/gu)].map((match) => match[1]);
  assert.deepEqual(names, ["demo", "broken"], "needs first (demo 2, broken 1); the quiet ones and the self-test workspace are not rows");
  assert.match(list, /<span class="term-text">1 run to answer<\/span>/u, "the Why is the parts of its need-you count");
  assert.match(list, /state-mark tone-bad state-mark-ink"><svg [^>]*>.*?<\/svg><span class="state-mark-word">1 unreadable store<\/span>/su, "an unreadable workspace says so in a state mark");
  assert.match(list, /<a href="\/workspaces"[^>]*>and 2 more workspaces<\/a>/u, "the rest is one link to the Workspaces page");
  assert.equal(/class="lt-title lt-link"[^>]*>darius-selftest/u.test(list), false);
  for (const link of ["/w/demo", "/w/broken", "/w/atlas", "/w/my%20shop"]) {
    const page = await readWith(link, {}, status);
    assert.equal(page.status, 200, `${link} opens`);
  }
  for (const link of ["/w/demo", "/w/broken"]) assert.ok(linkTo(list, link)?.includes('class="lt-title lt-link"'), `${link} is the name of a row`);
});

test("/all with no workspace says how to link one", async () => {
  const { body } = await readWith("/all", {}, { ...STATUS, projects: [] });
  assert.ok(sectionOf(body, "workspaces").includes("No workspace is linked on this machine. Run <code>darius link</code> in a checkout."));
});

test("/all with workspaces that need nothing is one link to the Workspaces page", async () => {
  const { body } = await readWith("/all", {}, { ...STATUS, projects: [{ ...STATUS.projects[0]!, rituals: [], runs: [], vigils: [], candles: { lit: 0 } }] });
  assert.match(sectionOf(body, "workspaces"), /<a href="\/workspaces"[^>]*>All 1 workspace, none needs you<\/a>/u);
});

test("a workspace Overview has no Workspaces list; its facts end the rail and All runs opens its runs", async () => {
  const { body } = await readWith("/w/demo", {}, homesStatus());
  assert.equal(body.includes('id="workspaces"'), false);
  const rail = body.slice(body.indexOf('<aside class="board-rail">'));
  const facts = rail.indexOf("sec-facts");
  assert.ok(facts !== -1, "the facts are in the rail");
  assert.ok(facts > rail.indexOf('class="health'), "below the health line");
  assert.ok(rail.slice(facts).includes("/home/test/demo") && rail.slice(facts).includes("at most report mode") && rail.slice(facts).includes("synced"));
  assert.equal(body.slice(0, body.indexOf('<aside class="board-rail">')).includes("/home/test/demo"), false, "nothing of it under the verdict");
  assert.ok(body.includes('id="recent"'), "the recent runs are a block of the Overview");
  assert.equal(body.includes(">and "), false, "a list that shows everything has no 'and n more' link");
  const demo = homesStatus().projects[0]!;
  const runs = Array.from({ length: 7 }, (_, index) => ({ ...RUNS[2]!, run: `01KMORE${String(index).padStart(19, "0")}` }));
  const many = await readWith("/w/demo", {}, { ...homesStatus(), projects: [{ ...demo, runs }] });
  assert.ok(many.body.includes(">and 2 more runs<"), "five recent runs show, the rest is one link");
  assert.ok(linkTo(many.body, "/w/demo/runs")?.length, "and it opens the runs of the workspace");
});

// --- the navigation crawl (0.63.0): every link a page offers leads somewhere real ---------------------

const crawlPaths = await import("../web/app/lib/paths.ts");

/** Decode the entities React writes into an attribute. */
function unescapeAttribute(value: string): string {
  return value.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}

/** The addresses of the links in a piece of HTML, entities decoded. */
function anchorsOf(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*?\shref="([^"]*)"/gu)].map((match) => unescapeAttribute(match[1] ?? ""));
}

/** The inside of main, or "". */
function mainOf(body: string): string {
  const from = body.indexOf("<main");
  return from === -1 ? "" : body.slice(from, body.indexOf("</main>", from));
}

/** Every id in a page. */
function idsOf(body: string): Set<string> {
  return new Set([...body.matchAll(/\sid="([^"]+)"/gu)].map((match) => unescapeAttribute(match[1] ?? "")));
}

/** The scope a page belongs to: its own, or the one in the cookie for a page with none. */
function crawlScopeOf(path: string, cookieScope: string): string | null {
  const place = crawlPaths.placeOf(new URL(path, "http://darius.test").pathname);
  return place.kind === "host" || place.kind === "unknown" ? cookieScope : place.scope;
}

interface Crawl {
  path: string;
  /** How many tabs must be lit, and the address of the lit one when it is one. */
  lit: string | null;
}

const CRAWL: Crawl[] = [
  { path: "/all", lit: "/all" },
  { path: "/w/demo", lit: "/w/demo" },
  { path: "/w/demo/rituals", lit: "/w/demo/rituals" },
  { path: "/w/demo/findings?view=all", lit: "/w/demo/findings" },
  { path: "/w/demo/runs", lit: null },
  { path: "/w/demo/rituals/daily-report", lit: "/w/demo/rituals" },
  { path: `/w/demo/runs/${DONE}`, lit: "/w/demo/rituals" },
  { path: `/w/demo/runs/${HELD}`, lit: "/w/demo/rituals" },
  { path: "/w/demo/milestones/M7", lit: "/w/demo/milestones" },
  { path: "/machines", lit: null },
  { path: "/machines/testhost", lit: null },
  { path: "/machines/host-b", lit: null },
  { path: "/workspaces", lit: null },
  { path: "/settings/backups", lit: null },
  { path: "/profiles", lit: null },
  { path: "/nope", lit: null },
];

test("the navigation crawl: every link in Places, Tabs, Breadcrumb and main leads to a real page in the same scope", async () => {
  const status = threeWorkspaces();
  const request = (path: string): Promise<Response> => handler(new Request(`http://darius.test${path}`, { headers: { Cookie: "darius_scope=demo" } }), { ...context, status: () => status });
  const pages = new Map<string, { status: number; body: string; location: string | null }>();
  const read = async (path: string): Promise<{ status: number; body: string; location: string | null }> => {
    const known = pages.get(path);
    if (known !== undefined) return known;
    const response = await request(path);
    const page = { status: response.status, body: (await response.text()).replaceAll("<!-- -->", ""), location: response.headers.get("location") };
    pages.set(path, page);
    return page;
  };
  const checked = new Set<string>();

  for (const { path, lit } of CRAWL) {
    const { body } = await read(path);
    const places = navOf(body, "Places");
    const tabs = navOf(body, "Tabs");
    const crumbs = navOf(body, "Breadcrumb");
    const scope = crawlScopeOf(path, "demo");

    for (const [region, html] of [["Places", places], ["Tabs", tabs], ["Breadcrumb", crumbs], ["main", mainOf(body)]] as const) {
      for (const address of anchorsOf(html)) {
        if (/^(?:https?:|mailto:)/u.test(address)) continue;
        const target = address.startsWith("#") ? path.split("#")[0]! : address.split("#")[0]!;
        const fragment = address.includes("#") ? decodeURIComponent(address.slice(address.indexOf("#") + 1)) : "";
        const key = `${path} ${region} ${address}`;
        if (checked.has(key)) continue;
        checked.add(key);
        let landed = await read(target);
        // 1) 200, or a 301 to a URL that answers 200.
        if (landed.status === 301) {
          assert.ok(landed.location !== null, `${key}: a 301 names a place`);
          landed = await read(landed.location);
        }
        assert.equal(landed.status, 200, `${key}: the link answers 200`);
        // 2) a #fragment is an id on the page it opens.
        if (fragment !== "") assert.ok(idsOf(landed.body).has(fragment), `${key}: #${fragment} is an id on ${target}`);
      }
    }

    // 3) tabs and breadcrumbs keep the scope of the page (host and error pages: the cookie scope). A trail starts at Workspaces or Machines, in no scope.
    for (const [region, html] of [["Tabs", tabs], ["Breadcrumb", crumbs]] as const) {
      for (const address of anchorsOf(html)) {
        const place = crawlPaths.placeOf(address.split(/[?#]/u)[0]!);
        if (region === "Breadcrumb" && place.kind === "host") continue;
        assert.equal(place.scope, scope, `${path} ${region} ${address}: the scope stays ${scope ?? "All workspaces"}`);
      }
    }

    // 4) one lit tab, or none.
    const litTabs = [...tabs.matchAll(/<a\b[^>]*aria-current="page"[^>]*\shref="([^"]+)"|<a\b[^>]*\shref="([^"]+)"[^>]*aria-current="page"/gu)].map((match) => match[1] ?? match[2] ?? "");
    assert.deepEqual(litTabs, lit === null ? [] : [lit], `${path}: the lit tab`);
    assert.ok(tabs !== "", `${path}: the tab bar is there`);

    // 5) Places lists every workspace but the self-test one, and opens only the one the page is in (none on a page in no workspace).
    const rows = [...places.matchAll(/<a\b[^>]*places-ws[^>]*>/gu)].map((match) => match[0]);
    const scopeHrefs = rows.map((row) => /\shref="([^"]+)"/u.exec(row)?.[1] ?? "");
    assert.deepEqual(new Set(scopeHrefs), new Set(["/w/demo", "/w/atlas"]), `${path}: Places lists each workspace, not the self-test one`);
    const open = rows.filter((row) => row.includes("places-ws open")).map((row) => /\shref="([^"]+)"/u.exec(row)?.[1]);
    const own = crawlPaths.placeOf(new URL(path, "http://darius.test").pathname).scope;
    assert.deepEqual(open, own === null ? [] : [crawlPaths.href({ to: "overview", ws: own })], `${path}: Places opens the workspace the page is in`);
    assert.equal([...places.matchAll(/aria-current="page"/gu)].length, path === "/nope" ? 0 : 1, `${path}: one row is lit`);
  }
  assert.ok(checked.size > 100 && [...checked].some((key) => key.includes("#")), "the crawl follows many links, fragments among them");
});

test("the crawl reads the scope from the cookie on a host page, and a section page ignores it", async () => {
  const status = threeWorkspaces();
  const read = async (path: string, scope: string): Promise<string> => (await (await handler(new Request(`http://darius.test${path}`, { headers: { Cookie: `darius_scope=${scope}` } }), { ...context, status: () => status })).text()).replaceAll("<!-- -->", "");
  assert.equal(anchorsOf(navOf(await read("/machines", "atlas"), "Tabs"))[0], "/w/atlas");
  assert.equal(anchorsOf(navOf(await read("/w/demo/vigils", "atlas"), "Tabs"))[0], "/w/demo", "the page wins over the cookie");
});

// --- proposals and follow-ups (0.69.0) ---------------------------------------------------------

const PROPOSING: RunResult = {
  v: 1,
  status: "attention",
  summary: "Two pages could rank better.",
  metrics: [],
  questions: [],
  actions: [],
  items: [
    {
      key: "post-12/title",
      title: "Title misses the main query",
      severity: "medium",
      state: "needs-decision",
      target: "post 12",
      proposal: { current: `Old <b>title</b>\nline two`, proposed: `New title ${EVIL}`, why: "The query is missing.", effect: "Rank 8 to top 5." },
    },
    { key: "post-40/intro", title: "Intro is thin", severity: "low", state: "needs-decision", proposal: { proposed: "A longer intro" } },
  ],
};

const PROPOSALS_READY: FollowUpReadiness = {
  ready: true,
  host: "host-a",
  profile: "opus-skip",
  surface: "headless",
  questions: [],
  items: [
    { key: "post-12/title", title: "Title misses the main query" },
    { key: "post-40/intro", title: "Intro is thin" },
  ],
};

/** The asks run with a result that proposes and asks nothing, with the readiness given. */
function proposingContext(readiness: FollowUpReadiness, children: RunDetail["children"] = []): WebContext {
  const base = asksContext(null);
  return {
    ...base,
    run: (name, run) => {
      const detail = base.run(name, run);
      if (detail === null || run !== ASKS) return detail;
      return { ...detail, result: PROPOSING, followUps: children.map((child) => child.row.run), children };
    },
    followUp: () => Promise.resolve(readiness),
  };
}

test("a run that proposes and asks nothing holds a Follow-up place before the items, with no questions", async () => {
  const page = await readPage(`/w/demo/runs/${ASKS}`, proposingContext(PROPOSALS_READY));
  assert.equal(page.includes('<h2 class="label">Questions for you</h2>'), false);
  const section = page.indexOf('<h2 class="label">Follow-up</h2>');
  const found = page.indexOf('<h2 class="label">What it found</h2>');
  assert.ok(section !== -1 && section < found, "the card shows before the items, with no questions");
  assert.match(textOf(between(page, section, found)), /Checking whether a follow-up can start on testhost…/u, "proposals make the card certain");
  assert.equal(page.includes(EVIL), false, "proposal text never becomes a script");
  assertScriptsCarryNonce(page, "run page with proposals");
});

test("the items list shows a proposal in a fold, current and proposed as labelled blocks", async () => {
  const page = await readPage(`/w/demo/runs/${ASKS}`, proposingContext(PROPOSALS_READY));
  const found = between(page, page.indexOf('<h2 class="label">What it found</h2>'), page.length);
  assert.match(found, /<summary>Proposal<\/summary>/u);
  assert.match(textOf(found), /CurrentOld &lt;b&gt;title&lt;\/b&gt;\nline twoProposedNew title &lt;script&gt;/u);
});

test("the parent page shows each follow-up with its state, summary, approvals, actions and items", async () => {
  const child: RunDetail["children"][number] = {
    row: { ...runRow(CHILD, "closed", "complete"), startedAt: "2026-09-28T08:20:00.000Z", who: "web:owner on phone" },
    approved: [],
    items: ["post-12/title"],
    result: {
      v: 1,
      status: "ok",
      summary: `Changed the title of post 12 ${EVIL}.`,
      metrics: [],
      questions: [],
      items: [{ key: "post-12/title", title: "Title misses the main query", severity: "medium", state: "fixed" }],
      actions: [{ text: "Updated the title block", state: "done", target: "post 12" }],
    },
  };
  const page = await readPage(`/w/demo/runs/${ASKS}`, proposingContext(PROPOSALS_READY, [child]));
  const at = page.indexOf('<h2 class="label">Its follow-up</h2>');
  assert.ok(at !== -1, "a section for the follow-up");
  const kid = textOf(between(page, at, page.indexOf('<h2 class="label">Report</h2>')));
  assert.match(kid, new RegExp(`${CHILD.slice(-8)}Complete`, "u"));
  assert.match(kid, /by web:owner on phone/u);
  assert.match(kid, /approved item post-12\/title/u);
  assert.match(kid, /Result ok Changed the title of post 12 &lt;script&gt;/u);
  assert.match(kid, /What it changedUpdated the title blockpost 12done/u);
  assert.match(kid, /What it reported.*Title misses the main query.*fixed/su);
  assert.ok(page.includes(`href="/w/demo/runs/${CHILD}"`));
  assert.equal(page.includes(EVIL), false);
});

// --- workspace icons (0.70.0) ------------------------------------------------------

/** The context with the demo project changed: its icon, and any other field. */
function iconContext(icon: WorkspaceIcon | null, extra: Partial<ProjectStatus> = {}): WebContext {
  const project = STATUS.projects[0]!;
  return { ...context, status: () => ({ ...STATUS, projects: [{ ...project, icon, ...extra }] }) };
}

async function pageWith(ctx: WebContext, path: string): Promise<string> {
  return (await (await handler(new Request(`http://darius.test${path}`), ctx)).text()).replaceAll("<!-- -->", "");
}

/** The Places row of the demo workspace, from its link to its end. */
function placesRow(body: string): string {
  return /<a class="places-row places-ws[^"]*"[^>]*href="\/w\/demo"[^>]*>.*?<\/a>/su.exec(body)?.[0] ?? "";
}

test("an emoji icon is a span with aria-hidden in Places, the workspace list and the top bar; the name stays text", async () => {
  const ctx = iconContext({ kind: "emoji", text: "🎯" });
  const all = await pageWith(ctx, "/all");
  const row = placesRow(all);
  assert.match(row, /<span class="ws-icon places-ico ws-icon-emoji" aria-hidden="true">🎯<\/span><span class="places-name">demo<\/span>/u);
  assert.doesNotMatch(row, /<svg class="nav-icon/u, "the emoji takes the place of the generic workspace icon (the health mark is its own svg)");
  assert.match(all, /<span class="ws-icon fl-icon ws-icon-emoji" aria-hidden="true">🎯<\/span><a class="lt-title lt-link"[^>]*href="\/w\/demo"[^>]*>demo<\/a>/u);
  assert.match(all, /<a class="places-row places-primary[^"]*"[^>]*href="\/all"[^>]*><svg class="nav-icon places-ico"/u, "the Overview row keeps its own icon");
  const workspace = await pageWith(ctx, "/w/demo");
  assert.match(workspace, /<span class="topbar-now"><span class="ws-icon topbar-icon ws-icon-emoji" aria-hidden="true">🎯<\/span>demo<\/span>/u);
  assertScriptsCarryNonce(workspace, "/w/demo");
});

test("an image icon is an img of the endpoint with an empty alt, a fixed size, lazy loading and async decoding", async () => {
  const src = "/api/workspace-icon/demo?v=0123456789abcdef";
  const all = await pageWith(iconContext({ kind: "image", src }), "/all");
  const img = `<img class="ws-icon places-ico ws-icon-img" src="${src}" alt="" width="18" height="18" loading="lazy" decoding="async"/>`;
  assert.ok(placesRow(all).includes(img), placesRow(all));
  assert.match(all, new RegExp(`<img class="ws-icon fl-icon ws-icon-img" src="${src.replaceAll("?", "\\?")}" alt="" width="\\d+" height="\\d+" loading="lazy" decoding="async"/><a class="lt-title lt-link"[^>]*href="/w/demo"[^>]*>demo</a>`, "u"));
  assertScriptsCarryNonce(all, "/all");
});

test("no icon gives today's markup: the generic workspace icon in Places, the bare name in the list and the top bar", async () => {
  const all = await pageWith(iconContext(null), "/all");
  assert.doesNotMatch(all, /ws-icon/u);
  assert.match(placesRow(all), /^<a [^>]*><span class="state-mark tone-[a-z]+ state-mark-dot places-dot" aria-hidden="true"><svg class="state-mark-ico"[^>]*>.*?<\/svg><span class="sr-only">[^<]*<\/span><\/span><svg class="nav-icon places-ico"[^>]*>.*<\/svg><span class="places-name">demo<\/span>/su);
  assert.match(all, /<a class="lt-title lt-link"[^>]*href="\/w\/demo"[^>]*>demo<\/a>/u);
  assert.match(await pageWith(iconContext(null), "/w/demo"), /<span class="topbar-now">demo<\/span>/u);
  assert.equal(await pageWith(iconContext(null), "/all"), await pageWith(context, "/all"), "an explicit null and the fixture render the same bytes");
});

test("a workspace darius could not read shows no icon, even when the status carries one", async () => {
  const all = await pageWith(iconContext({ kind: "emoji", text: "🎯" }, { error: "the ledger is broken" }), "/all");
  assert.doesNotMatch(all, /ws-icon/u);
  assert.match(placesRow(all), /Unreadable/u);
});

test("store text never becomes markup: an image src off the endpoint is not drawn, and emoji text is escaped", async () => {
  for (const src of ["javascript:alert(1)", "https://example.com/x.png", "//example.com/x.png", "/assets/x.png"]) {
    const all = await pageWith(iconContext({ kind: "image", src }), "/all");
    assert.doesNotMatch(all, /<img class="ws-icon/u, src);
    assert.ok(!all.includes(`src="${src}"`), src);
    assert.match(placesRow(all), /<svg class="nav-icon places-ico"/u, "the generic icon instead");
  }
  // The marker decoder refuses this text (test/marker.test.ts); the renderer escapes it anyway.
  const all = await pageWith(iconContext({ kind: "emoji", text: `<img src=x onerror=alert(1)>${EVIL}` }), "/all");
  assert.ok(all.includes("&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!all.includes("<img src=x"));
});

test("the page of this machine says when the machines back up to different buckets", async () => {
  const split: SystemStatus = { ...SYSTEM, backupBucketsDiffer: true };
  const response = await handler(new Request("http://darius.test/machines/testhost"), { ...context, system: () => split });
  const body = (await response.text()).replaceAll("<!-- -->", "");
  assert.ok(body.includes("The machines back up to more than one bucket."), "the backups line carries one warning");
});

test("Done lately draws the receipts from the activity and the starts, and a reload shows the same (0.90.0)", async () => {
  const answered = { project: "demo", at: "2026-09-28T08:40:00.000Z", who: "web:owner", actor: "web", kind: "ack-answered", item: { type: "run", id: DONE, title: "Daily report" }, run: DONE, text: "Answered by web:owner", detail: ["Q1: yes"], links: { ritual: "daily-report", run: DONE }, tone: "ok" } as const;
  const starting: PendingStart = { id: "p1", at: "2026-09-28T08:50:00.000Z", who: "web:owner", kind: "follow-up", project: "demo", ritual: "daily-report", parent: DONE, host: "host-b", state: "starting" };
  const refused: PendingStart = { id: "p2", at: "2026-09-28T08:45:00.000Z", who: "web:owner", kind: "run-now", project: "demo", ritual: "daily-report", parent: DONE, host: "host-b", state: "refused", sentence: `no slot ${EVIL}` };
  const ctx: WebContext = { ...context, activity: () => [answered], pending: () => [starting, refused] };
  const first = await readPage("/all", ctx);
  const again = await readPage("/all", ctx);
  assert.equal(first, again, "a receipt never depends on client state");
  assert.ok(first.includes("Done lately"));
  assert.ok(first.includes("asked 10:50 from the web"), "the start with no run yet shows once, in Now");
  assert.ok(first.includes("host-b did not start it: no slot &lt;script&gt;alert(1)&lt;/script&gt;."), "the sentence of a refused start, as text");
  assert.ok(first.includes(">Try again</a>"));
  assert.ok(first.includes("Answered by web:owner at 10:40, 1 answer waits for the next run"));
  assert.equal(first.includes(EVIL), false);
});

// --- the run page's links (0.92.0) -------------------------------------------------------

const CHILD_RUN = "01KDDDDDDDDDDDDDDDDDDDDDDD";
const READER_RUN = "01KEEEEEEEEEEEEEEEEEEEEEEE";

function trailEntry(kind: ActivityEntry["kind"], at: string, text: string, run: string, extra: Partial<ActivityEntry> = {}): ActivityEntry {
  return { at, who: "web:robin", actor: "web", kind, item: { type: "run", id: run, title: "Daily report" }, run, text, links: { ritual: "daily-report", run }, tone: "ok", ...extra };
}

function linkContext(): WebContext {
  const childRow: RunRow = { ...runRow(CHILD_RUN, "closed", "complete"), who: "web:robin", startedBy: "web", followUpOf: DONE, startedAt: "2026-09-28T09:12:00.000Z", endedAt: "2026-09-28T09:40:00.000Z" };
  const childDetail: RunDetail = {
    ...runDetail(childRow),
    followUpOf: DONE,
    origin: { kind: "follow-up", run: DONE, who: "web:robin", approved: { questions: [2], items: ["seo-3"], grants: ["git push --tags"], note: `careful ${EVIL}` } },
  };
  const parentDetail: RunDetail = {
    ...runDetail(RUNS[2]!),
    followUps: [CHILD_RUN],
    children: [{ row: { ...childRow, result: { status: "ok", questions: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 2 } }, approved: [2], items: ["seo-3"], result: null }],
    readBy: [{ run: READER_RUN, at: "2026-09-28T07:00:00.000Z" }],
  };
  const afterAnswer: RunDetail = { ...runDetail({ ...runRow(READER_RUN, "closed", "complete"), who: "web:robin" }), origin: { kind: "after-answer", who: "web:robin", answersRead: [{ run: DONE, at: "2026-09-28T08:50:00.000Z", who: "web:robin" }] } };
  const parentTrail = [
    trailEntry("ack-follow-up", "2026-09-28T09:12:00.000Z", `Follow-up ${CHILD_RUN} chosen by web:robin`, DONE, { tone: "run" }),
    trailEntry("ack-dismissed", "2026-09-28T09:00:00.000Z", `Dismissed by web:robin as older than run ${CHILD_RUN}`, DONE, { tone: "idle" }),
    trailEntry("ack-answered", "2026-09-28T08:50:00.000Z", "Answered by web:robin", DONE, { detail: ["Q1: yes", `Q2: no ${EVIL}`] }),
    ...DONE_TRAIL,
  ];
  return {
    ...context,
    run: (project, run) => (project !== "demo" ? null : run === CHILD_RUN ? childDetail : run === READER_RUN ? afterAnswer : run === DONE ? parentDetail : context.run(project, run)),
    activity: (_project, options) => (options?.run === DONE ? parentTrail : []),
  };
}

test("a follow-up's page says where it came from, what was approved and granted, and the note", async () => {
  const page = await readPage(`/w/demo/runs/${CHILD_RUN}`, linkContext());
  const text = textOf(page);
  assert.ok(text.includes(`Follow-up of ${DONE.slice(-8)}, started by web:robin at`), text);
  assert.ok(page.includes(`href="/w/demo/runs/${DONE}"`), "the parent is a link");
  assert.ok(text.includes("Approved: Q2, item seo-3."));
  assert.ok(text.includes("Granted line") && text.includes("git push --tags"));
  assert.ok(text.includes("Note: careful &lt;script&gt;alert(1)&lt;/script&gt;"), "the note is text");
  assert.equal(page.includes(EVIL), false);
  assert.equal(text.includes("follows up"), false, "the old one-word line is gone");
});

test("a run that read an answer links the answered run; a plain run has no origin lines", async () => {
  const after = textOf(await readPage(`/w/demo/runs/${READER_RUN}`, linkContext()));
  assert.ok(after.includes("Started after your answer of") && after.includes(`on run ${DONE.slice(-8)}.`), after);
  const plain = await readPage(`/w/demo/runs/${HELD}`, linkContext());
  assert.equal(plain.includes('class="origin"'), false, "nothing to say, nothing drawn");
  assert.equal(textOf(plain).includes("Approved:"), false);
});

test("a parent's page says what came of it, and its trail shows the acks with their answers", async () => {
  const page = await readPage(`/w/demo/runs/${DONE}`, linkContext());
  const text = textOf(page);
  assert.ok(text.includes(`Then: follow-up ${CHILD_RUN.slice(-8)}, done`) && text.includes("2 changed"), text);
  assert.ok(text.includes("Your answer was read by the run of"));
  assert.ok(page.includes(`href="/w/demo/runs/${READER_RUN}"`), "the reader is a link");
  assert.ok(text.includes("Answered by web:robin") && text.includes("Q1: yes") && text.includes("Q2: no &lt;script&gt;"), "the answers show in full");
  assert.ok(text.includes(`Dismissed by web:robin (earlier than ${CHILD_RUN.slice(-8)})`));
  assert.ok(text.includes(`Follow-up ${CHILD_RUN.slice(-8)} started instead of answering`));
  assert.ok(text.indexOf("Run started by timer") < text.indexOf("Run completed") && text.indexOf("Run completed") < text.indexOf("Answered by"), "oldest first");
  assert.equal(page.includes(EVIL), false);
  assert.equal(/\sstyle="/u.test(page), false);
});

// --- the Runs list filters (0.93.0) -------------------------------------------------------

const L_PARENT = "01KLLLLLLLLLLLLLLLLLLLLLP1";
const L_FOLLOW = "01KLLLLLLLLLLLLLLLLLLLLLF2";
const L_DISMISSED = "01KLLLLLLLLLLLLLLLLLLLLLD3";
const L_ANSWERED = "01KLLLLLLLLLLLLLLLLLLLLLA4";
const L_OPEN = "01KLLLLLLLLLLLLLLLLLLLLLO5";
const L_HAND = "01KLLLLLLLLLLLLLLLLLLLLLH6";
const ASK_SUMMARY: RunResultSummary = { status: "attention", questions: 2, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 0 };
const SEEN: Acknowledgement = { at: "2026-09-28T09:00:00.000Z", who: "web:robin", note: null };

function listRow(run: string, hour: number, extra: Partial<RunRow> = {}): RunRow {
  return { ...runRow(run, "closed", "complete"), startedAt: `2026-09-28T0${hour}:00:00.000Z`, endedAt: `2026-09-28T0${hour}:04:00.000Z`, ...extra };
}

function runsContext(): WebContext {
  const rows: RunRow[] = [
    listRow(L_PARENT, 1, { result: ASK_SUMMARY, acknowledged: SEEN, ackKind: "follow-up" }),
    listRow(L_FOLLOW, 2, { who: "web:robin", startedBy: "web", followUpOf: L_PARENT }),
    listRow(L_DISMISSED, 3, { result: ASK_SUMMARY, acknowledged: SEEN, ackKind: "dismissed" }),
    listRow(L_ANSWERED, 4, { result: ASK_SUMMARY, acknowledged: SEEN, ackKind: "answered" }),
    listRow(L_OPEN, 5, { result: ASK_SUMMARY }),
    listRow(L_HAND, 6, { who: "robin@host", startedBy: "cli" }),
  ];
  const project = STATUS.projects[0]!;
  return { ...context, status: () => ({ ...STATUS, projects: [{ ...project, runs: rows }] }) };
}

const hrefs = (page: string): string[] => [...page.matchAll(/class="lt-title lt-link"[^>]* href="\/w\/demo\/runs\/([0-9A-Z]+)"/gu)].map((one) => one[1] ?? "");

test("the Runs list filters on kind, who started it and what became of the questions", async () => {
  const ctx = runsContext();
  assert.deepEqual(hrefs(await readPage("/w/demo/runs", ctx)).toSorted(), [L_ANSWERED, L_DISMISSED, L_FOLLOW, L_HAND, L_OPEN, L_PARENT].toSorted());
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?kind=follow-up", ctx)), [L_FOLLOW]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?kind=manual", ctx)), [L_HAND]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?by=web", ctx)), [L_FOLLOW]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?by=cli", ctx)), [L_HAND]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?ack=dismissed", ctx)), [L_DISMISSED]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?ack=answered", ctx)), [L_ANSWERED]);
  assert.deepEqual(hrefs(await readPage("/w/demo/runs?ack=open", ctx)), [L_OPEN]);
  assert.deepEqual(hrefs(await readPage("/runs?kind=follow-up&by=web", ctx)), [L_FOLLOW], "the list of every workspace takes them too");
  assert.equal(hrefs(await readPage("/w/demo/runs?kind=nonsense&by=robot", ctx)).length, 6, "an unknown value is ignored");
});

test("an empty filter result keeps the empty state, and the filter sentence names each filter", async () => {
  const ctx = runsContext();
  const page = await readPage("/w/demo/runs?kind=follow-up&by=cli", ctx);
  assert.deepEqual(hrefs(page), []);
  assert.ok(textOf(page).includes("No run matches this filter."));
  assert.ok(textOf(page).includes("Follow-up runs in demo, started from the command line, newest first."), textOf(page));
});

test("the filter chip rows keep the other filters and mark the one that is on", async () => {
  const page = await readPage("/w/demo/runs?state=complete&kind=follow-up&ack=open", runsContext());
  for (const label of ["Kind", "Started by", "Your answer"]) assert.ok(page.includes(`aria-label="${label}"`), label);
  const on = [...page.matchAll(/<a [^>]*class="fchip fchip-on[^"]*"[^>]*>(.*?)<\/a>/gsu)].map((one) => textOf(one[1] ?? ""));
  assert.deepEqual(on.toSorted(), ["anyone", "complete", "follow-up", "open"]);
  assert.ok(page.includes('href="/w/demo/runs?state=complete&amp;ack=open"'), "the kind chip 'any kind' drops only the kind");
  assert.ok(page.includes('href="/w/demo/runs?state=complete&amp;kind=follow-up&amp;by=web&amp;ack=open"'), "a by chip keeps the rest");
});

test("the Runs page: a headline that counts the failed runs, the held runs and the open questions; the state chips carry a state mark", async () => {
  const rows: RunRow[] = [
    listRow(L_PARENT, 1, { outcome: "failed" }),
    listRow(L_FOLLOW, 2, { phase: "held", outcome: null, endedAt: null, questions: ["which branch?"] }),
    listRow(L_OPEN, 5, { result: ASK_SUMMARY }),
    listRow(L_HAND, 6),
  ];
  const project = STATUS.projects[0]!;
  const ctx: WebContext = { ...context, status: () => ({ ...STATUS, projects: [{ ...project, runs: rows }] }) };
  const page = await readPage("/w/demo/runs", ctx);
  const headline = textOf(/<p class="fl-headline headline">(.*?)<\/p>/su.exec(page)?.[1] ?? "");
  assert.equal(headline, "1 failed run, 1 run that waits for your answer and 1 run with an open question.");
  assert.ok(page.includes('href="/w/demo/runs?state=failed"') && page.includes('href="/w/demo/runs?state=held"') && page.includes('href="/w/demo/runs?ack=open"'), "each count is a link to the list of those runs");
  assert.match(page, /<h1 class="page-title has-title-icon"><svg[^>]*>.*?<\/svg>Runs<\/h1>/su, "the title carries the icon of its noun");
  const chips = [...page.matchAll(/<a [^>]*class="fchip[^"]* state-chip"[^>]*><span class="state-mark[^"]*"><svg[^>]*>.*?<\/svg><span class="state-mark-word">([^<]+)<\/span>/gsu)].map((match) => match[1]);
  assert.deepEqual(chips.map((chip) => chip?.toLowerCase()), ["waits for your answer", "running", "complete", "failed", "abandoned"], "a state chip is a state mark with its word");
  assert.ok(page.includes('aria-label="Your answer"') && !page.includes('aria-label="Questions"'), "the filter row says Your answer");
  assert.equal(page.includes("and 0 more"), false);
});

test("the Runs list shows the newest 50 and ends with a link to all of them", async () => {
  const rows: RunRow[] = Array.from({ length: 53 }, (_, index) => ({ ...runRow(`01KMMMMMMMMMMMMMMMMMMMM${String(index).padStart(3, "0")}`, "closed", "complete"), startedAt: `2026-09-${String(1 + Math.floor(index / 2)).padStart(2, "0")}T0${index % 2}:00:00.000Z` }));
  const project = STATUS.projects[0]!;
  const ctx: WebContext = { ...context, status: () => ({ ...STATUS, projects: [{ ...project, runs: rows }] }) };
  const page = await readPage("/w/demo/runs", ctx);
  assert.equal(hrefs(page).length, 50);
  assert.match(page, /<a href="\/w\/demo\/runs\?all=1"[^>]*>and 3 more runs<\/a>/u);
  const all = await readPage("/w/demo/runs?all=1", ctx);
  assert.equal(hrefs(all).length, 53);
  assert.equal(all.includes("more runs"), false, "nothing is left out");
});

test("the Activity page: a headline that counts the failed and held runs of the window, linked to the kind filter", async () => {
  const page = await readPage("/w/demo/activity", context);
  assert.match(page, /<h1 class="page-title has-title-icon"><svg[^>]*>.*?<\/svg>Activity<\/h1>/su);
  assert.match(page, /<p class="fl-headline headline">/u);
});

test("a row says what became of its questions, and a follow-up names its parent with a link", async () => {
  const page = await readPage("/w/demo/runs", runsContext());
  const row = (id: string): string => {
    const at = page.lastIndexOf("<tr", page.search(new RegExp(`class="lt-title lt-link"[^>]* href="/w/demo/runs/${id}"`, "u")));
    return between(page, at, page.indexOf("</tr>", at));
  };
  assert.ok(textOf(row(L_DISMISSED)).includes("2 questions, dismissed"), "a bare dismissal is not an answer");
  assert.equal(textOf(row(L_DISMISSED)).includes("answered"), false);
  assert.ok(textOf(row(L_ANSWERED)).includes("2 questions, answered"));
  assert.ok(textOf(row(L_PARENT)).includes("2 questions, follow-up started"));
  assert.ok(textOf(row(L_OPEN)).includes("2 questions") && !textOf(row(L_OPEN)).includes("2 questions,"), "an open ask has the plain chip");
  assert.ok(textOf(row(L_FOLLOW)).includes(`follow-up of ${L_PARENT.slice(-8)}`));
  assert.ok(row(L_FOLLOW).includes(`href="/w/demo/runs/${L_PARENT}"`), "the parent is a link");
  assert.equal(textOf(row(L_HAND)).includes("follow-up of"), false, "only a follow-up has the line");
  assert.ok(textOf(row(L_FOLLOW)).includes("from the web"), "a start from the web says so");
  assert.ok(textOf(row(L_HAND)).includes("by robin@host"), "a start from the command line names who");
  assert.equal(textOf(row(L_PARENT)).includes("by timer"), false, "the timer is the default and has no mark");
});

test("the old /runs?project= address still redirects and keeps the new filters", async () => {
  const response = await handler(new Request("http://darius.test/runs?project=demo&kind=follow-up&ack=open"), runsContext());
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "/w/demo/runs?kind=follow-up&ack=open");
});

// --- the Candles place (0.112.0) ----------------------------------------------------------------

/** A page as plain text: the React comment marks are gone, the tags are gone. */
function plainOf(body: string): string {
  return body.replaceAll("<!-- -->", "").replaceAll(/<script\b[\s\S]*?<\/script>/gu, " ").replaceAll(/<[^>]*>/gu, " ").replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll(/\s+/gu, " ");
}

async function candlePage(path: string, override: Partial<WebContext> = {}): Promise<{ status: number; body: string; text: string }> {
  const response = await handler(new Request(`http://darius.test${path}`), { ...context, ...override });
  const body = (await response.text()).replaceAll("<!-- -->", "");
  return { status: response.status, body, text: plainOf(body) };
}

/** The demo workspace with `lit` lit candles. */
function litStatus(lit: number): HostStatus {
  const [demo, ...rest] = STATUS.projects;
  return { ...STATUS, projects: [{ ...demo!, candles: { lit } }, ...rest] };
}

test("Candles list: the lit ones by default with severity, target, age and how often they were seen; the rest with ?view=all", async () => {
  const lit = await candlePage("/candles");
  assert.equal(lit.status, 200);
  assert.ok(lit.text.includes("3 lit candles need you."), "the headline counts the lit candles, the number of the badge");
  assert.ok(lit.text.includes("lit (3)") && lit.text.includes("all (6)"), "the two views carry their counts");
  assert.ok(lit.body.includes("Nightly audit found a leak") && lit.body.includes("Guard soak"));
  assert.ok(lit.body.includes("Certificate &lt;script&gt;alert(1)&lt;/script&gt; expires") && lit.body.includes("shop &lt;script&gt;alert(1)&lt;/script&gt;"), "title and target are text");
  assert.equal(lit.body.includes(EVIL), false, "no raw markup");
  assert.ok(lit.text.includes("seen 9 times") && lit.text.includes("seen 1 time"), "seen N times");
  assert.ok(lit.text.includes("first seen 27 Sep"), "the age");
  assert.equal(lit.body.includes("Answered") || lit.body.includes("Out"), false, "the closed ones wait behind the other view");
  assert.ok(lit.body.includes(`href="/w/demo/candles/${encodeURIComponent("vigil:soak")}"`), "a row opens its candle, the key encoded");
  assert.ok(lit.body.includes('href="/candles?view=all"'), "a plain way to see the rest");
  const all = await candlePage("/candles?view=all");
  assert.ok(all.text.includes("6 candles in all"), "the headline counts all of them");
  for (const word of ["Lit", "Answered", "Accepted", "Out", "Reported again"]) assert.ok(all.text.includes(word), word);
  assert.ok(all.body.indexOf("Nightly audit found a leak") < all.body.indexOf("Title of answered-one"), "lit before answered");
  const same = await candlePage("/candles?view=nonsense");
  assert.ok(same.text.includes("lit candles need you."), "an unknown view is the default one");
  const one = await candlePage("/w/demo/candles");
  assert.match(one.text, /\d lit candles? needs? you\./u);
  assert.ok(one.text.includes("demo"), "the page says which workspace it covers");
});

test("Candles list: an empty page says so, and the severity is the chip a finding has", async () => {
  const none = await candlePage("/candles", { candles: () => Promise.resolve([]) });
  assert.ok(none.text.includes("No candle has been lit."));
  const closed = await candlePage("/candles", { candles: () => Promise.resolve(CANDLES.filter((row) => row.status !== "lit")) });
  assert.ok(closed.text.includes("No candle is lit."), "closed ones exist, none is lit");
  const lit = await candlePage("/candles");
  assert.match(lit.body, /<span class="chip-x c-bad">critical<\/span>/u, "critical is the bad tone, as in Findings");
  assert.match(lit.body, /<span class="chip-x c-late">high<\/span>/u);
  assert.match(lit.body, /<span class="chip-x c-gold">medium<\/span>/u);
});

test("Candle detail: text as text, the body, the source, the delivery per channel, the history, and the two buttons", async () => {
  const page = await candlePage(`/w/demo/candles/${encodeURIComponent(`tls ${EVIL}`)}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.includes(EVIL), false, "no raw markup anywhere");
  assert.ok(page.body.includes("Certificate &lt;script&gt;alert(1)&lt;/script&gt; expires"));
  assert.ok(page.body.includes("The report says <strong") && page.body.includes("bad</strong> &lt;script&gt;alert(1)&lt;/script&gt;"), "the body is parsed text");
  assert.ok(page.text.includes("Push: sent from host-a on 28 Sep."), "delivery, per channel");
  assert.ok(page.text.includes("Email: not set up on host-b."));
  assert.ok(page.body.includes('href="/w/demo/rituals/daily-report"') && page.text.includes("ritual daily-report"), "the source is the ritual");
  assert.ok(page.body.includes(`href="/w/demo/runs/${DONE}"`), "the run link");
  assert.ok(page.text.includes("lit at high"), "the history");
  assert.ok(page.text.includes("Reply and close") && page.text.includes("Accept risk"), "the two buttons");
  assert.equal(page.text.includes("Close as held"), false, "a ritual candle has no vigil to close");
  assert.ok(page.text.includes("Your note goes on the candle and closes it. Tick the box to run daily-report once with your note as its task."), "the line under the reply button");
  assert.ok(page.text.includes("Closes the candle with no change. It lights again only at a higher severity, or if it goes out and comes back."), "the line under accept");
  assert.ok(page.text.includes("This candle does not say the impact, what was done or the options. The next daily-report run adds them."), "a candle with no decision names what is missing");
  assert.ok(page.body.includes(`aria-label="Reply and close, the candle: Certificate &lt;script&gt;`), "the button names its candle");
});

test("Candle detail: a candle of a vigil links to the vigil, says what accept and close as held do, and has no decision", async () => {
  const page = await candlePage(`/w/demo/candles/${encodeURIComponent("vigil:soak")}`);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('href="/w/demo/vigils/soak"') && page.text.includes("vigil soak"));
  assert.ok(page.text.includes("The vigil soak closes as failed. The problem stays."));
  assert.ok(page.text.includes("Close as held") && page.text.includes("The check was wrong, or the problem is not real. The vigil soak closes as held."));
  assert.equal(page.text.includes("Tick the box"), false, "a vigil candle has no run to follow up");
  assert.ok(page.text.includes("This candle does not say the impact, what was done or the options."));
  assert.equal(page.text.includes("run adds them"), false, "no ritual, no promise");
  assert.ok(page.text.includes("This candle has no detail text."), "no decision, no detail, no body: the empty line stays");
  assert.equal(page.text.includes("And start a follow-up run"), false, "the checkbox shows only after the tap, and only for a candle from a run");
});

test("Candle detail: a decision comes first as text: what happened, impact, what the system did, the options and the recommendation", async () => {
  const page = await candlePage("/w/demo/candles/decided");
  assert.equal(page.status, 200);
  assert.equal(page.body.includes(EVIL), false, "no raw markup anywhere");
  const order = ["Decide", "What happened", "Impact", "What the system did", "Options"].map((title) => page.text.indexOf(title));
  assert.ok(order.every((at) => at >= 0), "every section is there");
  assert.deepEqual(order, order.toSorted((left, right) => left - right), "the decision to take comes first, then the sections that explain it, in order");
  assert.ok(page.body.includes("3 of 40 titles show a dash &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(page.text.includes("not known") && page.text.includes("Held the digest."));
  assert.ok(page.body.includes("Hold &lt;script&gt;alert(1)&lt;/script&gt;") && page.text.includes("Waits for a fix."));
  assert.ok(page.text.includes("Recommended: Hold, because the feed is wrong."));
  assert.ok(page.body.includes("Sample: article 12 &lt;script&gt;"), "the detail still shows, as text");
  assert.equal(page.text.includes("This candle does not say the impact"), false, "nothing is missing");
});

test("Candle detail: an answered candle says who answered, and that it was reported again; accepted and out have no buttons", async () => {
  const answered = await candlePage("/w/demo/candles/answered-one");
  assert.ok(answered.body.includes("Answered by web:op on 28 Sep: fix &lt;script&gt;alert(1)&lt;/script&gt;"), "the decision");
  assert.ok(answered.text.includes("reported again after you closed this candle"), "stillReported in words");
  assert.equal(answered.text.includes(">Reply and close<"), false);
  assert.ok(answered.body.includes("Accept risk") && !/>Reply and close</u.test(answered.body), "an answered candle can still be accepted, not answered again");
  const accepted = await candlePage("/w/demo/candles/accepted-one");
  assert.ok(accepted.text.includes("Risk accepted by web:op on 28 Sep: known"));
  assert.equal(accepted.body.includes("Accept risk") || accepted.body.includes("Send answer"), false, "nothing left to do");
  const out = await candlePage("/w/demo/candles/out-one");
  assert.ok(out.text.includes("Out") && out.text.includes("stopped reporting it"));
  assert.equal(out.body.includes("Accept risk"), false);
});

test("Candle detail: the loopback viewer gets no buttons and a line that says why; an unknown candle is a 404", async () => {
  const local = await candlePage(`/w/demo/candles/${encodeURIComponent("vigil:soak")}`, { canWrite: false });
  assert.ok(local.text.includes("No buttons here: this page was opened from this machine."));
  assert.equal(/<button[^>]*>Answer<\/button>/u.test(local.body), false);
  const missing = await candlePage("/w/demo/candles/nope");
  assert.equal(missing.status, 404);
  assert.ok(missing.text.includes("No candle nope in workspace demo."));
  assert.equal((await candlePage("/w/atlas/candles/out-one")).status, 404, "a key of another workspace is not found");
});

test("Overview: lit candles are the first cards of Needs you, the headline counts them, Places and the tab carry the count", async () => {
  const status = litStatus(3);
  const page = await candlePage("/w/demo", { status: () => status });
  const { body } = page;
  assert.equal(page.status, 200);
  const needs = body.slice(body.indexOf('id="needs"'));
  assert.ok(needs.includes("Nightly audit found a leak"), "a candle card is there");
  const firstCard = needs.indexOf('<li id="candle-');
  assert.ok(firstCard !== -1, "candle cards");
  const firstOther = Math.min(...["held-", "asks-", "failed-", "flagged-"].map((prefix) => needs.indexOf(`<li id="${prefix}`)).filter((at) => at !== -1));
  assert.ok(firstCard < firstOther, "candles come before the held and flagged cards");
  assert.match(plainOf(body), /3 lit candles/u, "the headline counts them");
  assert.match(navOf(body, "Tabs"), /<span class="state-mark tone-wait state-mark-badge" title="3 lit">/u, "the Candles tab shows the count only when candles are lit");
  const quiet = await candlePage("/w/demo", { status: () => litStatus(0), candles: () => Promise.resolve([]) });
  assert.equal(navOf(quiet.body, "Tabs").includes("lit"), false, "no count without a lit candle");
  assert.equal(quiet.body.includes('<li id="candle-'), false, "no card without a lit candle");
});

test("Run page: an item that lit a candle is marked and links to it", async () => {
  const withCandle: RunResult = { ...RESULT, questions: [], items: [{ key: "tls", title: "Certificate", severity: "high", state: "needs-decision", candle: true }, { title: "Plain", severity: "low", state: "open" }] };
  const row = RUNS.find((candidate) => candidate.run === DONE)!;
  const page = await candlePage(`/w/demo/runs/${DONE}`, { run: () => runDetail(row, withCandle) });
  assert.equal(page.status, 200);
  assert.equal(page.body.split('class="ritem-candle"').length - 1, 1, "one mark: the plain item has none");
  assert.ok(page.body.includes('href="/w/demo/candles/tls"') && page.text.includes("Open the candle"));
});

test("Settings, Notifications: a read-only email line, with no address and no button", async () => {
  const set = await candlePage("/settings/notifications");
  assert.ok(set.text.includes("Email: set up"));
  const notSet = await candlePage("/settings/notifications", { emailSetUp: () => false });
  assert.ok(notSet.text.includes("Email: not set up on this machine"));
  assert.equal(/<input[^>]*type="(?:email|text)"/u.test(notSet.body), false, "no field");
  assert.equal(notSet.text.toLowerCase().includes("test email"), false, "no test button");
});

test("Settings, Notifications: a broken email file shows as a problem with its reason", async () => {
  const broken = await candlePage("/settings/notifications", { emailSetUp: () => false, emailProblem: () => "email.json is not valid JSON" });
  assert.ok(broken.text.includes("Email: not set up on this machine. Problem: email.json is not valid JSON"));
});
