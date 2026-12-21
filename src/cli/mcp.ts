/**
 * `darius mcp [--project <name>] [--url <url>] [--cwd <dir>]`
 *
 * Local newline-delimited JSON-RPC 2.0 MCP server over stdio.
 * Exposes the shared Darius tool, prompt, and resource catalog:
 * - Local CLI/tracker operations (honoring `--project`, `cwd`, and umbrella discovery)
 * - Remote v2 Control Plane operations proxied to `POST <origin>/v2/mcp` with
 *   strict origin-scoped console token handling
 * - Canonical Darius skills exposed as MCP Prompts and MCP Resources
 *
 * Security invariants:
 * - Refused inside unattended ritual or sandboxed runs (`DARIUS_RUN`,
 *   `DARIUS_RUN_POLICY`, or sandbox mask).
 * - Non-loopback Control Plane URLs require `https://`; embedded credentials are refused.
 * - Protocol output goes exclusively to stdout (one JSON line per response);
 *   diagnostics go only to stderr.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { isInsideMask } from "../core/sandbox.ts";
import { createLocalMcpAdapter } from "../v2/mcp/local-adapter.ts";
import { normalizeControlPlaneOrigin } from "../v2/mcp/origin.ts";
import { JSONRPC_INVALID_REQUEST, jsonRpcError } from "../v2/mcp/protocol.ts";
import { dispatchMcpJsonRpcText } from "../v2/mcp/server.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const USAGE = "usage: darius mcp [--project <name>] [--url <url>] [--cwd <dir>] [--remote-only]";
const MAX_STDIO_LINE_BYTES = 25 * 1024 * 1024;

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function envNonEmpty(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

async function writeResponseLine(payload: string): Promise<void> {
  await new Promise<void>((resolveWrite) => {
    if (process.stdout.write(`${payload}\n`)) {
      resolveWrite();
    } else {
      process.stdout.once("drain", resolveWrite);
    }
  });
}

async function runStdioLoop(opts: {
  readonly cwd: string;
  readonly defaultProject?: string;
  readonly urlOverride?: string;
  readonly remoteOnly?: boolean;
}): Promise<number> {
  const adapter = createLocalMcpAdapter(opts);

  return await new Promise<number>((resolveExit) => {
    let buffer = "";
    let ended = false;
    let settled = false;
    let chain: Promise<void> = Promise.resolve();

    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("error", onError);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      process.stdin.pause();
      process.stdin.destroy();
      resolveExit(code);
    };

    const handleLine = async (trimmed: string): Promise<void> => {
      if (Buffer.byteLength(trimmed, "utf8") > MAX_STDIO_LINE_BYTES) {
        const errObj = jsonRpcError(
          null,
          JSONRPC_INVALID_REQUEST,
          `request exceeds ${String(MAX_STDIO_LINE_BYTES)} byte limit`,
          { code: "payload_too_large" },
        );
        await writeResponseLine(JSON.stringify(errObj));
        return;
      }
      const outcome = await dispatchMcpJsonRpcText(trimmed, adapter);
      if (outcome.response !== null) {
        await writeResponseLine(JSON.stringify(outcome.response));
      }
    };

    const enqueueLine = (rawLine: string): void => {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) return;
      chain = chain
        .then(() => handleLine(trimmed))
        .catch((cause) => {
          console.error(`darius mcp: ${cause instanceof Error ? cause.message : String(cause)}`);
          return undefined;
        });
    };

    const flushAndFinish = (): void => {
      const trailing = buffer;
      buffer = "";
      if (trailing.trim().length > 0) enqueueLine(trailing);
      void chain.then(
        () => {
          finish(0);
          return undefined;
        },
        (cause) => {
          console.error(`darius mcp: ${cause instanceof Error ? cause.message : String(cause)}`);
          finish(1);
          return undefined;
        },
      );
    };

    const onData = (chunk: string): void => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > MAX_STDIO_LINE_BYTES && !buffer.includes("\n")) {
        const errObj = jsonRpcError(
          null,
          JSONRPC_INVALID_REQUEST,
          `request exceeds ${String(MAX_STDIO_LINE_BYTES)} byte limit`,
          { code: "payload_too_large" },
        );
        buffer = "";
        chain = chain
          .then(() => writeResponseLine(JSON.stringify(errObj)))
          .then(() => {
            finish(1);
            return undefined;
          });
        return;
      }
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        enqueueLine(line);
        nl = buffer.indexOf("\n");
      }
    };

    const onEnd = (): void => {
      if (ended) return;
      ended = true;
      flushAndFinish();
    };

    const onError = (cause: Error): void => {
      console.error(`darius mcp: stdin error: ${cause.message}`);
      finish(1);
    };

    const onSignal = (): void => {
      finish(0);
    };

    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
    process.stdin.resume();
  });
}

async function runMcp(args: ParsedArgs): Promise<number> {
  if (args.positional.length > 0) throw new UsageError(USAGE);

  if (
    envNonEmpty("DARIUS_RUN") !== undefined ||
    envNonEmpty("DARIUS_RUN_POLICY") !== undefined ||
    isInsideMask()
  ) {
    throw new Error("darius mcp cannot run inside an unattended ritual or sandboxed run");
  }

  const project = stringFlag(args, "project");
  const rawUrl = stringFlag(args, "url");
  const urlOverride = rawUrl !== undefined ? normalizeControlPlaneOrigin(rawUrl) : undefined;
  const rawCwd = stringFlag(args, "cwd");
  const cwd = rawCwd !== undefined ? resolve(process.cwd(), rawCwd) : process.cwd();
  if (!existsSync(cwd)) {
    throw new Error(`--cwd directory does not exist: ${cwd}`);
  }
  const remoteOnly = args.flags["remote-only"] === true || envNonEmpty("DARIUS_MCP_REMOTE_ONLY") === "1";

  return await runStdioLoop({
    cwd,
    defaultProject: project,
    urlOverride,
    remoteOnly,
  });
}

export const mcpCommand: Command = {
  name: "mcp",
  help: USAGE,
  flags: ["url", "cwd", "remote-only"],
  summary: "run the Darius MCP JSON-RPC 2.0 server over stdio (local tracker + v2 Control Plane + skills)",
  usage: "mcp [--project <name>] [--url <url>] [--cwd <dir>] [--remote-only]",
  run: runMcp,
};
