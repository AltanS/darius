/**
 * `darius collie status|on|off|unset` (0.149.0, docs/collie.md): the switch of darius's Collie agent, which
 * shows each unattended run on the phone as one conversation. READ ONLY in this release.
 *
 *   collie status [--json]   on or off and where that comes from, the socket path, whether the web service of
 *                            this host serves it (the wire's hello over the socket, 2 s), how many panes it
 *                            shows, and the one command the operator runs to attach it to Collie
 *   collie on|off [--all-hosts]
 *   collie unset [--all-hosts]
 *                            one `collie.agent` line in `_global` (src/collie/switch.ts) for this host, or
 *                            with --all-hosts the default for every host. The newest line per host wins, a
 *                            host's own line beats the default, and with nothing set the agent is off
 *
 * A person's command, with the guards of `darius watch set`: no `audience`; set, on, off and unset refuse
 * --project (exit 2) and refuse while DARIUS_RUN or DARIUS_RUN_POLICY is set, and the gate denies the line
 * (src/harness/gate.ts, changesCollie). darius NEVER runs `collie durable attach` itself: the operator does.
 * The web service (`darius serve`) reads the switch at start and every 60 s.
 */

import { attachCommand, collieSocketPath, collieStatusPath } from "../collie/socket-path.ts";
import { probeSocket, probeSocketSync, type Probe } from "../collie/probe.ts";
import { liveNote } from "../collie/status-note.ts";
import { ALL_HOSTS, chooseCollie, collieAgentView, readCollieAgent, setCollieAgent, type CollieAgentView, type CollieValue } from "../collie/switch.ts";
import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const VERBS = "status | on | off | unset";
const VERB_FLAGS = new Map<string, readonly string[]>([
  ["status", []],
  ["on", ["all-hosts"]],
  ["off", ["all-hosts"]],
  ["unset", ["all-hosts"]],
]);
/** What each verb writes: `unset` writes null. */
const SET_VALUES = new Map<string, CollieValue | null>([
  ["on", "on"],
  ["off", "off"],
  ["unset", null],
]);
const ALWAYS_FLAGS = new Set(["json", "help", "project"]);

function printJson<T>(value: T): void {
  console.log(JSON.stringify(value));
}

function refuse(args: ParsedArgs, reason: string): number {
  if (args.json) printJson({ ok: false, error: reason });
  else console.log(`! ${reason}`);
  return 1;
}

function isSet(name: string): boolean {
  const value = process.env[name];
  return value !== undefined && value !== "";
}

function checkFlags(args: ParsedArgs, verb: string): void {
  const known = new Set(VERB_FLAGS.get(verb) ?? []);
  for (const name of Object.keys(args.flags)) {
    if (!known.has(name) && !ALWAYS_FLAGS.has(name)) throw new UsageError(`unknown option --${name} for collie ${verb}`);
  }
  // The switch is per host: --project would name nothing, and a person might think it scopes the line.
  if (args.flags.project !== undefined && verb !== "status") throw new UsageError(`collie ${verb} does not take --project: the switch is for this host, or for every host with --all-hosts`);
}

function when(at: string): string {
  return `${at.slice(0, 16).replace("T", " ")} UTC`;
}

// --- status ------------------------------------------------------------------------------

function sourceWords(view: CollieAgentView, host: string): string {
  const choice = chooseCollie(view, host);
  if (choice.from === "host") return `set for this host${settingAt(view.hosts.find((entry) => entry.target === host))}`;
  if (choice.from === "all-hosts") return `the default for all hosts${settingAt(view.all ?? undefined)}`;
  return "nothing set";
}

function settingAt(setting: { at: string; host: string } | undefined): string {
  return setting === undefined ? "" : `, set ${when(setting.at)} on ${setting.host}`;
}

function servedWords(probe: Probe): string {
  if (!probe.served) return `does not serve it (${probe.why})`;
  const panes = probe.panes === null ? "" : `, ${String(probe.panes)} pane${probe.panes === 1 ? "" : "s"} open`;
  return `serves it (${probe.hostName}${probe.ready ? "" : ", still starting"}${panes})`;
}

