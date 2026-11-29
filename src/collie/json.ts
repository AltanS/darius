/** Small readers for JSON of unknown shape, shared by src/collie/ and src/cli/collie.ts. */

import type { JsonValue } from "../core/model.ts";

export type JsonRecord = { readonly [key: string]: JsonValue };

export function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The text of a field, or undefined when it is not text. */
export function textOf(value: JsonValue | undefined): string | undefined {
  return isText(value) ? value : undefined;
}

/** The parsed JSON of `text`, or undefined when it does not parse. */
export function parseJson(text: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}
