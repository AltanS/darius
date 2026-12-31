#!/usr/bin/env bun
/**
 * Export Darius reference documentation in schemaVersion 1 JSON for static docs sites
 * (CLI commands, Console slash commands, MCP catalog, Environment variables, Data model).
 *
 * Zero runtime dependencies; runs under Bun or Node >= 22.6:
 *   bun scripts/export_docs_ref.ts --out /tmp/darius-ref
 *   node scripts/export_docs_ref.ts --out /tmp/darius-ref
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BOOLEAN_FLAGS, GLOBAL_FLAGS } from "../src/cli/args.ts";
import { registerCommands } from "../src/cli/commands.ts";
import { listCommands } from "../src/cli/registry.ts";
import { LEGACY_VERBS } from "../src/core/kinds.ts";
import { OPERATION_SCOPE } from "../src/v2/contracts/api.ts";
import { CONSOLE_SLASH_COMMANDS } from "../src/v2/contracts/console.ts";
import { DARIUS_V2_ENV_SPECS, type DariusEnvSpec } from "../src/v2/contracts/env-spec.ts";
import { EVENT_KINDS } from "../src/v2/contracts/events.ts";
import { isJsonRecord, isString, readStringArray, type JsonRecord } from "../src/v2/contracts/json.ts";
import { DARIUS_MCP_EVENT_CATALOG } from "../src/v2/contracts/mcp-events.ts";
import { DARIUS_MCP_TOOLS, HUMAN_ONLY_ACTIONS } from "../src/v2/mcp/catalog.ts";
import { createMcpSkillsCatalog } from "../src/v2/mcp/skills.ts";
import { VERSION } from "../src/version.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");

const LEAK_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: "anthropic_api_key", re: new RegExp(`${["sk", "ant", "api"].join("-")}[A-Za-z0-9_-]{16,}`, "u") },
  { label: "openrouter_api_key", re: new RegExp(`${["sk", "or", "v1"].join("-")}-[0-9a-fA-F]{16,}`, "u") },
  { label: "github_pat", re: new RegExp(`${["ghp", ""].join("_")}[A-Za-z0-9]{20,}`, "u") },
  { label: "aws_access_key", re: new RegExp(`${["AK", "IA"].join("")}[0-9A-Z]{16}`, "u") },
  { label: "private_tailnet_domain", re: /\.ts\.[a-z0-9-]+\.com\b|\b[a-z0-9-]+\.ts\.net\b/iu },
];

export interface PublicDocEntry {
  readonly slug: string;
  readonly route: string;
  readonly path: string;
  readonly section: string;
  readonly title: string;
  readonly optional?: boolean;
}

export const PUBLIC_DOC_MANIFEST: readonly PublicDocEntry[] = [
  { slug: "quickstart", route: "/quickstart", path: "docs/v2/quickstart.md", section: "Start", title: "Quickstart" },
  { slug: "install", route: "/install", path: "docs/v2/install.md", section: "Start", title: "Install" },
  { slug: "concepts", route: "/concepts", path: "docs/v2/architecture.md", section: "Learn", title: "Concepts" },
  { slug: "mcp", route: "/mcp", path: "docs/v2/mcp.md", section: "Learn", title: "Connect agents over MCP" },
  { slug: "console-and-ui", route: "/console-and-ui", path: "docs/v2/console-and-ui.md", section: "Learn", title: "Console and web UI" },
  { slug: "self-hosting", route: "/self-hosting", path: "docs/v2/self-hosting.md", section: "Operate", title: "Self-hosting" },
  { slug: "security", route: "/security", path: "docs/v2/security.md", section: "Operate", title: "Security" },
  { slug: "upgrading-from-v1", route: "/upgrading-from-v1", path: "docs/v2/cutover.md", section: "Migrate", title: "Upgrading from v1", optional: true },
];

export interface RefGroup {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

export interface CliFlagItem {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description: string;
}

export interface CliRefItem {
  readonly id: string;
  readonly path: readonly string[];
  readonly usage: string;
  readonly summary: string;
  readonly description?: string;
  readonly group: string;
  readonly deprecated?: boolean;
  readonly flags?: readonly CliFlagItem[];
}

export interface CliRefDoc {
  readonly schemaVersion: 1;
  readonly kind: "cli";
  readonly title: string;
  readonly slug: string;
  readonly sourceRef: string;
  readonly generatedBy: string;
  readonly intro: string;
  readonly groups: readonly RefGroup[];
  readonly globalFlags?: readonly string[];
  readonly items: readonly CliRefItem[];
}

export interface McpParamItem {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly enum?: readonly string[];
  readonly description: string;
}

export interface McpRefItem {
  readonly id: string;
  readonly name: string;
  readonly category: "tool" | "resource" | "prompt" | "event" | "human_only";
  readonly group: string;
  readonly scope?: string;
  readonly operation?: string;
  readonly uriTemplate?: string;
  readonly uiPath?: string;
  readonly summary: string;
  readonly annotations?: {
    readonly readOnly: boolean;
    readonly destructive: boolean;
    readonly idempotent: boolean;
  };
  readonly params?: readonly McpParamItem[];
  readonly inputSchema?: JsonRecord;
  readonly deliveryModes?: readonly string[];
}

export interface McpRefDoc {
  readonly schemaVersion: 1;
  readonly kind: "mcp";
  readonly title: string;
  readonly slug: string;
  readonly sourceRef: string;
  readonly generatedBy: string;
  readonly intro: string;
  readonly groups: readonly RefGroup[];
  readonly items: readonly McpRefItem[];
}

export interface EnvRefItem extends DariusEnvSpec {
  readonly id: string;
}

export interface EnvRefDoc {
  readonly schemaVersion: 1;
  readonly kind: "env";
  readonly title: string;
  readonly slug: string;
  readonly sourceRef: string;
  readonly generatedBy: string;
  readonly intro: string;
  readonly groups: readonly RefGroup[];
  readonly items: readonly EnvRefItem[];
}

export interface ModelFieldItem {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly description: string;
}

export interface ModelRefItem {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  readonly format: "sql" | "toml" | "json" | "struct";
  readonly summary: string;
  readonly fields: readonly ModelFieldItem[];
}

export interface DataModelRefDoc {
  readonly schemaVersion: 1;
  readonly kind: "model";
  readonly title: string;
  readonly slug: string;
  readonly sourceRef: string;
  readonly generatedBy: string;
  readonly intro: string;
  readonly groups: readonly RefGroup[];
  readonly items: readonly ModelRefItem[];
}

export interface DocsReferenceIndexEntry {
  readonly kind: "cli" | "mcp" | "env" | "model";
  readonly slug: string;
  readonly file: string;
  readonly title: string;
}

export interface DocsManifest {
  readonly schemaVersion: 1;
  readonly product: "darius";
  readonly version: string;
  readonly sourceRef: string;
  readonly generatedBy: string;
  readonly docs: readonly PublicDocEntry[];
  readonly references: readonly DocsReferenceIndexEntry[];
}

export interface ExportDocsBundle {
  readonly manifest: DocsManifest;
  readonly cli: CliRefDoc;
  readonly console: CliRefDoc;
  readonly mcp: McpRefDoc;
  readonly env: EnvRefDoc;
  readonly dataModel: DataModelRefDoc;
}

const V2_CLI_COMMANDS = new Set(["acp", "admin", "console", "mcp", "memory", "pair", "v2", "vault", "skill", "update", "help"]);

function slugifyId(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function parseDuckDbViews(sqlText: string): readonly ModelRefItem[] {
  const views: ModelRefItem[] = [];
  const viewRegex = /CREATE OR REPLACE VIEW\s+([a-z0-9_]+)\s+AS\s+([\s\S]*?);/gu;
  for (const match of sqlText.matchAll(viewRegex)) {
    const name = match[1] ?? "";
    const body = match[2] ?? "";
    const selectBlocks = [...body.matchAll(/SELECT\s+([\s\S]*?)\s+FROM\b/gu)];
    const finalSelect = selectBlocks.at(-1)?.[1] ?? "";
    const fields: ModelFieldItem[] = [];
    for (const rawLine of finalSelect.split("\n")) {
      const line = rawLine.trim().replace(/,$/u, "");
      if (line.length === 0 || line.startsWith("--")) continue;
      const aliasMatch = /\bAS\s+([a-z0-9_]+)$/iu.exec(line);
      const colName = aliasMatch !== null ? (aliasMatch[1] ?? "") : line.replace(/[^a-z0-9_]/giu, "");
      if (colName.length === 0) continue;
      fields.push({
        name: colName,
        type: colName.endsWith("_at") ? "TIMESTAMP" : colName === "seq" ? "BIGINT" : "VARCHAR",
        description: line === colName ? "" : line,
      });
    }
    views.push({
      id: `view-${slugifyId(name)}`,
      name,
      group: "duckdb-views",
      format: "sql",
      summary: "Read-only DuckDB analytical view over immutable event logs.",
      fields,
    });
  }
  return views;
}

function extractMcpParams(inputSchema: JsonRecord): readonly McpParamItem[] {
  const props = inputSchema.properties;
  if (!isJsonRecord(props)) return [];
  const requiredList = readStringArray(inputSchema.required) ?? [];
  const requiredSet = new Set(requiredList);
  const out: McpParamItem[] = [];

  for (const [name, rawDef] of Object.entries(props)) {
    if (!isJsonRecord(rawDef)) continue;
    const baseType = isString(rawDef.type) ? rawDef.type : "any";
    const itemsObj = rawDef.items;
    const itemType = isJsonRecord(itemsObj) && isString(itemsObj.type) ? itemsObj.type : null;
    const typeVal = baseType === "array" && itemType !== null ? `array<${itemType}>` : baseType;
    const descVal = isString(rawDef.description) ? rawDef.description : "";
    const enumVal = readStringArray(rawDef.enum);
    if (enumVal !== null && enumVal.length > 0) {
      out.push({
        name,
        type: typeVal,
        required: requiredSet.has(name),
        enum: enumVal,
        description: descVal,
      });
    } else {
      out.push({
        name,
        type: typeVal,
        required: requiredSet.has(name),
        description: descVal,
      });
    }
  }
  return out;
}

interface MutableEnvRefItem {
  id: string;
  name: string;
  group: DariusEnvSpec["group"];
  type: DariusEnvSpec["type"];
  required: boolean;
  requiredInProd?: boolean;
  default?: string;
  secret?: boolean;
  description: string;
  example?: string;
  usedBy: readonly string[];
}

function toEnvRefItem(spec: DariusEnvSpec): EnvRefItem {
  const item: MutableEnvRefItem = {
    id: `env-${slugifyId(spec.name)}`,
    name: spec.name,
    group: spec.group,
    type: spec.type,
    required: spec.required,
    description: spec.description,
    usedBy: spec.usedBy,
  };
  if (spec.requiredInProd !== undefined) item.requiredInProd = spec.requiredInProd;
  if (spec.default !== undefined) item.default = spec.default;
  if (spec.secret !== undefined) item.secret = spec.secret;
  if (spec.example !== undefined) item.example = spec.example;
  return item;
}

/** Build the complete schemaVersion 1 reference bundle directly from Darius source contracts. */
export function buildDocsReferenceBundle(): ExportDocsBundle {
  if (listCommands().length === 0) registerCommands();
  const commands = listCommands();
  const sourceRef = `v${VERSION}`;

  const cliItems: CliRefItem[] = [];
  for (const cmd of commands) {
    const flags: CliFlagItem[] = (cmd.flags ?? []).map((flag) => ({
      name: `--${flag}`,
      type: BOOLEAN_FLAGS.has(flag) ? "boolean" : "string",
      required: false,
      description: "",
    }));
    const base: CliRefItem = {
      id: `cli-${slugifyId(cmd.name)}`,
      path: ["darius", cmd.name],
      usage: `darius ${cmd.usage}`,
      summary: cmd.summary,
      group: V2_CLI_COMMANDS.has(cmd.name) ? "v2" : "local",
      flags,
    };
    if (cmd.help !== undefined) {
      cliItems.push(Object.assign({}, base, { description: cmd.help }));
    } else {
      cliItems.push(base);
    }
  }
  for (const verb of [...LEGACY_VERBS].toSorted()) {
    cliItems.push({
      id: `verb-${slugifyId(verb)}`,
      path: ["darius", verb],
      usage: `darius ${verb}`,
      summary: "Legacy local tracker verb.",
      group: "tracker-verbs",
      deprecated: true,
    });
  }

  const cli: CliRefDoc = {
    schemaVersion: 1,
    kind: "cli",
    title: "CLI Reference",
    slug: "reference/cli",
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    intro: "Generated directly from `src/cli/commands.ts`, `src/cli/args.ts`, and `src/core/kinds.ts`.",
    groups: [
      { id: "v2", title: "v2 Platform & Client", description: "Commands for the v2 Control Plane, console, MCP, pairing, and vaulted keys." },
      { id: "local", title: "Local / Legacy CLI", description: "Local host, ritual, and legacy tracker commands." },
      { id: "tracker-verbs", title: "Legacy Tracker Verbs", description: "Tracker verbs dispatched in local v1 store or git mode." },
    ],
    globalFlags: [...GLOBAL_FLAGS].toSorted(),
    items: cliItems,
  };

  const consoleRef: CliRefDoc = {
    schemaVersion: 1,
    kind: "cli",
    title: "Console Slash Commands",
    slug: "reference/console",
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    intro: "Generated directly from `CONSOLE_SLASH_COMMANDS` in `src/v2/contracts/console.ts`.",
    groups: [{ id: "slash", title: "Slash Commands", description: "Interactive commands inside `darius console` and `darius console --exec`." }],
    items: CONSOLE_SLASH_COMMANDS.map((spec) => ({
      id: `console-${slugifyId(spec.name)}`,
      path: [`/${spec.name}`],
      usage: spec.usage,
      summary: spec.summary,
      group: "slash",
    })),
  };

  const skillsCatalog = createMcpSkillsCatalog(join(REPO_ROOT, "skills"));
  const mcpItems: McpRefItem[] = [];
  for (const spec of DARIUS_MCP_TOOLS) {
    mcpItems.push({
      id: `mcp-tool-${slugifyId(spec.definition.name)}`,
      name: spec.definition.name,
      category: "tool",
      group: spec.scope === "read" ? "tools-read" : "tools-order",
      scope: spec.scope,
      operation: spec.operation,
      summary: spec.definition.description,
      annotations: {
        readOnly: spec.definition.annotations?.readOnlyHint ?? false,
        destructive: spec.definition.annotations?.destructiveHint ?? false,
        idempotent: spec.definition.annotations?.idempotentHint ?? false,
      },
      params: extractMcpParams(spec.definition.inputSchema),
      inputSchema: spec.definition.inputSchema,
    });
  }
  for (const res of skillsCatalog.listResources()) {
    mcpItems.push({
      id: `mcp-res-${slugifyId(res.name)}`,
      name: res.name,
      category: "resource",
      group: "resources",
      uriTemplate: res.uri,
      summary: res.description,
    });
  }
  for (const prompt of skillsCatalog.listPrompts()) {
    mcpItems.push({
      id: `mcp-prompt-${slugifyId(prompt.name)}`,
      name: prompt.name,
      category: "prompt",
      group: "prompts",
      summary: prompt.description,
      params: (prompt.arguments ?? []).map((arg) => ({
        name: arg.name,
        type: "string",
        required: arg.required ?? false,
        description: arg.description,
      })),
    });
  }
  for (const ev of DARIUS_MCP_EVENT_CATALOG) {
    mcpItems.push({
      id: `mcp-event-${slugifyId(ev.name)}`,
      name: ev.name,
      category: "event",
      group: "events",
      summary: ev.description,
      deliveryModes: [...ev.deliveryModes],
    });
  }
  for (const [name, desc] of HUMAN_ONLY_ACTIONS.entries()) {
    mcpItems.push({
      id: `mcp-human-${slugifyId(name)}`,
      name,
      category: "human_only",
      group: "human-only",
      scope: "approve",
      operation: desc.action,
      summary: desc.reason,
      uiPath: desc.uiPath,
    });
  }

  const mcp: McpRefDoc = {
    schemaVersion: 1,
    kind: "mcp",
    title: "MCP Tools, Resources, Prompts & Events",
    slug: "reference/mcp",
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    intro: "Generated directly from `DARIUS_MCP_TOOLS`, `HUMAN_ONLY_ACTIONS`, `src/v2/mcp/skills.ts`, and `DARIUS_MCP_EVENT_CATALOG`.",
    groups: [
      { id: "tools-read", title: "Read Tools", description: "Tools authorized at `read` scope." },
      { id: "tools-order", title: "Order Tools", description: "Tools authorized at `order` scope (never `approve`)." },
      { id: "resources", title: "Skill Resources", description: "Canonical Darius skills served over MCP." },
      { id: "prompts", title: "Prompts", description: "Workflow and skill prompts exposed by the MCP server." },
      { id: "events", title: "Outbound MCP Events (SEP-3415)", description: "Workspace event streams deliverable via poll, stream, or webhook." },
      { id: "human-only", title: "Forbidden Human-Only Actions", description: "Actions never executable via MCP; agents receive `/v2/ui` guidance." },
    ],
    items: mcpItems,
  };

  const envItems: EnvRefItem[] = [];
  for (const spec of DARIUS_V2_ENV_SPECS) {
    envItems.push(toEnvRefItem(spec));
  }
  const env: EnvRefDoc = {
    schemaVersion: 1,
    kind: "env",
    title: "Environment Variables",
    slug: "reference/configuration",
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    intro: "Generated directly from `DARIUS_V2_ENV_SPECS` in `src/v2/contracts/env-spec.ts`.",
    groups: [
      { id: "control-plane", title: "Control Plane", description: "Server, Postgres, auth, passkey, and vault settings." },
      { id: "s3-sink", title: "S3 Parquet Event Sink", description: "Optional periodic event archival to S3-compatible object storage." },
      { id: "worker", title: "Machine Worker Daemon", description: "Sandbox driver, repo routing, and approval wait settings." },
      { id: "client-mcp", title: "CLI & MCP Client", description: "Client origin pinning and remote-only MCP settings." },
    ],
    items: envItems,
  };

  const duckdbSql = readFileSync(join(REPO_ROOT, "sql/v2/duckdb_views.sql"), "utf8");
  const dataModel: DataModelRefDoc = {
    schemaVersion: 1,
    kind: "model",
    title: "Data Model, DuckDB Views & Auth Matrix",
    slug: "reference/data-model",
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    intro: "Generated directly from `sql/v2/duckdb_views.sql`, `EVENT_KINDS`, and `OPERATION_SCOPE`.",
    groups: [
      { id: "duckdb-views", title: "DuckDB Analytical Views", description: "Read-only SQL views exposed to Djinns and operators over immutable events." },
      { id: "event-kinds", title: "Immutable Event Kinds", description: "Append-only event types recorded in Postgres and flushed to Parquet." },
      { id: "auth-matrix", title: "API Operation Scopes", description: "Minimum token scope required for each API operation (`approve` is human-only)." },
    ],
    items: [
      ...parseDuckDbViews(duckdbSql),
      {
        id: "model-event-kinds",
        name: "EventKind",
        group: "event-kinds",
        format: "json",
        summary: "Allowed values for `events.kind`.",
        fields: [...EVENT_KINDS].toSorted().map((kind) => ({
          name: kind,
          type: "string",
          required: true,
          description: `Immutable event kind \`${kind}\`.`,
        })),
      },
      {
        id: "model-operation-scope",
        name: "OPERATION_SCOPE",
        group: "auth-matrix",
        format: "struct",
        summary: "Three-scope authorization map (`read`, `order`, human-only `approve`).",
        fields: Object.entries(OPERATION_SCOPE).map(([op, scope]) => ({
          name: op,
          type: scope,
          required: true,
          description: scope === "approve" ? "Human-only `approve` scope." : `Requires \`${scope}\` scope.`,
        })),
      },
    ],
  };

  const manifest: DocsManifest = {
    schemaVersion: 1,
    product: "darius",
    version: VERSION,
    sourceRef,
    generatedBy: "scripts/export_docs_ref.ts",
    docs: PUBLIC_DOC_MANIFEST,
    references: [
      { kind: "cli", slug: "reference/cli", file: "cli.json", title: cli.title },
      { kind: "cli", slug: "reference/console", file: "console.json", title: consoleRef.title },
      { kind: "mcp", slug: "reference/mcp", file: "mcp.json", title: mcp.title },
      { kind: "env", slug: "reference/configuration", file: "env.json", title: env.title },
      { kind: "model", slug: "reference/data-model", file: "data-model.json", title: dataModel.title },
    ],
  };

  return { manifest, cli, console: consoleRef, mcp, env, dataModel };
}

