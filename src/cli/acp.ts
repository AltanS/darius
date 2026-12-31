/**
 * `darius acp --project <project_id> [--database-url <url>]`
 *
 * Plug 1: Stateless ACP JSON-RPC 2.0 server over newline-delimited stdio
 * attached to Bay Postgres. Preflights immutable `project_bindings` before
 * serving `initialize`, `session/new`, `session/load`, `session/prompt`, and
 * `session/cancel`.
 */

import { createInterface } from "node:readline";

import { errorMessage } from "../runtime.ts";
import {
  createStoreAcpBayBackend,
  DariusAcpServer,
  PROJECT_ID_RE,
} from "../v2/collie/darius-acp.ts";
import { PostgresControlPlaneStore } from "../v2/control-plane/pg-store.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = [
  "usage: darius acp --project <prj_16hex> [--database-url <url>]",
  "",
  "Run stateless ACP JSON-RPC 2.0 over stdio attached to Bay Postgres.",
].join("\n");

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const val = args.flags[name];
  if (val === undefined || val === false) return undefined;
  if (val === true) throw new UsageError(`--${name} needs a value`);
  return val;
}

function envText(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw.length === 0 ? undefined : raw;
}

export const acpCommand: Command = {
  name: "acp",
  summary: "Run stateless ACP JSON-RPC 2.0 stdio adapter attached to Bay Postgres.",
  usage: "acp --project <project_id>",
  help: USAGE,
  flags: ["database-url"],
  async run(args: ParsedArgs): Promise<number> {
    const projectId = stringFlag(args, "project")?.trim() ?? "";
    if (projectId.length === 0) {
      throw new UsageError("darius acp requires --project <prj_16hex>");
    }
    if (!PROJECT_ID_RE.test(projectId)) {
      throw new UsageError(`invalid Collie project_id '${projectId}' (expected prj_<16hex>)`);
    }

    const databaseUrl = stringFlag(args, "database-url") ?? envText("DATABASE_URL");
    if (databaseUrl === undefined) {
      process.stderr.write("darius acp: DATABASE_URL or --database-url is required to attach to Bay Postgres\n");
      return 1;
    }

    try {
      const store = PostgresControlPlaneStore.connect(databaseUrl);
      const backend = createStoreAcpBayBackend({ store });
      const server = new DariusAcpServer({
        projectId,
        backend,
        emitLine: (line) => {
          process.stdout.write(`${line}\n`);
        },
      });

      const preflight = await server.preflight();
      if (!preflight.ok) {
        process.stderr.write(`darius acp preflight failed: ${preflight.error}\n`);
        return 1;
      }

      const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
      for await (const line of rl) {
        await server.handleLine(line);
      }
      return 0;
    } catch (cause) {
      process.stderr.write(`darius acp failed: ${errorMessage(cause)}\n`);
      return 1;
    }
  },
};
