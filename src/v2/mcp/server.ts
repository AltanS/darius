/**
 * Shared JSON-RPC 2.0 MCP server dispatcher supporting:
 * - `initialize`, `notifications/initialized`, `ping`
 * - `tools/list`, `tools/call` (with strict pre-dispatch JSON Schema validation)
 * - `prompts/list`, `prompts/get`
 * - `resources/list`, `resources/read`, `resources/templates/list`
 *
 * Transport-agnostic: used identically by remote Streamable HTTP
 * (`POST /v2/mcp`) and local stdio (`darius mcp`).
 */

import type { JsonValue } from "../../core/model.ts";
import { isJsonRecord, isNonEmptyString, isString, type JsonRecord } from "../contracts/json.ts";
import { VERSION } from "../../version.ts";
import { findHumanOnlyAction } from "./catalog.ts";
import {
  hasJsonValueNulByte,
  JSONRPC_INTERNAL_ERROR,
  JSONRPC_INVALID_PARAMS,
  JSONRPC_INVALID_REQUEST,
  JSONRPC_METHOD_NOT_FOUND,
  JSONRPC_PARSE_ERROR,
  jsonRpcError,
  jsonRpcResult,
  MCP_RESOURCE_NOT_FOUND,
  negotiateProtocolVersion,
  parseJsonRpcObject,
  parseJsonValue,
  serializePromptDefinition,
  serializeResourceDefinition,
  serializeToolDefinition,
  serializeToolResult,
  validateToolArguments,
  type JsonRpcRequest,
  type McpPromptDefinition,
  type McpPromptResult,
  type McpResourceDefinition,
  type McpResourceReadResult,
  type McpToolDefinition,
  type McpToolResult,
} from "./protocol.ts";

export interface McpServerAdapter {
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly instructions?: string;
  listTools(): readonly McpToolDefinition[];
  callTool(name: string, args: JsonRecord): Promise<McpToolResult>;
  listPrompts(): readonly McpPromptDefinition[];
  getPrompt(name: string, args: JsonRecord): Promise<McpPromptResult | null>;
  listResources(): readonly McpResourceDefinition[];
  readResource(uri: string): Promise<McpResourceReadResult | null>;
}

export interface McpDispatchOutcome {
  /** Null when the incoming message(s) were pure JSON-RPC notifications (HTTP 202, no stdio write). */
  readonly response: JsonValue | null;
  /** Suggested HTTP status for Streamable HTTP transport. */
  readonly httpStatus: 200 | 202 | 400;
}

const DEFAULT_INSTRUCTIONS =
  "Darius MCP server for local and v2 Control Plane tracker workflows, DuckDB memory queries, SEP-3415 MCP events, v1-to-v2 migration, and canonical procedure skills. Prefer these MCP tools over shelling out or inspecting ~/.local/share/darius. Before multi-step procedures (such as migrating v1 to v2, driving the Work Loop, triaging Candles, or compiling fast paths), call darius_skills_list / darius_skill_get (or read MCP Resources darius://skills/<slug> / MCP Prompts). Human-only approve actions (answering Candles, resolving capability approvals, passkey workspace adoption, vaulted keys, model overrides, fast-path pinning) must be completed by the human operator in /v2/ui.";

function isNotification(req: JsonRpcRequest): boolean {
  return req.id === undefined;
}

function serializePromptResult(res: McpPromptResult): JsonRecord {
  const messages: JsonValue[] = res.messages.map((m) => ({
    role: m.role,
    content: {
      type: m.content.type,
      text: m.content.text,
    },
  }));
  if (res.description !== undefined) {
    return { description: res.description, messages };
  }
  return { messages };
}

function serializeResourceReadResult(res: McpResourceReadResult): JsonRecord {
  return {
    contents: res.contents.map((entry) => ({
      uri: entry.uri,
      mimeType: entry.mimeType,
      text: entry.text,
    })),
  };
}

function validateStringRecord(raw: JsonRecord): boolean {
  for (const val of Object.values(raw)) {
    if (!isString(val)) return false;
  }
  return true;
}

