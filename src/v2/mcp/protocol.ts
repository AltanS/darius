/**
 * Zero-dependency JSON-RPC 2.0 and Model Context Protocol (MCP) wire types,
 * strict schema/argument validators, iterative NUL-byte guards, and response
 * builders shared by both remote Streamable HTTP (`POST /v2/mcp`) and local
 * stdio (`darius mcp`).
 */

import type { JsonValue } from "../../core/model.ts";
import {
  err,
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  ok,
  type JsonRecord,
  type ParseResult,
} from "../contracts/json.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const SUPPORTED_MCP_PROTOCOL_VERSIONS: readonly string[] = [
  "2025-03-26",
  "2024-11-05",
];

export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;
/** Standard MCP error code for resource not found (`-32002`). */
export const MCP_RESOURCE_NOT_FOUND = -32002;

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: JsonRecord;
}

export interface McpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonRecord;
  readonly annotations?: McpToolAnnotations;
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpToolResult {
  readonly content: readonly McpTextContent[];
  readonly structuredContent?: JsonRecord;
  readonly isError?: boolean;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
}

export interface McpPromptDefinition {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly McpPromptArgument[];
}

export interface McpPromptMessage {
  readonly role: "user" | "assistant";
  readonly content: McpTextContent;
}

export interface McpPromptResult {
  readonly description?: string;
  readonly messages: readonly McpPromptMessage[];
}

export interface McpResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceContents {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
}

export interface McpResourceReadResult {
  readonly contents: readonly McpResourceContents[];
}

/**
 * Iteratively detect NUL bytes in any parsed JSON value (strings, arrays,
 * object keys and values). Iterative traversal prevents stack overflow on
 * deeply nested JSON payloads.
 */
export function hasJsonValueNulByte(root: JsonValue): boolean {
  const stack: JsonValue[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    if (isString(current)) {
      if (current.includes("\0")) return true;
      continue;
    }
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        const entry = current[i];
        if (entry !== undefined) stack.push(entry);
      }
      continue;
    }
    if (isJsonRecord(current)) {
      for (const [key, entry] of Object.entries(current)) {
        if (key.includes("\0")) return true;
        stack.push(entry);
      }
    }
  }
  return false;
}

/** Parse arbitrary JSON text into a typed JsonValue and reject NUL bytes fail-closed. */
export function parseJsonValue(raw: string): ParseResult<JsonValue> {
  if (raw.includes("\0")) return err("request must not contain NUL bytes");
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return err("invalid JSON syntax");
  }
  if (hasJsonValueNulByte(parsed)) return err("request JSON must not contain NUL bytes");
  return ok(parsed);
}

function isValidRpcId(value: JsonValue | undefined): value is JsonRpcId {
  // Per MCP spec, request IDs must be non-null strings or finite numbers.
  if (isString(value)) return true;
  if (isFiniteNumber(value)) return true;
  return false;
}

/** Validate a single parsed JSON value as a JSON-RPC 2.0 / MCP request or notification. */
export function parseJsonRpcObject(value: JsonValue): ParseResult<JsonRpcRequest> {
  if (!isJsonRecord(value)) return err("JSON-RPC message must be an object");
  if (value.jsonrpc !== "2.0") return err("jsonrpc must equal '2.0'");
  if (!isNonEmptyString(value.method)) return err("method must be a non-empty string");
  const hasIdProp = Object.prototype.hasOwnProperty.call(value, "id");
  const rawId = value.id;
  if (hasIdProp && !isValidRpcId(rawId)) {
    return err("id must be a non-null string or finite number");
  }
  if (value.params !== undefined && !isJsonRecord(value.params)) {
    return err("params must be a JSON object when provided");
  }
  const hasParams = value.params !== undefined;
  if (hasIdProp && isValidRpcId(rawId) && hasParams) {
    return ok({
      jsonrpc: "2.0",
      id: rawId,
      method: value.method,
      params: value.params,
    });
  }
  if (hasIdProp && isValidRpcId(rawId)) {
    return ok({
      jsonrpc: "2.0",
      id: rawId,
      method: value.method,
    });
  }
  if (hasParams) {
    return ok({
      jsonrpc: "2.0",
      method: value.method,
      params: value.params,
    });
  }
  return ok({
    jsonrpc: "2.0",
    method: value.method,
  });
}

function validateValueAgainstSchema(
  schema: JsonRecord,
  value: JsonValue,
  path: string,
): string | null {
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((candidate) => candidate === value);
    if (!matched) {
      const allowed = schema.enum.map((v) => String(v)).join(", ");
      return `${path} must be one of: ${allowed}`;
    }
  }

  const expectedType = isString(schema.type) ? schema.type : null;
  if (expectedType === "string") {
    if (!isString(value)) return `${path} must be a string`;
    return null;
  }
  if (expectedType === "boolean") {
    if (!isBoolean(value)) return `${path} must be a boolean`;
    return null;
  }
  if (expectedType === "integer" || expectedType === "number") {
    if (!isFiniteNumber(value)) return `${path} must be a ${expectedType}`;
    if (expectedType === "integer" && !Number.isInteger(value)) {
      return `${path} must be an integer`;
    }
    if (isFiniteNumber(schema.minimum) && value < schema.minimum) {
      return `${path} must be >= ${String(schema.minimum)}`;
    }
    if (isFiniteNumber(schema.maximum) && value > schema.maximum) {
      return `${path} must be <= ${String(schema.maximum)}`;
    }
    return null;
  }
  if (expectedType === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    if (isFiniteNumber(schema.minItems) && value.length < schema.minItems) {
      return `${path} must contain at least ${String(schema.minItems)} item(s)`;
    }
    if (isJsonRecord(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        const entry = value[i];
        if (entry === undefined) continue;
        const itemErr = validateValueAgainstSchema(schema.items, entry, `${path}[${String(i)}]`);
        if (itemErr !== null) return itemErr;
      }
    }
    return null;
  }
  if (expectedType === "object") {
    if (!isJsonRecord(value)) return `${path} must be an object`;
    const props = isJsonRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!isString(reqKey)) continue;
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          return `missing required argument '${path === "arguments" ? reqKey : `${path}.${reqKey}`}'`;
        }
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          return `unknown argument '${path === "arguments" ? key : `${path}.${key}`}'`;
        }
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      const propSchema = props[key];
      if (!isJsonRecord(propSchema)) continue;
      const childPath = path === "arguments" ? key : `${path}.${key}`;
      const childErr = validateValueAgainstSchema(propSchema, entry, childPath);
      if (childErr !== null) return childErr;
    }
    return null;
  }
  return null;
}

