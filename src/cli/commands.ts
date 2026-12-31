/**
 * The fixed list of command modules wired into the CLI.
 *
 * Every command module (src/cli/<name>.ts) EXPORTS its `Command` objects and
 * never registers itself. This file imports them and registers each one, in
 * one place. A bare side-effect import would fail oxlint's
 * import/no-unassigned-import, and a module that registers itself at import
 * time is registered twice the moment a test imports it too.
 *
 * Add a command: export it from its module, import it here, add it to
 * COMMANDS.
 */

import { register, type Command } from "./registry.ts";
import { acpCommand } from "./acp.ts";
import { adminCommand } from "./admin.ts";
import { boxCommand } from "./box.ts";
import { dueCommand } from "./due.ts";
import { emailCommand } from "./email.ts";
import { findingCommand } from "./finding.ts";
import { candleCommand } from "./candle.ts";
import { collieCommand } from "./collie.ts";
import { consoleCommand } from "./console.ts";
import { digestCommand } from "./digest.ts";
import { harnessCommand } from "./harness.ts";
import { inboxCommand } from "./inbox.ts";
import { importCommand } from "./import.ts";
import { initCommand } from "./init.ts";
import { keyCommand } from "./key.ts";
import { linkCommand } from "./link.ts";
import { loginCommand } from "./login.ts";
import { markerCommand } from "./marker.ts";
import { mcpCommand } from "./mcp.ts";
import { memoryCommand } from "./memory.ts";
import { milestoneCommand } from "./milestone.ts";
import { orderCommand } from "./order.ts";
import { onboardCommand } from "./onboard.ts";
import { pairCommand } from "./pair.ts";
import { policyCheckCommand } from "./policy-check.ts";
import { profileCommand } from "./profile.ts";
import { pushCommand } from "./push.ts";
import { restoreCommand } from "./restore.ts";
import { ritualCommand } from "./ritual.ts";
import { rootCommand } from "./root.ts";
import { runCommand } from "./run.ts";
import { runDueCommand } from "./run-due.ts";
import { selftestCommand } from "./selftest.ts";
import { serveCommand } from "./serve.ts";
import { setupCommand } from "./setup.ts";
import { skillCommand } from "./skill.ts";
import { snapshotCommand } from "./snapshot.ts";
import { specCommand } from "./spec.ts";
import { syncCommand } from "./sync.ts";
import { treeCommand } from "./tree.ts";
import { tuiCommand } from "./tui.ts";
import { unlinkCommand } from "./unlink.ts";
import { updateCommand } from "./update.ts";
import { v2Command } from "./v2.ts";
import { vaultCommand } from "./vault.ts";
import { vigilCommand } from "./vigil.ts";
import { watchCommand } from "./watch.ts";
import { workCommand } from "./work.ts";

const COMMANDS: readonly Command[] = [
  acpCommand,
  adminCommand,
  boxCommand,
  dueCommand,
  emailCommand,
  findingCommand,
  candleCommand,
  collieCommand,
  consoleCommand,
  digestCommand,
  harnessCommand,
  inboxCommand,
  importCommand,
  initCommand,
  keyCommand,
  loginCommand,
  linkCommand,
  unlinkCommand,
  markerCommand,
  mcpCommand,
  memoryCommand,
  milestoneCommand,
  onboardCommand,
  orderCommand,
  pairCommand,
  policyCheckCommand,
  profileCommand,
  pushCommand,
  restoreCommand,
  ritualCommand,
  rootCommand,
  runCommand,
  runDueCommand,
  selftestCommand,
  serveCommand,
  setupCommand,
  skillCommand,
  snapshotCommand,
  specCommand,
  syncCommand,
  treeCommand,
  tuiCommand,
  updateCommand,
  v2Command,
  vaultCommand,
  vigilCommand,
  watchCommand,
  workCommand,
];

/** Registers every command above. src/cli.ts calls this once, at startup. */
export function registerCommands(): void {
  for (const command of COMMANDS) register(command);
}