async function handleSingleRequest(
  req: JsonRpcRequest,
  adapter: McpServerAdapter,
): Promise<JsonRecord | null> {
  if (isNotification(req)) {
    return null;
  }

  const id = req.id;
  if (id === undefined) return null;
  const params = req.params ?? {};

  try {
    switch (req.method) {
      case "initialize": {
        const requestedVersion = isString(params.protocolVersion) ? params.protocolVersion : null;
        const protocolVersion = negotiateProtocolVersion(requestedVersion);
        return jsonRpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: adapter.serverName ?? "darius",
            version: adapter.serverVersion ?? VERSION,
          },
          instructions: adapter.instructions ?? DEFAULT_INSTRUCTIONS,
        });
      }

      case "ping": {
        return jsonRpcResult(id, {});
      }

      case "tools/list": {
        const tools = adapter.listTools().map(serializeToolDefinition);
        return jsonRpcResult(id, { tools });
      }

      case "tools/call": {
        if (!isNonEmptyString(params.name)) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, "tools/call requires a non-empty string 'name'");
        }
        if (params.arguments !== undefined && !isJsonRecord(params.arguments)) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, "tools/call 'arguments' must be a JSON object");
        }
        const toolName = params.name.trim();
        const toolArgs = params.arguments ?? {};

        // Allow adapter to return structured human_approval_required guidance for forbidden human-only names.
        if (findHumanOnlyAction(toolName) !== null) {
          const refused = await adapter.callTool(toolName, toolArgs);
          return jsonRpcResult(id, serializeToolResult(refused));
        }

        const definition = adapter.listTools().find((tool) => tool.name === toolName);
        if (definition === undefined) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, `unknown tool: ${toolName}`);
        }

        const validated = validateToolArguments(definition.inputSchema, toolArgs);
        if (!validated.ok) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, `invalid arguments for ${toolName}: ${validated.error}`, {
            code: "invalid_params",
            tool: toolName,
          });
        }

        const result = await adapter.callTool(toolName, validated.value);
        return jsonRpcResult(id, serializeToolResult(result));
      }

      case "prompts/list": {
        const prompts = adapter.listPrompts().map(serializePromptDefinition);
        return jsonRpcResult(id, { prompts });
      }

      case "prompts/get": {
        if (!isNonEmptyString(params.name)) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, "prompts/get requires a non-empty string 'name'");
        }
        if (params.arguments !== undefined) {
          if (!isJsonRecord(params.arguments) || !validateStringRecord(params.arguments)) {
            return jsonRpcError(
              id,
              JSONRPC_INVALID_PARAMS,
              "prompts/get 'arguments' must be an object mapping argument names to strings",
            );
          }
        }
        const promptName = params.name.trim();
        const promptArgs = isJsonRecord(params.arguments) ? params.arguments : {};
        const prompt = await adapter.getPrompt(promptName, promptArgs);
        if (prompt === null) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, `unknown prompt: ${promptName}`);
        }
        return jsonRpcResult(id, serializePromptResult(prompt));
      }

      case "resources/list": {
        const resources = adapter.listResources().map(serializeResourceDefinition);
        return jsonRpcResult(id, { resources });
      }

      case "resources/templates/list": {
        return jsonRpcResult(id, { resourceTemplates: [] });
      }

      case "resources/read": {
        if (!isNonEmptyString(params.uri)) {
          return jsonRpcError(id, JSONRPC_INVALID_PARAMS, "resources/read requires a non-empty string 'uri'");
        }
        const uri = params.uri.trim();
        const resource = await adapter.readResource(uri);
        if (resource === null) {
          return jsonRpcError(id, MCP_RESOURCE_NOT_FOUND, `resource not found: ${uri}`, { uri });
        }
        return jsonRpcResult(id, serializeResourceReadResult(resource));
      }

      default: {
        return jsonRpcError(id, JSONRPC_METHOD_NOT_FOUND, `method not found: ${req.method}`);
      }
    }
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    return jsonRpcError(id, JSONRPC_INTERNAL_ERROR, msg);
  }
}

/**
 * Parse and dispatch a raw JSON-RPC 2.0 payload (single message or batch array)
 * against an MCP server adapter.
 */
export async function dispatchMcpJsonRpcText(
  rawText: string,
  adapter: McpServerAdapter,
): Promise<McpDispatchOutcome> {
  const parsed = parseJsonValue(rawText);
  if (!parsed.ok) {
    const isNul = parsed.error.includes("NUL");
    return {
      httpStatus: 400,
      response: jsonRpcError(
        null,
        isNul ? JSONRPC_INVALID_REQUEST : JSONRPC_PARSE_ERROR,
        parsed.error,
        isNul ? { code: "invalid_nul_byte" } : undefined,
      ),
    };
  }
  return await dispatchMcpJsonRpcValue(parsed.value, adapter);
}

/** Dispatch an already-parsed JsonValue (object or batch array) against an MCP server adapter. */
export async function dispatchMcpJsonRpcValue(
  value: JsonValue,
  adapter: McpServerAdapter,
): Promise<McpDispatchOutcome> {
  if (hasJsonValueNulByte(value)) {
    return {
      httpStatus: 400,
      response: jsonRpcError(null, JSONRPC_INVALID_REQUEST, "request JSON must not contain NUL bytes", {
        code: "invalid_nul_byte",
      }),
    };
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return {
        httpStatus: 400,
        response: jsonRpcError(null, JSONRPC_INVALID_REQUEST, "JSON-RPC batch array must not be empty"),
      };
    }
    const responses: JsonRecord[] = [];
    for (const item of value) {
      const checked = parseJsonRpcObject(item);
      if (!checked.ok) {
        responses.push(jsonRpcError(null, JSONRPC_INVALID_REQUEST, checked.error));
        continue;
      }
      const res = await handleSingleRequest(checked.value, adapter);
      if (res !== null) responses.push(res);
    }
    if (responses.length === 0) {
      return { httpStatus: 202, response: null };
    }
    return { httpStatus: 200, response: responses };
  }

  const checked = parseJsonRpcObject(value);
  if (!checked.ok) {
    return {
      httpStatus: 400,
      response: jsonRpcError(null, JSONRPC_INVALID_REQUEST, checked.error),
    };
  }

  const res = await handleSingleRequest(checked.value, adapter);
  if (res === null) {
    return { httpStatus: 202, response: null };
  }
  return { httpStatus: 200, response: res };
}
