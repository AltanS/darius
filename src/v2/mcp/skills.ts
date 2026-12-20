/**
 * Canonical Darius skills exposed as MCP Resources (`darius://skills/<slug>`)
 * and MCP Prompts (`darius-<slug>` plus parameterized workflow prompts).
 *
 * All procedure skill bodies are loaded directly from `skills/*.md` via
 * `PROCEDURE_SKILLS` and `skillSourceDir()` with zero text duplication.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { listCommands } from "../../cli/registry.ts";
import { PROCEDURE_SKILLS, renderSkill, skillSourceDir } from "../../cli/skill.ts";
import { isString, type JsonRecord } from "../contracts/json.ts";
import { VERSION } from "../../version.ts";
import type {
  McpPromptArgument,
  McpPromptDefinition,
  McpPromptResult,
  McpResourceDefinition,
  McpResourceReadResult,
} from "./protocol.ts";

export const SKILL_URI_PREFIX = "darius://skills/";

interface SkillDocument {
  readonly slug: string;
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly text: string;
}

interface FrontmatterMeta {
  readonly name: string | null;
  readonly description: string | null;
}

function parseFrontmatterMeta(markdown: string): FrontmatterMeta {
  if (!markdown.startsWith("---\n")) {
    return { name: null, description: null };
  }
  const endIdx = markdown.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { name: null, description: null };
  }
  const block = markdown.slice(4, endIdx);
  let name: string | null = null;
  let description: string | null = null;
  for (const rawLine of block.split("\n")) {
    const colon = rawLine.indexOf(":");
    if (colon === -1) continue;
    const key = rawLine.slice(0, colon).trim();
    const val = rawLine.slice(colon + 1).trim();
    if (key === "name" && val.length > 0) name = val;
    if (key === "description" && val.length > 0) description = val;
  }
  return { name, description };
}

function readCanonicalSkill(slug: string, sourceDir: string): SkillDocument | null {
  if (slug === "darius") {
    const text = renderSkill(listCommands(), VERSION);
    const meta = parseFrontmatterMeta(text);
    return {
      slug: "darius",
      uri: `${SKILL_URI_PREFIX}darius`,
      name: meta.name ?? "darius",
      description:
        meta.description ??
        "darius CLI: v1 tracker (milestones, specs, worklogs, vigils, rituals) and v2 Control Plane.",
      text,
    };
  }
  if (!PROCEDURE_SKILLS.includes(slug)) return null;
  const filePath = join(sourceDir, `${slug}.md`);
  if (!existsSync(filePath)) {
    throw new Error(`missing canonical skill file: ${filePath}`);
  }
  const text = readFileSync(filePath, "utf8");
  const meta = parseFrontmatterMeta(text);
  return {
    slug,
    uri: `${SKILL_URI_PREFIX}${slug}`,
    name: meta.name ?? `darius-${slug}`,
    description: meta.description ?? `Darius ${slug} procedure skill.`,
    text,
  };
}

function loadAllSkills(sourceDir: string): readonly SkillDocument[] {
  const docs: SkillDocument[] = [];
  const core = readCanonicalSkill("darius", sourceDir);
  if (core !== null) docs.push(core);
  for (const slug of PROCEDURE_SKILLS) {
    const doc = readCanonicalSkill(slug, sourceDir);
    if (doc !== null) docs.push(doc);
  }
  return docs;
}

function argString(args: JsonRecord, key: string): string | null {
  const val = args[key];
  if (!isString(val)) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatContextBlock(lines: readonly string[]): string {
  if (lines.length === 0) return "";
  return `## Session Parameters\n\n${lines.map((line) => `- ${line}`).join("\n")}\n\n`;
}

interface WorkflowPromptSpec {
  readonly definition: McpPromptDefinition;
  readonly render: (args: JsonRecord, sourceDir: string) => McpPromptResult;
}

function buildWorkflowPrompts(): readonly WorkflowPromptSpec[] {
  return [
    {
      definition: {
        name: "migrate-v1-to-v2",
        description:
          "Guided lossless v1-to-v2 tracker migration: inspect local layout, dry-run parity, handle human passkey adoption, push, and verify parity.",
        arguments: [
          { name: "project", description: "Local Darius project name (optional).", required: false },
          { name: "as_slug", description: "Target v2 workspace slug override when renaming or normalizing (optional).", required: false },
          { name: "repo_path", description: "Local checkout path to inspect (optional).", required: false },
        ],
      },
      render(args, sourceDir): McpPromptResult {
        const project = argString(args, "project");
        const asSlug = argString(args, "as_slug");
        const repoPath = argString(args, "repo_path");
        const skill = readCanonicalSkill("migrate-v2", sourceDir);
        const paramLines: string[] = [];
        if (project !== null) paramLines.push(`Target local project: \`${project}\``);
        if (asSlug !== null) paramLines.push(`Target v2 workspace slug (\`asSlug\` / \`--as\`): \`${asSlug}\``);
        if (repoPath !== null) paramLines.push(`Local checkout path (\`cwd\`): \`${repoPath}\``);
        paramLines.push(
          "Preferred MCP tools: `darius_root`, `darius_v2_push_tracker`, `darius_workspace_get`, `darius_workspaces_list`, `darius_milestones_list`.",
        );
        const body = `${formatContextBlock(paramLines)}${skill?.text ?? "Use darius_root and darius_v2_push_tracker to migrate cleanly."}`;
        return {
          description: "Guided v1-to-v2 lossless tracker migration workflow.",
          messages: [
            {
              role: "user",
              content: { type: "text", text: body },
            },
          ],
        };
      },
    },
    {
      definition: {
        name: "work-loop",
        description:
          "Drive the Darius Work Loop for a project or spec: plan, check spec, implement, verify, and run pre-commit checks.",
        arguments: [
          { name: "project", description: "Local project name or v2 workspace slug (optional).", required: false },
          { name: "milestone", description: "Target milestone slug (optional).", required: false },
          { name: "spec", description: "Target spec path or ID (optional).", required: false },
        ],
      },
      render(args, sourceDir): McpPromptResult {
        const project = argString(args, "project");
        const milestone = argString(args, "milestone");
        const spec = argString(args, "spec");
        const skill = readCanonicalSkill("work", sourceDir);
        const paramLines: string[] = [];
        if (project !== null) paramLines.push(`Project / workspace: \`${project}\``);
        if (milestone !== null) paramLines.push(`Milestone: \`${milestone}\``);
        if (spec !== null) paramLines.push(`Spec: \`${spec}\``);
        paramLines.push(
          "Preferred MCP tools: `darius_root`, `darius_work_plan`, `darius_spec_check`, `darius_work_verify`, `darius_work_commit_check`.",
        );
        return {
          description: "Darius Work Loop procedure with session parameters.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${formatContextBlock(paramLines)}${skill?.text ?? ""}`,
              },
            },
          ],
        };
      },
    },
    {
      definition: {
        name: "triage-candles",
        description:
          "Inspect lit decision Candles, gather context from Djinns and memory, and present clear options for the human operator without bypassing approve scope.",
        arguments: [
          { name: "workspace", description: "Optional workspace slug or ID filter.", required: false },
        ],
      },
      render(args, sourceDir): McpPromptResult {
        const workspace = argString(args, "workspace");
        const skill = readCanonicalSkill("candle", sourceDir);
        const paramLines: string[] = [];
        if (workspace !== null) paramLines.push(`Workspace filter: \`${workspace}\``);
        paramLines.push(
          "Preferred MCP tools: `darius_candles_list`, `darius_djinns_list`, `darius_djinn_thread`, `darius_memory_query`, `darius_candle_light`.",
        );
        paramLines.push(
          "Security invariant: MCP agents never answer, accept, or extinguish Candles. Hand the `/v2/ui` link to the human operator for approval.",
        );
        return {
          description: "Triage lit Candles and prepare clear options for human decision.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${formatContextBlock(paramLines)}${skill?.text ?? ""}`,
              },
            },
          ],
        };
      },
    },
    {
      definition: {
        name: "umbrella-discovery",
        description:
          "Locate Darius projects inside an umbrella workspace or across linked repos using Darius tools without scanning disk or the store directly.",
        arguments: [
          { name: "cwd", description: "Starting directory path (optional).", required: false },
          { name: "project", description: "Explicit project name to inspect (optional).", required: false },
        ],
      },
      render(args): McpPromptResult {
        const cwd = argString(args, "cwd");
        const project = argString(args, "project");
        const paramLines: string[] = [];
        if (cwd !== null) paramLines.push(`Starting directory (\`cwd\`): \`${cwd}\``);
        if (project !== null) paramLines.push(`Requested project: \`${project}\``);
        const guide = [
          "# Umbrella Workspace Discovery",
          "",
          "Follow the one-project-per-folder rule. Never inspect `~/.local/share/darius` directly or scan arbitrary disk paths.",
          "",
          "1. Call `darius_root` (pass `cwd` or `project` if provided). Inspect `mode`, `trackerRoot`, `project`, `belowProjects`, and `nearbyProjects`.",
          "2. If `mode` is `none`, use `belowProjects` or `nearbyProjects` to pick the child checkout and re-run `darius_root` with that `cwd` or `project`.",
          "3. Call `darius_workspaces_list` to compare local projects against registered v2 workspaces and unregistered worker-discovered repositories.",
          "4. Call `darius_workspace_get` for the chosen slug to inspect registration state and any passkey adoption link.",
          "5. Call `darius_due` with `allProjects: true` if you need a cross-project view of due rituals and vigils.",
        ].join("\n");
        return {
          description: "Discover Darius projects in umbrella checkouts and v2 workers.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${formatContextBlock(paramLines)}${guide}`,
              },
            },
          ],
        };
      },
    },
    {
      definition: {
        name: "crystal-compile",
        description:
          "Compile a stable recurring v2 Djinn job into a read-only Git-pinned exit-75 fast-path script with held-out replay verification and a promotion Candle.",
        arguments: [
          { name: "workspace", description: "Target v2 workspace slug or ID (optional).", required: false },
          { name: "job_slug", description: "Target recurring job slug (optional).", required: false },
        ],
      },
      render(args, sourceDir): McpPromptResult {
        const workspace = argString(args, "workspace");
        const jobSlug = argString(args, "job_slug");
        const skill = readCanonicalSkill("crystal-compiler", sourceDir);
        const paramLines: string[] = [];
        if (workspace !== null) paramLines.push(`Workspace: \`${workspace}\``);
        if (jobSlug !== null) paramLines.push(`Job slug: \`${jobSlug}\``);
        paramLines.push(
          "Security invariant: fast-path pinning requires human approve scope with passkey step-up. Propose promotion through a Candle.",
        );
        return {
          description: "Crystal compiler fast-path synthesis and held-out verification.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${formatContextBlock(paramLines)}${skill?.text ?? ""}`,
              },
            },
          ],
        };
      },
    },
  ];
}

const WORKFLOW_PROMPTS = buildWorkflowPrompts();
const WORKFLOW_PROMPT_BY_NAME: ReadonlyMap<string, WorkflowPromptSpec> = new Map(
  WORKFLOW_PROMPTS.map((item) => [item.definition.name, item]),
);

const SKILL_PROMPT_ARGS: readonly McpPromptArgument[] = [
  { name: "project", description: "Optional local project or v2 workspace context.", required: false },
  { name: "context", description: "Optional extra task context for this procedure.", required: false },
];

export interface McpSkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly uri: string;
  readonly description: string;
}

export interface McpSkillEntry extends McpSkillSummary {
  readonly text: string;
}

export interface McpSkillsCatalog {
  listResources(): readonly McpResourceDefinition[];
  readResource(uri: string): McpResourceReadResult | null;
  listPrompts(): readonly McpPromptDefinition[];
  getPrompt(name: string, args: JsonRecord): McpPromptResult | null;
  listSkillSummaries(): readonly McpSkillSummary[];
  listWorkflowPrompts(): readonly McpPromptDefinition[];
  getSkillByRef(ref: string): McpSkillEntry | null;
}

/** Create an MCP skills catalog sourced directly from canonical `skills/*.md` files. */
export function createMcpSkillsCatalog(sourceDir: string = skillSourceDir()): McpSkillsCatalog {
  return {
    listResources(): readonly McpResourceDefinition[] {
      return loadAllSkills(sourceDir).map((doc) => ({
        uri: doc.uri,
        name: doc.name,
        description: doc.description,
        mimeType: "text/markdown",
      }));
    },

    listSkillSummaries(): readonly McpSkillSummary[] {
      return loadAllSkills(sourceDir).map((doc) => ({
        slug: doc.slug,
        name: doc.name,
        uri: doc.uri,
        description: doc.description,
      }));
    },

    listWorkflowPrompts(): readonly McpPromptDefinition[] {
      return WORKFLOW_PROMPTS.map((w) => w.definition);
    },

    getSkillByRef(ref: string): McpSkillEntry | null {
      const trimmed = ref.trim();
      if (trimmed.length === 0) return null;
      let slug = trimmed;
      if (slug.startsWith(SKILL_URI_PREFIX)) {
        slug = slug.slice(SKILL_URI_PREFIX.length);
      } else if (slug.startsWith("darius-") && slug !== "darius-darius") {
        slug = slug.slice("darius-".length);
      }
      if (slug.length === 0 || slug.includes("/") || slug.includes("..")) return null;
      const doc = readCanonicalSkill(slug, sourceDir);
      if (doc === null) return null;
      return {
        slug: doc.slug,
        name: doc.name,
        uri: doc.uri,
        description: doc.description,
        text: doc.text,
      };
    },

    readResource(uri: string): McpResourceReadResult | null {
      if (!uri.startsWith(SKILL_URI_PREFIX)) return null;
      const slug = uri.slice(SKILL_URI_PREFIX.length);
      if (slug.length === 0 || slug.includes("/") || slug.includes("..")) return null;
      const doc = readCanonicalSkill(slug, sourceDir);
      if (doc === null) return null;
      return {
        contents: [
          {
            uri: doc.uri,
            mimeType: "text/markdown",
            text: doc.text,
          },
        ],
      };
    },

    listPrompts(): readonly McpPromptDefinition[] {
      const prompts: McpPromptDefinition[] = WORKFLOW_PROMPTS.map((w) => w.definition);
      for (const slug of PROCEDURE_SKILLS) {
        const doc = readCanonicalSkill(slug, sourceDir);
        if (doc === null) continue;
        prompts.push({
          name: `darius-${slug}`,
          description: doc.description,
          arguments: SKILL_PROMPT_ARGS,
        });
      }
      return prompts;
    },

    getPrompt(name: string, args: JsonRecord): McpPromptResult | null {
      const workflow = WORKFLOW_PROMPT_BY_NAME.get(name);
      if (workflow !== undefined) {
        return workflow.render(args, sourceDir);
      }
      if (!name.startsWith("darius-")) return null;
      const slug = name.slice("darius-".length);
      if (!PROCEDURE_SKILLS.includes(slug)) return null;
      const doc = readCanonicalSkill(slug, sourceDir);
      if (doc === null) return null;
      const paramLines: string[] = [];
      const project = argString(args, "project");
      const context = argString(args, "context");
      if (project !== null) paramLines.push(`Project / workspace: \`${project}\``);
      if (context !== null) paramLines.push(`Context: ${context}`);
      return {
        description: doc.description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `${formatContextBlock(paramLines)}${doc.text}`,
            },
          },
        ],
      };
    },
  };
}
