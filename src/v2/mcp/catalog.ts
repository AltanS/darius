/**
 * Unified Darius MCP tool catalog shared by both remote Streamable HTTP
 * (`POST /v2/mcp`) and local stdio (`darius mcp`).
 *
 * Security invariant:
 * - Every tool maps to either a `read` or `order` ApiOperation.
 * - Human-only `approve` actions (Candle resolution, capability approvals,
 *   workspace creation under passkey step-up, vaulted API keys, model
 *   overrides, fast-path pinning, passkey revocation) are NEVER exposed as
 *   executable MCP tools. Attempting to call a known human-only action name
 *   returns structured `human_approval_required` guidance pointing to `/v2/ui`.
 */

import type { ApiOperation } from "../contracts/api.ts";
import type { JsonRecord } from "../contracts/json.ts";
import type { McpToolDefinition } from "./protocol.ts";

export interface DariusToolSpec {
  readonly definition: McpToolDefinition;
  readonly operation: ApiOperation;
  readonly scope: "read" | "order";
}

function objectSchema(
  properties: JsonRecord,
  required?: readonly string[],
): JsonRecord {
  if (required !== undefined && required.length > 0) {
    return {
      type: "object",
      properties,
      required: [...required],
      additionalProperties: false,
    };
  }
  return {
    type: "object",
    properties,
    additionalProperties: false,
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE_IDEMPOTENT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE_ACTION = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const WRITE_SHELL = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

const MODE_PROP: JsonRecord = {
  type: "string",
  enum: ["auto", "local", "remote"],
  description: "Execution target in stdio mode: auto (default), local tracker, or remote v2 Control Plane.",
};

const WORKSPACE_PROP: JsonRecord = {
  type: "string",
  description: "v2 Control Plane workspace slug or ID (for example 'acme-web' or 'ws_acme-web').",
};

const PROJECT_PROP: JsonRecord = {
  type: "string",
  description: "Local Darius project name override (equivalent to --project).",
};

const CWD_PROP: JsonRecord = {
  type: "string",
  description: "Local working directory override for checkout and umbrella discovery.",
};

export const DARIUS_MCP_TOOLS: readonly DariusToolSpec[] = [
  // --- Read-only: fleet & workspace discovery ---
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_status",
      description: "Inspect Darius status: fleet dashboard counts on v2 Control Plane and/or local tracker status.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        detailed: { type: "boolean", description: "Include detailed tracker or workspace lists when available." },
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_workspaces_list",
      description: "List registered v2 workspaces, unregistered worker-discovered repositories, and local Darius projects.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_workspace_get",
      description: "Inspect one workspace by slug or ID, including unregistered worker-discovered repositories and passkey adoption links.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          workspace: { ...WORKSPACE_PROP, description: "Workspace slug or ID to look up." },
          mode: MODE_PROP,
        },
        ["workspace"],
      ),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_workers_list",
      description: "List connected v2 machine workers, advertised isolation drivers, discovered repos, and central scheduler summary.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({}),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_root",
      description: "Report local tracker root mode (store, git, or none), trackerRoot path, project name, and umbrella below/nearby project hints.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        project: PROJECT_PROP,
        cwd: CWD_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_skills_list",
      description: "List all canonical Darius procedure skills (including migrate-v2, work, v2, candle, crystal-compiler) and workflow prompts.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({}),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_skill_get",
      description: "Read the full canonical markdown procedure for a Darius skill by slug, prefixed name, or darius://skills/<slug> URI.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          skill: {
            type: "string",
            description: "Skill slug (for example 'migrate-v2', 'work', 'v2', 'candle', 'crystal-compiler', 'darius'), prefixed name ('darius-migrate-v2'), or resource URI.",
          },
        },
        ["skill"],
      ),
    },
  },

  // --- Read-only: tracker reads ---
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_milestones_list",
      description: "List milestones with optional Milestone Finder search query (q), returning lastWorkedOn, newest, and ranked matches.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        q: { type: "string", description: "Optional search query for Milestone Finder ranking." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_milestone_get",
      description: "Get full detail for a milestone including summary, verification progress, specs, checks, and worklog threads.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          milestone: { type: "string", description: "Milestone slug, folder name, or ID (for example 'M1-bootstrap')." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["milestone"],
      ),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_specs_list",
      description: "List specs for a workspace or milestone with check counts, dependencies, and active claim info.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        milestone: { type: "string", description: "Optional milestone slug or ID filter." },
        status: { type: "string", description: "Optional spec status filter." },
        session: { type: "string", description: "Optional session ID for local claim annotation." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_spec_get",
      description: "Get a spec's metadata, markdown body, verification checklist items, and active claim.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (for example 'M1-alpha/01-api.md') or v2 spec ID." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["spec"],
      ),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_spec_check",
      description: "Run deterministic spec check (checklist commands, depends_on targets, risk classification, rollback section) with zero model calls.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative) or v2 spec ID." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["spec"],
      ),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_next",
      description: "Find the next unblocked, unclaimed spec ready to work on.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        session: { type: "string", description: "Optional session ID to ignore own claims." },
        force: { type: "boolean", description: "Include claimed specs in local mode." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_worklog_list",
      description: "List worklog threads, optionally filtered by active status or milestone.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        milestone: { type: "string", description: "Optional milestone slug or ID filter." },
        active: { type: "boolean", description: "Return only open/active threads (stage != done)." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_vigils_list",
      description: "List vigils in the local tracker or vigil-triggered jobs on the v2 Control Plane.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        all: { type: "boolean", description: "Include closed or paused vigils." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_candles_list",
      description: "List decision Candles (default: lit Candles). Human operators resolve Candles in /v2/ui or CLI.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        all: { type: "boolean", description: "Include answered, accepted, and out Candles." },
        state: {
          type: "string",
          enum: ["lit", "answered", "accepted", "out"],
          description: "Optional exact Candle state filter.",
        },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_due",
      description: "List due rituals and vigils locally (optionally across all projects) or scheduled due jobs on v2 Control Plane.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
        allProjects: { type: "boolean", description: "Inspect all local projects (local mode only)." },
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },

  // --- Read-only: Djinns, memory & MCP events ---
  {
    scope: "read",
    operation: "djinn.status",
    definition: {
      name: "darius_djinns_list",
      description: "List Workspace Master Djinns and Task Djinns with status, model, pending messages, branchRef, and spend.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
      }),
    },
  },
  {
    scope: "read",
    operation: "djinn.status",
    definition: {
      name: "darius_djinn_thread",
      description: "Read a Djinn's conversation thread, pending message count, and active run status.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          target: { type: "string", description: "Djinn ID or workspace slug/ID (resolves the workspace's Master Djinn)." },
          limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum number of recent messages to return (default 50)." },
        },
        ["target"],
      ),
    },
  },
  {
    scope: "read",
    operation: "memory.query",
    definition: {
      name: "darius_memory_query",
      description: "Run a workspace-scoped read-only DuckDB SQL query over immutable event views honoring trusted_only vs all_untrusted provenance.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          workspace: { ...WORKSPACE_PROP, description: "Workspace slug or ID to query." },
          sql: { type: "string", description: "Single read-only SELECT or WITH SQL statement." },
          dataset: {
            type: "string",
            enum: ["trusted_only", "all_untrusted"],
            description: "Trust dataset projection: trusted_only (human rulings only) or all_untrusted (includes quoted untrusted rows).",
          },
          maxRows: { type: "integer", minimum: 1, maximum: 1000, description: "Maximum number of rows to return." },
        },
        ["workspace", "sql"],
      ),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_mcp_events_list",
      description: "List outbound SEP-3415 MCP Event descriptors exposed by the Control Plane.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({}),
    },
  },
  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_mcp_events_poll",
      description: "Poll outbound SEP-3415 MCP Events after an optional opaque cursor.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        name: { type: "string", description: "Event name filter or '*' for all events (default '*')." },
        cursor: { type: "string", description: "Opaque cursor from a previous poll (for example 'cur_5')." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum events to return (default 50)." },
      }),
    },
  },

  // --- Actions (order scope): tracker writes & work loop ---
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_milestone_add",
      description: "Create or update a milestone in the local tracker or an existing v2 workspace.",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          slug: { type: "string", description: "Milestone slug (for example 'api-v2' or 'M1-api-v2')." },
          title: { type: "string", description: "Milestone title / name." },
          owner: { type: "string", description: "Owner email or handle (required for local tracker creation)." },
          number: { type: "integer", minimum: 0, description: "Optional explicit milestone number." },
          status: {
            type: "string",
            enum: ["not_started", "in_progress", "blocked", "complete", "archived", "deferred", "closed"],
            description: "Initial milestone status (v2 mode, default 'not_started').",
          },
          targetDate: { type: "string", description: "Optional target date (YYYY-MM-DD)." },
          summary: { type: "string", description: "Optional short summary (v2 mode)." },
          readmeMd: { type: "string", description: "Optional milestone README markdown (v2 mode)." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["slug", "title"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_spec_add",
      description: "Add a spec to a milestone in the local tracker or an existing v2 workspace.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          milestone: { type: "string", description: "Target milestone slug or ID." },
          title: { type: "string", description: "Spec title / name." },
          slug: { type: "string", description: "Optional spec slug in v2 mode (no .md suffix; derived when omitted)." },
          template: {
            type: "string",
            enum: ["generic", "api-endpoint", "ui-component", "library"],
            description: "Local CLI scaffold template (default 'generic').",
          },
          dependsOn: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of dependency spec refs.",
          },
          agent: { type: "string", description: "Optional preferred agent name (local mode)." },
          bodyMd: { type: "string", description: "Optional spec body markdown (v2 mode)." },
          checks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                description: { type: "string" },
                command: { type: "string" },
                expected: { type: "string" },
              },
              required: ["description", "command", "expected"],
            },
            description: "Optional initial verification checklist items (v2 mode).",
          },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["milestone", "title"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_spec_mark",
      description: "Mark a spec checklist item's status (verified, in_progress, blocked, skipped, pending, or failed).",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative) or v2 spec ID." },
          itemIndex: { type: "integer", minimum: 0, description: "Zero-based checklist item index." },
          status: {
            type: "string",
            enum: ["verified", "in_progress", "blocked", "skipped", "pending", "failed"],
            description: "Target item status.",
          },
          evidence: { type: "string", description: "Optional verification evidence (local mode)." },
          override: { type: "string", description: "Optional override reason for manual/no-op commands (local mode)." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["spec", "itemIndex", "status"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_claim",
      description: "Acquire a lease/claim on a spec so concurrent sessions do not duplicate work.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative) or v2 spec ID." },
          session: { type: "string", description: "Optional session or holder ID." },
          ttlSeconds: { type: "integer", minimum: 10, maximum: 86400, description: "Lease duration in seconds (default 600 on v2)." },
          ttl: { type: "string", description: "Local CLI TTL duration string (for example '8h')." },
          takeover: { type: "boolean", description: "Take over an existing claim in local mode." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["spec"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_release",
      description: "Release a lease/claim held on a spec.",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative) or v2 spec ID." },
          session: { type: "string", description: "Optional session or holder ID." },
          force: { type: "boolean", description: "Force release in local mode or ignore holder mismatch on v2." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["spec"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_worklog_open",
      description: "Open a new worklog thread for a milestone/spec.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          milestone: { type: "string", description: "Milestone slug or ID." },
          title: { type: "string", description: "Thread title (v2 mode; optional in local mode)." },
          spec: { type: "string", description: "Optional spec path or ID linked to the thread." },
          message: { type: "string", description: "Optional opening note." },
          session: { type: "string", description: "Optional session ID (local mode)." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["milestone"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_worklog_append",
      description: "Append a structured entry to an open worklog thread.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          threadId: { type: "string", description: "Worklog thread ID." },
          message: { type: "string", description: "Entry body text." },
          section: { type: "string", description: "Local worklog section name (default 'Notes')." },
          kind: {
            type: "string",
            enum: ["note", "artifact", "decision", "review"],
            description: "Entry kind in v2 mode (default 'note').",
          },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["threadId", "message"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_worklog_set_stage",
      description: "Advance a worklog thread stage (planned, dispatched, verified, committed, reviewed).",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          threadId: { type: "string", description: "Worklog thread ID." },
          stage: {
            type: "string",
            enum: ["planned", "dispatched", "verified", "committed", "reviewed"],
            description: "Target workflow stage.",
          },
          commit: { type: "string", description: "Optional git commit SHA (local mode, stage 'committed')." },
          noGit: { type: "boolean", description: "Pass --no-git in local mode." },
          noCode: { type: "string", description: "Pass --no-code reason in local mode." },
          session: { type: "string", description: "Optional session ID (local mode)." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["threadId", "stage"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_worklog_close",
      description: "Close a worklog thread (done, blocked, or cancelled).",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          threadId: { type: "string", description: "Worklog thread ID." },
          status: {
            type: "string",
            enum: ["done", "blocked", "cancelled"],
            description: "Closing status (default 'done').",
          },
          note: { type: "string", description: "Optional closing note (v2 mode)." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["threadId"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_verify_item",
      description: "Run verification for one spec checklist item in the local checkout.",
      annotations: WRITE_SHELL,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative)." },
          itemIndex: { type: "integer", minimum: 0, description: "Zero-based checklist item index." },
          dryRun: { type: "boolean", description: "Inspect the command without executing it." },
          recheck: { type: "boolean", description: "Re-run even if already verified." },
          timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600, description: "Optional command timeout in seconds." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
        },
        ["spec", "itemIndex"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_verify",
      description: "Run verification for all checklist items in a spec in the local checkout.",
      annotations: WRITE_SHELL,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative)." },
          dryRun: { type: "boolean", description: "Inspect commands without executing them." },
          recheck: { type: "boolean", description: "Re-run even already verified items." },
          timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600, description: "Optional command timeout in seconds." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
        },
        ["spec"],
      ),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_work_plan",
      description: "Run the Work Loop planning step: find next spec, run deterministic check, acquire claim, and open or reuse a planned thread.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema({
        batch: { type: "integer", minimum: 1, maximum: 20, description: "Optional batch size (local mode)." },
        skipCommitFirst: { type: "boolean", description: "Skip the uncommitted-verified gate (local mode)." },
        override: { type: "string", description: "Optional commit-first override reason (local mode)." },
        session: { type: "string", description: "Optional session or holder ID." },
        ttlSeconds: { type: "integer", minimum: 10, maximum: 86400, description: "Claim lease duration in seconds (v2 mode)." },
        workspace: WORKSPACE_PROP,
        project: PROJECT_PROP,
        cwd: CWD_PROP,
        mode: MODE_PROP,
      }),
    },
  },
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_work_verify",
      description: "Run the Work Loop verification step: artifact and stub scans, full spec verify, index rebuild, and stage advance to verified.",
      annotations: WRITE_SHELL,
      inputSchema: objectSchema(
        {
          spec: { type: "string", description: "Spec path (tracker-relative)." },
          threadId: { type: "string", description: "Worklog thread ID." },
          touched: {
            type: "array",
            items: { type: "string" },
            description: "List of touched file paths to scan for debug artifacts and stubs.",
          },
          timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600, description: "Optional verification timeout in seconds." },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
        },
        ["spec", "threadId", "touched"],
      ),
    },
  },
  {
    scope: "read",
    operation: "tracker.read",
    definition: {
      name: "darius_work_commit_check",
      description: "Run the Work Loop pre-commit check: inspect scoped threads, files to stage, refusals, drift warnings, and commit trailer.",
      annotations: READ_ONLY,
      inputSchema: objectSchema(
        {
          specs: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "One or more spec paths to check before committing.",
          },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
        },
        ["specs"],
      ),
    },
  },

  // --- Actions (order scope): Djinns & Candles ---
  {
    scope: "order",
    operation: "candle.light",
    definition: {
      name: "darius_candle_light",
      description: "Light a keyed decision Candle requesting human operator judgment (MCP agents can light Candles, never resolve them).",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          key: { type: "string", description: "Stable deduplication key for the Candle." },
          title: { type: "string", description: "Short human-readable Candle title." },
          body: { type: "string", description: "Clear factual context and options for the human operator." },
          severity: {
            type: "string",
            enum: ["critical", "high", "medium", "low", "info"],
            description: "Candle severity (default 'medium').",
          },
          workspace: WORKSPACE_PROP,
          project: PROJECT_PROP,
          cwd: CWD_PROP,
          mode: MODE_PROP,
        },
        ["key", "title", "body"],
      ),
    },
  },
  {
    scope: "order",
    operation: "djinn.steer",
    definition: {
      name: "darius_djinn_message",
      description: "Send an untrusted-zone MCP mailbox message to a Workspace Master Djinn or running Task Djinn.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          target: { type: "string", description: "Djinn ID or workspace slug/ID (routes to the workspace's Master Djinn)." },
          body: { type: "string", description: "Message text to enqueue in the Djinn mailbox." },
          branchRef: { type: "string", description: "Optional git branch reference for branch handoff." },
        },
        ["target", "body"],
      ),
    },
  },
  {
    scope: "order",
    operation: "djinn.handoff",
    definition: {
      name: "darius_djinn_order",
      description: "Spawn a sandboxed Task Djinn order for an existing v2 workspace with optional plain git branch handoff.",
      annotations: WRITE_ACTION,
      inputSchema: objectSchema(
        {
          workspace: { ...WORKSPACE_PROP, description: "Existing v2 workspace slug or ID." },
          title: { type: "string", description: "Short task title for the Task Djinn." },
          instructions: { type: "string", description: "Detailed instructions enqueued to the Task Djinn mailbox." },
          branchRef: { type: "string", description: "Optional plain git branch ref (for example 'darius/fix-auth'). Auto-generated when omitted." },
          repoSlug: { type: "string", description: "Optional worker repo slug for repo-affinity routing (defaults to workspace slug)." },
          baseCommitSha: { type: "string", description: "Optional base commit SHA (defaults to 'HEAD')." },
          model: { type: "string", description: "Optional model tier or concrete model pin." },
        },
        ["workspace", "title"],
      ),
    },
  },

  {
    scope: "read",
    operation: "fleet.read",
    definition: {
      name: "darius_jobs_list",
      description: "List scheduled v2 jobs and vigils on the Control Plane, optionally filtered by workspace.",
      annotations: READ_ONLY,
      inputSchema: objectSchema({
        workspace: WORKSPACE_PROP,
      }),
    },
  },
  {
    scope: "order",
    operation: "djinn.order",
    definition: {
      name: "darius_job_upsert",
      description: "Create or update a scheduled v2 job on the Control Plane (supports cron, checkCommand, skillPath, instructions, readsUntrustedExt, and fixedAllowedUrls).",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema(
        {
          workspace: { ...WORKSPACE_PROP, description: "Existing v2 workspace slug or ID." },
          slug: { type: "string", description: "Stable job slug within the workspace." },
          title: { type: "string", description: "Human-readable job title." },
          triggerKind: {
            type: "string",
            enum: ["schedule", "order", "vigil", "event"],
            description: "Job trigger kind (default 'schedule').",
          },
          scheduleCron: { type: "string", description: "Optional 5-field UTC cron schedule (for example '0 6 * * *')." },
          checkCommand: { type: "string", description: "Optional deterministic check shell command run inside the zero-network sandbox before calling an LLM." },
          skillPath: { type: "string", description: "Optional relative repo path to a skill markdown file loaded into the Task Djinn prompt." },
          instructions: { type: "string", description: "Optional inline job instructions prepended to the Task Djinn prompt." },
          fixedAllowedUrls: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of exact public https:// URLs (no query/fragment/credentials) pinned for read-only http_fetch.",
          },
          readsUntrustedExt: { type: "boolean", description: "Set true if the job reads untrusted external web content." },
          paused: { type: "boolean", description: "Set true to keep the job paused without dispatching runs." },
          isolationOverride: {
            type: "string",
            enum: ["container", "microvm"],
            description: "Optional isolation driver override.",
          },
          nextDueAt: { type: "string", description: "Optional explicit ISO-8601 nextDueAt override." },
          djinnId: { type: "string", description: "Optional owning Djinn ID." },
        },
        ["workspace", "slug", "title"],
      ),
    },
  },
  {
    scope: "order",
    operation: "djinn.order",
    definition: {
      name: "darius_memory_flush",
      description: "Trigger an immediate flush of unflushed Control Plane immutable events to the configured S3 Parquet/NDJSON sink.",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema({}),
    },
  },
  // --- Actions (order scope): v1-to-v2 tracker migration ---
  {
    scope: "order",
    operation: "tracker.write",
    definition: {
      name: "darius_v2_push_tracker",
      description: "Push local v1 markdown tracker tree(s) (store mode or git mode) one-way to the startup-configured v2 Control Plane with lossless parity verification.",
      annotations: WRITE_IDEMPOTENT,
      inputSchema: objectSchema({
        project: PROJECT_PROP,
        asSlug: { type: "string", description: "Optional target v2 workspace slug override (equivalent to --as)." },
        allProjects: { type: "boolean", description: "Push all discovered local projects (cannot combine with project or asSlug)." },
        dryRun: { type: "boolean", description: "Validate local tracker parsing and parity without touching the network." },
        cwd: CWD_PROP,
      }),
    },
  },
];