function assertNoLeaks(fileName: string, content: string): void {
  for (const { label, re } of LEAK_PATTERNS) {
    if (re.test(content)) {
      throw new Error(`leak check failed on generated ${fileName}: matched ${label}`);
    }
  }
}

export function writeDocsReferenceBundle(outDir: string): ExportDocsBundle {
  const bundle = buildDocsReferenceBundle();
  mkdirSync(outDir, { recursive: true });
  const files: readonly (readonly [string, object])[] = [
    ["manifest.json", bundle.manifest],
    ["cli.json", bundle.cli],
    ["console.json", bundle.console],
    ["mcp.json", bundle.mcp],
    ["env.json", bundle.env],
    ["data-model.json", bundle.dataModel],
  ];
  for (const [name, data] of files) {
    const json = `${JSON.stringify(data, null, 2)}\n`;
    assertNoLeaks(name, json);
    writeFileSync(join(outDir, name), json, "utf8");
  }
  return bundle;
}

if (import.meta.main) {
  const outIdx = process.argv.indexOf("--out");
  const outArg = outIdx !== -1 ? process.argv[outIdx + 1] : undefined;
  const outDir = resolve(outArg ?? "site-ref");
  const bundle = writeDocsReferenceBundle(outDir);
  console.log(
    `Exported ${String(bundle.manifest.references.length)} reference JSON files into ${outDir} (v${bundle.manifest.version})`,
  );
}