/** Validate tool call arguments strictly against a tool's JSON Schema before dispatch. */
export function validateToolArguments(schema: JsonRecord, args: JsonRecord): ParseResult<JsonRecord> {
  const problem = validateValueAgainstSchema(schema, args, "arguments");
  if (problem !== null) return err(problem);
  return ok(args);
}

/** Negotiate protocol version: echo client version if supported, else server latest. */
export function negotiateProtocolVersion(clientVersion: string | null): string {
  if (clientVersion !== null && SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(clientVersion)) {
    return clientVersion;
  }
  return MCP_PROTOCOL_VERSION;
}

/** Build a JSON-RPC 2.0 success response object. */
export function jsonRpcResult(id: JsonRpcId, result: JsonValue): JsonRecord {
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

/** Build a JSON-RPC 2.0 error response object. */
export function jsonRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: JsonValue,
): JsonRecord {
  const errorBody: JsonRecord =
    data === undefined ? { code, message } : { code, message, data };
  return {
    jsonrpc: "2.0",
    id,
    error: errorBody,
  };
}

/** Serialize an McpToolResult into a plain JsonRecord for JSON-RPC transport. */
export function serializeToolResult(result: McpToolResult): JsonRecord {
  const content: JsonValue[] = result.content.map((item) => ({
    type: item.type,
    text: item.text,
  }));
  if (result.structuredContent !== undefined && result.isError === true) {
    return { content, structuredContent: result.structuredContent, isError: true };
  }
  if (result.structuredContent !== undefined) {
    return { content, structuredContent: result.structuredContent };
  }
  if (result.isError === true) {
    return { content, isError: true };
  }
  return { content };
}

/** Build a successful MCP tool result with both readable summary text and structured JSON. */
export function toolSuccess(data: JsonRecord, summary?: string): McpToolResult {
  const jsonText = JSON.stringify(data, null, 2);
  const content: McpTextContent[] =
    summary !== undefined && summary.trim().length > 0
      ? [
          { type: "text", text: summary.trim() },
          { type: "text", text: jsonText },
        ]
      : [{ type: "text", text: jsonText }];
  return {
    content,
    structuredContent: data,
  };
}

/** Build an MCP tool error result (`isError: true`) carrying structured machine-readable fields. */
export function toolError(message: string, extra?: JsonRecord): McpToolResult {
  const entries: [string, JsonValue][] = [
    ["ok", false],
    ["error", message],
  ];
  if (extra !== undefined) {
    for (const [key, value] of Object.entries(extra)) {
      entries.push([key, value]);
    }
  }
  const structured: JsonRecord = Object.fromEntries(entries);
  return {
    isError: true,
    content: [
      { type: "text", text: message },
      { type: "text", text: JSON.stringify(structured, null, 2) },
    ],
    structuredContent: structured,
  };
}

/** Serialize an McpToolDefinition into a plain JsonRecord. */
export function serializeToolDefinition(tool: McpToolDefinition): JsonRecord {
  if (tool.annotations === undefined) {
    return {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    };
  }
  const annEntries: [string, JsonValue][] = [];
  if (tool.annotations.readOnlyHint !== undefined) annEntries.push(["readOnlyHint", tool.annotations.readOnlyHint]);
  if (tool.annotations.destructiveHint !== undefined) annEntries.push(["destructiveHint", tool.annotations.destructiveHint]);
  if (tool.annotations.idempotentHint !== undefined) annEntries.push(["idempotentHint", tool.annotations.idempotentHint]);
  if (tool.annotations.openWorldHint !== undefined) annEntries.push(["openWorldHint", tool.annotations.openWorldHint]);
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: Object.fromEntries(annEntries),
  };
}

/** Serialize an McpPromptDefinition into a plain JsonRecord. */
export function serializePromptDefinition(prompt: McpPromptDefinition): JsonRecord {
  if (prompt.arguments === undefined || prompt.arguments.length === 0) {
    return {
      name: prompt.name,
      description: prompt.description,
    };
  }
  const args: JsonValue[] = prompt.arguments.map((arg): JsonRecord =>
    arg.required !== undefined
      ? { name: arg.name, description: arg.description, required: arg.required }
      : { name: arg.name, description: arg.description },
  );
  return {
    name: prompt.name,
    description: prompt.description,
    arguments: args,
  };
}

/** Serialize an McpResourceDefinition into a plain JsonRecord. */
export function serializeResourceDefinition(resource: McpResourceDefinition): JsonRecord {
  return {
    uri: resource.uri,
    name: resource.name,
    description: resource.description,
    mimeType: resource.mimeType,
  };
}
