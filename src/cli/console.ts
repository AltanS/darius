/**
 * `darius console`: interactive slash-command TUI for setup, auth, local/remote DB,
 * backup destinations, live fleet status, Candles, and talking directly to Djinns.
 */

import { createDefaultConsoleContext, executeConsoleLine, runConsole } from "../v2/console/app.ts";
import { isString } from "../v2/contracts/json.ts";
import { UsageError, type Command } from "./registry.ts";
import { isInteractive } from "./tui.ts";

export const consoleCommand: Command = {
  name: "console",
  flags: ["exec"],
  summary: "interactive console: auth, local/remote DB, backups, status, and Djinn chat",
  usage: "console [status | --exec <slash-command>]",
  async run(args): Promise<number> {
    const ctx = createDefaultConsoleContext();
    const execLine = args.flags.exec;
    if (isString(execLine)) {
      const result = await executeConsoleLine(execLine, ctx);
      for (const line of result.lines) console.log(line);
      return 0;
    }
    const sub = args.positional[0];
    if (sub === "status") {
      const result = await executeConsoleLine("/status", ctx);
      for (const line of result.lines) console.log(line);
      return 0;
    }
    if (sub !== undefined) {
      throw new UsageError(`unknown console subcommand: ${sub}. Use 'darius console', 'darius console status', or 'darius console --exec "<cmd>"'.`);
    }
    if (!isInteractive()) {
      throw new UsageError("console needs a terminal (TTY), or pass 'status' or --exec '<command>'");
    }
    return runConsole(ctx);
  },
};