const TOOL_BY_NAME: ReadonlyMap<string, DariusToolSpec> = new Map(
  DARIUS_MCP_TOOLS.map((spec) => [spec.definition.name, spec]),
);

/** Look up a Darius MCP tool specification by name. */
export function findDariusTool(name: string): DariusToolSpec | null {
  return TOOL_BY_NAME.get(name) ?? null;
}

export interface HumanOnlyActionDescriptor {
  readonly action: string;
  readonly reason: string;
  readonly uiPath: string;
}

/**
 * Human-only `approve` actions that MCP agents can NEVER execute.
 * Keeping this explicit map lets the server return structured
 * `code: "human_approval_required"` guidance pointing to `/v2/ui` if an agent
 * ever guesses one of these names, while never listing them in `tools/list`.
 */
export const HUMAN_ONLY_ACTIONS: ReadonlyMap<string, HumanOnlyActionDescriptor> = new Map([
  [
    "darius_candle_answer",
    {
      action: "candle.answer",
      reason: "Answering a Candle writes a trusted human ruling and requires human approve scope with passkey step-up.",
      uiPath: "/v2/ui",
    },
  ],
  [
    "darius_candle_accept",
    {
      action: "candle.accept",
      reason: "Accepting a Candle writes a trusted human ruling and requires human approve scope with passkey step-up.",
      uiPath: "/v2/ui",
    },
  ],
  [
    "darius_candle_out",
    {
      action: "candle.out",
      reason: "Extinguishing a Candle requires human approve scope with passkey step-up.",
      uiPath: "/v2/ui",
    },
  ],
  [
    "darius_approval_resolve",
    {
      action: "approval.resolve",
      reason: "Resolving a capability approval requires human approve scope with WebAuthn passkey step-up.",
      uiPath: "/v2/ui",
    },
  ],
  [
    "darius_workspace_create",
    {
      action: "policy.write",
      reason: "Creating or adopting a workspace requires human policy.write approval and passkey step-up in /v2/ui.",
      uiPath: "/v2/ui",
    },
  ],
  [
    "darius_key_set",
    {
      action: "policy.write",
      reason: "Writing vaulted provider API keys is strictly human-only and never exposed over MCP.",
      uiPath: "/v2/ui/settings/models",
    },
  ],
  [
    "darius_model_override_set",
    {
      action: "policy.write",
      reason: "Setting or deleting trusted model overrides requires human approve scope.",
      uiPath: "/v2/ui/settings/models",
    },
  ],
  [
    "darius_fast_path_pin",
    {
      action: "policy.write",
      reason: "Pinning a fast-path script requires human approve scope with passkey step-up.",
      uiPath: "/v2/ui/workers",
    },
  ],
  [
    "darius_passkey_revoke",
    {
      action: "policy.write",
      reason: "Enrolling or revoking WebAuthn passkeys is strictly human-only in /v2/ui.",
      uiPath: "/v2/ui/settings/models#passkeys",
    },
  ],
]);

/** Return human-only action metadata when an agent attempts a forbidden approve-scope action name. */
export function findHumanOnlyAction(name: string): HumanOnlyActionDescriptor | null {
  return HUMAN_ONLY_ACTIONS.get(name) ?? null;
}
