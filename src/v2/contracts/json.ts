/** Small typed JSON helpers shared by all darius v2 contract validators. */

import type { JsonValue } from "../../core/model.ts";

export type JsonRecord = { readonly [key: string]: JsonValue };

export interface ParseOk<T> {
  readonly ok: true;
  readonly value: T;
}

export interface ParseErr {
  readonly ok: false;
  readonly error: string;
}

export type ParseResult<T> = ParseOk<T> | ParseErr;

export function ok<T>(value: T): ParseOk<T> {
  return { ok: true, value };
}

export function err(error: string): ParseErr {
  return { ok: false, error };
}

export function isJsonRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

export function isNonEmptyString(value: JsonValue | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isBoolean(value: JsonValue | undefined): value is boolean {
  return typeof value === "boolean";
}

export function isFiniteNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function readStringArray(value: JsonValue | undefined): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (!isString(item)) return null;
    out.push(item);
  }
  return out;
}

export function parseJsonRecord(raw: string): ParseResult<JsonRecord> {
  try {
    const parsed: JsonValue = JSON.parse(raw);
    if (!isJsonRecord(parsed)) return err("expected a JSON object");
    return ok(parsed);
  } catch {
    return err("invalid JSON syntax");
  }
}
