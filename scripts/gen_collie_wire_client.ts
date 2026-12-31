/**
 * Collie Wire v2 `/v2/schema` parity verifier and fixture generator.
 *
 * Usage:
 *   bun scripts/gen_collie_wire_client.ts --self-check
 *   bun scripts/gen_collie_wire_client.ts --schema /path/to/collie-schema.json --verify
 *   bun scripts/gen_collie_wire_client.ts --schema https://collie.example.internal/v2/schema --verify
 *   bun scripts/gen_collie_wire_client.ts --emit-fixture /tmp/collie-v2-schema.json
 */

import { readFileSync, writeFileSync } from "node:fs";

import type { JsonValue } from "../src/core/model.ts";
import { errorMessage } from "../src/runtime.ts";
import {
  COLLIE_WIRE_V2_OPS,
  type CollieOpSchemaEntry,
  type CollieWireSchemaDocument,
} from "../src/v2/collie/schema-client.ts";
import { isFiniteNumber, isJsonRecord, isNonEmptyString, isString } from "../src/v2/contracts/json.ts";

export interface SchemaParityReport {
  readonly ok: boolean;
  readonly schemaVersion: number;
  readonly missingInClient: readonly string[];
  readonly extraInClient: readonly string[];
  readonly paramMismatches: readonly string[];
}

/** Build the canonical Collie v2 `/v2/schema` JSON document expected by Darius. */
export function buildCanonicalCollieSchemaFixture(): CollieWireSchemaDocument {
  return {
    version: 2,
    ops: COLLIE_WIRE_V2_OPS.map((entry) => ({
      op: entry.op,
      requiredParams: [...entry.requiredParams],
    })),
  };
}

/** Parse a raw `/v2/schema` JSON string into a validated `CollieWireSchemaDocument`. */
export function parseCollieSchemaJson(raw: string): CollieWireSchemaDocument {
  const parsed: JsonValue = JSON.parse(raw);
  if (!isJsonRecord(parsed) || !Array.isArray(parsed.ops)) {
    throw new Error("schema JSON must be an object with an 'ops' array");
  }
  const ops: { readonly op: string; readonly requiredParams?: readonly string[] }[] = [];
  for (const item of parsed.ops) {
    if (isString(item) && item.trim().length > 0) {
      ops.push({ op: item.trim() });
      continue;
    }
    if (!isJsonRecord(item)) continue;
    const opName = isNonEmptyString(item.op)
      ? item.op
      : isNonEmptyString(item.name)
        ? item.name
        : null;
    if (opName === null) continue;
    const rawReq = item.requiredParams ?? item.required_params;
    const requiredParams = Array.isArray(rawReq)
      ? rawReq.filter((v): v is string => isString(v))
      : undefined;
    ops.push(requiredParams !== undefined ? { op: opName, requiredParams } : { op: opName });
  }
  return {
    version: isFiniteNumber(parsed.version) ? parsed.version : 2,
    ops,
  };
}

/** Compare a Collie `/v2/schema` document against Darius's typed client ops for zero drift. */
export function verifyCollieSchemaParity(
  schema: CollieWireSchemaDocument,
  clientOps: readonly CollieOpSchemaEntry[] = COLLIE_WIRE_V2_OPS,
): SchemaParityReport {
  const schemaByOp = new Map<string, readonly string[] | undefined>();
  for (const entry of schema.ops) {
    schemaByOp.set(entry.op, entry.requiredParams);
  }
  const clientByOp = new Map<string, CollieOpSchemaEntry>();
  for (const entry of clientOps) {
    clientByOp.set(entry.op, entry);
  }

  const missingInClient: string[] = [];
  const extraInClient: string[] = [];
  const paramMismatches: string[] = [];

  for (const [op, reqParams] of schemaByOp.entries()) {
    const clientEntry = clientByOp.get(op);
    if (clientEntry === undefined) {
      missingInClient.push(op);
      continue;
    }
    if (reqParams !== undefined) {
      const schemaSet = new Set(reqParams);
      const clientSet = new Set(clientEntry.requiredParams);
      for (const param of schemaSet) {
        if (!clientSet.has(param)) {
          paramMismatches.push(`${op}: missing required param '${param}' in client`);
        }
      }
      for (const param of clientSet) {
        if (!schemaSet.has(param)) {
          paramMismatches.push(`${op}: extra required param '${param}' not in schema`);
        }
      }
    }
  }

  for (const op of clientByOp.keys()) {
    if (!schemaByOp.has(op)) {
      extraInClient.push(op);
    }
  }

  missingInClient.sort();
  extraInClient.sort();
  paramMismatches.sort();

  return {
    ok: missingInClient.length === 0 && extraInClient.length === 0 && paramMismatches.length === 0,
    schemaVersion: schema.version,
    missingInClient,
    extraInClient,
    paramMismatches,
  };
}

async function loadSchemaSource(source: string): Promise<CollieWireSchemaDocument> {
  if (source.startsWith("http://") || source.startsWith("https://")) {
    const response = await fetch(source, { headers: { accept: "application/json" } });
    if (!response.ok) {
      throw new Error(`failed to fetch schema from ${source}: HTTP ${String(response.status)}`);
    }
    return parseCollieSchemaJson(await response.text());
  }
  return parseCollieSchemaJson(readFileSync(source, "utf8"));
}

async function runCli(argv: readonly string[]): Promise<number> {
  let schemaSource: string | null = null;
  let emitFixturePath: string | null = null;
  let selfCheck = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--self-check") {
      selfCheck = true;
    } else if (arg === "--schema") {
      schemaSource = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === "--emit-fixture") {
      emitFixturePath = argv[i + 1] ?? null;
      i += 1;
    }
  }

  if (emitFixturePath !== null) {
    const fixture = buildCanonicalCollieSchemaFixture();
    writeFileSync(emitFixturePath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
    console.log(`Wrote canonical Collie Wire v2 schema fixture to ${emitFixturePath}`);
    return 0;
  }

  const schema =
    schemaSource !== null
      ? await loadSchemaSource(schemaSource)
      : selfCheck || argv.length === 0
        ? buildCanonicalCollieSchemaFixture()
        : buildCanonicalCollieSchemaFixture();

  const report = verifyCollieSchemaParity(schema);
  if (!report.ok) {
    console.error(JSON.stringify(report, null, 2));
    return 1;
  }
  console.log(
    `Collie Wire v2 schema parity OK (${String(COLLIE_WIRE_V2_OPS.length)} ops, v${String(report.schemaVersion)})`,
  );
  return 0;
}

if (import.meta.main) {
  try {
    const code = await runCli(process.argv.slice(2));
    process.exit(code);
  } catch (cause) {
    console.error(`gen_collie_wire_client failed: ${errorMessage(cause)}`);
    process.exit(1);
  }
}