async function statusVerb(args: ParsedArgs): Promise<number> {
  const host = hostId();
  const view = readCollieAgent();
  const choice = chooseCollie(view, host);
  const socket = collieSocketPath();
  const probe: Probe = socket === undefined ? { served: false, why: "XDG_RUNTIME_DIR is not set, so there is no socket path" } : await probeSocket(socket);
  // The hello decides; the web service's note only adds why it did not open, and only while its writer lives.
  const note = probe.served ? null : liveNote(collieStatusPath());
  const command = socket === undefined ? null : attachCommand(socket);
  if (args.json) {
    printJson({
      ok: true,
      host,
      value: choice.value,
      from: choice.from,
      settings: { all: view.all, hosts: view.hosts },
      socket: socket ?? null,
      served: probe.served,
      why: probe.served ? null : probe.why,
      hostName: probe.served ? probe.hostName : null,
      panes: probe.served ? probe.panes : null,
      lastError: note?.state === "error" ? (note.error ?? null) : null,
      attach: command,
    });
    return 0;
  }
  console.log(`collie agent on ${host}: ${choice.value} (${sourceWords(view, host)})`);
  console.log(`socket: ${socket ?? "none (XDG_RUNTIME_DIR is not set)"}`);
  console.log(`web service: ${servedWords(probe)}`);
  if (note?.state === "error" && note.error !== undefined) console.log(`! the web service could not open it: ${note.error}`);
  if (choice.value === "on" && !probe.served) console.log("! the agent is on, and the web service does not serve the socket: start it with systemctl --user restart darius-web, or darius serve");
  if (command !== null) console.log(`attach it to Collie, once, yourself: ${command}`);
  return 0;
}

// --- on, off, unset -------------------------------------------------------------------------

function setVerb(args: ParsedArgs, value: CollieValue | null): number {
  const isAll = args.flags["all-hosts"] === true;
  const host = hostId();
  try {
    setCollieAgent({ target: isAll ? ALL_HOSTS : host, value });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = isAll ? "all hosts" : `host ${host}`;
  const socket = collieSocketPath();
  const attach = value === "on" && socket !== undefined ? ` Attach it to Collie once, yourself: ${attachCommand(socket)}` : "";
  const message =
    value === null
      ? `The collie agent setting for ${where} is unset: ${isAll ? "a host with its own setting keeps it, the rest are off" : "this host takes the default for all hosts, else off"}.`
      : `The collie agent is ${value} for ${where}. The web service reads this within 60 s.${attach}`;
  if (args.json) {
    printJson({ ok: true, target: isAll ? ALL_HOSTS : host, value, message });
    return 0;
  }
  console.log(`✓ ${message}`);
  return 0;
}

// --- doctor ----------------------------------------------------------------------------------

/**
 * The doctor line (0.149.0): one warning when the agent is on for this host and the web service does not
 * serve the socket, with the fix. Nothing when it is off or served. `darius doctor` runs in an exit hook, so the
 * hello is asked synchronously.
 */
export function collieDoctorLines(input: { view?: CollieAgentView; host?: string; probe?: (socket: string) => Probe; socket?: string | undefined } = {}): string[] {
  const host = input.host ?? hostId();
  const view = input.view ?? collieAgentView([]);
  if (chooseCollie(view, host).value !== "on") return [];
  const socket = "socket" in input ? input.socket : collieSocketPath();
  if (socket === undefined) return ["WARN: the Collie agent is on for this host, and XDG_RUNTIME_DIR is not set, so the web service has no place for its socket. Log in through a session that sets it, or run darius collie off"];
  const probe = (input.probe ?? probeSocketSync)(socket);
  if (probe.served) return [];
  const note = liveNote(collieStatusPath());
  const error = note?.state === "error" && note.error !== undefined ? ` The web service says: ${note.error}.` : "";
  return [`WARN: the Collie agent is on for this host, and the web service does not serve ${socket} (${probe.why}).${error} Start the web service with systemctl --user restart darius-web (or darius serve), wait up to 60 s, then check darius collie status. To stop the agent: darius collie off`];
}

export const collieCommand: Command = {
  name: "collie",
  summary: "show runs in Collie as conversations (read only), for a person: status, on, off, unset",
  usage: `collie ${VERBS.replaceAll(" | ", "|")}`,
  help: `usage: darius collie status|on|off|unset

  collie status [--json]
  collie on [--all-hosts] [--json]
  collie off [--all-hosts] [--json]
  collie unset [--all-hosts] [--json]

darius shows each unattended run in Collie as one conversation, through the durable agent SDK.
The web service (darius serve) serves a private socket when the agent is on for this host.
This release is read only: nothing is asked or answered from the phone.
darius never attaches itself to Collie. status prints the command you run once:
  collie durable attach darius --socket <path> --restart
Without --all-hosts, on, off and unset change this host. With it, they change the default for all hosts.
A host's own setting wins over the default. With nothing set the agent is off. See docs/collie.md.`,
  run(args: ParsedArgs): Promise<number> {
    const verb = args.positional[0];
    if (verb === undefined || !VERB_FLAGS.has(verb)) throw new UsageError(`collie needs a verb: ${VERBS}`);
    checkFlags(args, verb);
    if (verb === "status") {
      if (args.positional.length > 1) throw new UsageError("collie status takes no argument");
      return statusVerb(args);
    }
    if (args.positional.length > 1) throw new UsageError(`collie ${verb} takes no argument`);
    // A run must not choose what is shown on the phone.
    if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return Promise.resolve(refuse(args, "darius collie on, off and unset are for a person; a run does not change what Collie shows"));
    return Promise.resolve(setVerb(args, SET_VALUES.get(verb) ?? null));
  },
};
