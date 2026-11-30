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
 *   collie cards on --unit <name> [--unit <name>...] [--no-own-push] [--all-hosts]
 *   collie cards off|unset [--all-hosts]
 *                            question cards (0.152.0): one `collie.cards` line in `_global`, with the systemd units
 *                            whose processes may answer a card (the Collie service) and whether darius keeps its own
 *                            push for a held run. Cards are active only when the agent is on too, a unit is named,
 *                            and the SDK took the caller rule (status says why not)
 *
 *   collie orders on|off|unset [--target <host>]
 *                            orders from the phone (0.155.0): one `collie.orders` line in `_global` for this host, or
 *                            for `--target` (a host id, or `*` for all hosts). `on` refuses unless question cards are on
 *                            for that target with a unit: orders use the cards' caller rule for every act
 *
 * A person's command, with the guards of `darius watch set`: no `audience`; set, on, off and unset refuse
 * --project (exit 2) and refuse while DARIUS_RUN or DARIUS_RUN_POLICY is set, and the gate denies the line
 * (src/harness/gate.ts, changesCollie). darius NEVER runs `collie durable attach` itself: the operator does.
 * The web service (`darius serve`) reads the switch at start and every 60 s.
 */

import { attachCommand, collieSocketPath, collieStatusPath } from "../collie/socket-path.ts";
import { probeSocket, probeSocketSync, type Probe } from "../collie/probe.ts";
import { liveNote, type StatusNote } from "../collie/status-note.ts";
import {
  ALL_HOSTS,
  chooseCards,
  chooseCollie,
  collieAgentView,
  MAX_UNITS,
  ordersOnRefusal,
  readCollieAgent,
  readCollieCards,
  readCollieOrders,
  setCollieAgent,
  setCollieCards,
  setCollieOrders,
  UNIT_NAME,
  wantedCards,
  wantedOrders,
  type CollieAgentView,
  type CollieCardsView,
  type CollieValue,
} from "../collie/switch.ts";
import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const VERBS = "status | on | off | unset | cards | orders";
const VERB_FLAGS = new Map<string, readonly string[]>([
  ["status", []],
  ["on", ["all-hosts"]],
  ["off", ["all-hosts"]],
  ["unset", ["all-hosts"]],
  ["cards", ["all-hosts", "unit", "no-own-push"]],
  ["orders", ["target"]],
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

/** What `status` says about question cards: on or off, the units, the push, and why they are not active. */
interface CardsStatus {
  value: CollieValue;
  from: string;
  units: string[];
  ownPush: boolean;
  active: boolean;
  why: string | null;
}

/**
 * Whether question cards are active on this host, and why not: the switches first (agent on, cards on, a unit), then
 * the web service (it serves, and the wire's hello declares asks), then the service's note (the SDK took the rule).
 */
export function cardsStatus(input: { agent: CollieAgentView; cards: CollieCardsView; host: string; probe: Probe; note: StatusNote | null }): CardsStatus {
  const choice = chooseCards(input.cards, input.host);
  const base = { value: choice.value, from: choice.from, units: choice.units, ownPush: choice.ownPush };
  const wanted = wantedCards(input);
  if (!wanted.cards) return { ...base, active: false, why: wanted.why };
  if (!input.probe.served) return { ...base, active: false, why: "the web service does not serve the socket" };
  if (input.probe.asks === true) return { ...base, active: true, why: null };
  const noted = input.note?.cards?.active === false ? input.note.cards.why : undefined;
  return { ...base, active: false, why: noted ?? "the web service has not taken the cards yet (it reads the switch every 60 s)" };
}

/** What `status` says about orders: on or off, and why they are not active. */
interface OrdersStatus {
  value: CollieValue;
  from: string;
  active: boolean;
  why: string | null;
}

/**
 * Whether orders are active on this host, and why not: the switches first (orders on, and the cards wanted), then the
 * web service (it serves, and the wire's hello declares send), then the service's note (the rule, the order core).
 */
export function ordersStatus(input: { agent: CollieAgentView; cards: CollieCardsView; orders: CollieAgentView; host: string; probe: Probe; note: StatusNote | null }): OrdersStatus {
  const choice = chooseCollie(input.orders, input.host);
  const base = { value: choice.value, from: choice.from };
  const wanted = wantedOrders(input);
  if (!wanted.orders) return { ...base, active: false, why: wanted.why };
  if (!input.probe.served) return { ...base, active: false, why: "the web service does not serve the socket" };
  if (input.probe.send === true) return { ...base, active: true, why: null };
  const noted = input.note?.orders?.active === false ? input.note.orders.why : undefined;
  return { ...base, active: false, why: noted ?? "the web service has not taken the orders yet (it reads the switch every 60 s)" };
}

function ordersWords(orders: OrdersStatus): string {
  const setting = orders.value === "on" ? "on" : orders.from === "built-in" ? "off (nothing set)" : "off";
  return orders.active ? `${setting}, active` : `${setting}, not active: ${orders.why ?? "unknown"}`;
}

async function statusVerb(args: ParsedArgs): Promise<number> {
  const host = hostId();
  const view = readCollieAgent();
  const cardsView = readCollieCards();
  const choice = chooseCollie(view, host);
  const socket = collieSocketPath();
  const probe: Probe = socket === undefined ? { served: false, why: "XDG_RUNTIME_DIR is not set, so there is no socket path" } : await probeSocket(socket);
  // The hello decides; the web service's note only adds why it did not open, and only while its writer lives.
  const note = probe.served ? null : liveNote(collieStatusPath());
  const command = socket === undefined ? null : attachCommand(socket);
  const cards = cardsStatus({ agent: view, cards: cardsView, host, probe, note: liveNote(collieStatusPath()) });
  const ordersView = readCollieOrders();
  const orders = ordersStatus({ agent: view, cards: cardsView, orders: ordersView, host, probe, note: liveNote(collieStatusPath()) });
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
      cards: { ...cards, settings: { all: cardsView.all, hosts: cardsView.hosts } },
      orders: { ...orders, settings: { all: ordersView.all, hosts: ordersView.hosts } },
    });
    return 0;
  }
  console.log(`collie agent on ${host}: ${choice.value} (${sourceWords(view, host)})`);
  console.log(`socket: ${socket ?? "none (XDG_RUNTIME_DIR is not set)"}`);
  console.log(`web service: ${servedWords(probe)}`);
  if (note?.state === "error" && note.error !== undefined) console.log(`! the web service could not open it: ${note.error}`);
  if (choice.value === "on" && !probe.served) console.log("! the agent is on, and the web service does not serve the socket: start it with systemctl --user restart darius-web, or darius serve");
  console.log(`question cards: ${cardsWords(cards)}`);
  console.log(`orders: ${ordersWords(orders)}`);
  if (command !== null) console.log(`attach it to Collie, once, yourself: ${command}`);
  return 0;
}

function cardsWords(cards: CardsStatus): string {
  const units = cards.units.length === 0 ? "no unit" : `units ${cards.units.join(", ")}`;
  const push = cards.ownPush ? "darius also sends its own push" : "no push of darius's own for a held run";
  const setting = cards.value === "on" ? `on (${units}; ${push})` : cards.from === "built-in" ? "off (nothing set)" : "off";
  return cards.active ? `${setting}, active` : `${setting}, not active: ${cards.why ?? "unknown"}`;
}

// --- cards --------------------------------------------------------------------------------

const CARDS_VERBS = new Map<string, CollieValue | null>([
  ["on", "on"],
  ["off", "off"],
  ["unset", null],
]);

function cardsVerb(args: ParsedArgs): number {
  const sub = args.positional[1];
  if (sub === undefined || !CARDS_VERBS.has(sub)) throw new UsageError("collie cards needs on, off or unset");
  if (args.positional.length > 2) throw new UsageError(`collie cards ${sub} takes no argument`);
  const value = CARDS_VERBS.get(sub) ?? null;
  const units = args.repeated.unit ?? [];
  const isNoPush = args.flags["no-own-push"] === true;
  if (value !== "on" && (units.length > 0 || isNoPush)) throw new UsageError(`collie cards ${sub} takes no --unit and no --no-own-push`);
  if (value === "on" && units.length === 0) throw new UsageError("collie cards on needs --unit <name>: the systemd unit of the Collie service, for example collie.service (see docs/collie.md)");
  if (units.length > MAX_UNITS) throw new UsageError(`collie cards on takes at most ${String(MAX_UNITS)} units`);
  const bad = units.find((unit) => !UNIT_NAME.test(unit));
  if (bad !== undefined) throw new UsageError(`'${bad.slice(0, 80)}' is not a systemd unit name such as collie.service`);
  // A run must not choose who may answer its holds.
  if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return refuse(args, "darius collie cards is for a person; a run does not choose who answers its holds");
  const isAll = args.flags["all-hosts"] === true;
  const host = hostId();
  const target = isAll ? ALL_HOSTS : host;
  try {
    setCollieCards({ target, value, units, ownPush: !isNoPush });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = isAll ? "all hosts" : `host ${host}`;
  const message =
    value === null
      ? `The question cards setting for ${where} is unset: ${isAll ? "a host with its own setting keeps it, the rest are off" : "this host takes the default for all hosts, else off"}.`
      : value === "off"
        ? `Question cards are off for ${where}. The web service reads this within 60 s.`
        : `Question cards are on for ${where}, answered only from ${units.join(", ")}${isNoPush ? ", with no push of darius's own for a held run" : ""}. They are active when the Collie agent is on too. The web service reads this within 60 s.`;
  if (args.json) {
    printJson({ ok: true, target, value, units: value === "on" ? units : [], ownPush: !isNoPush, message });
    return 0;
  }
  console.log(`✓ ${message}`);
  return 0;
}

// --- orders ---------------------------------------------------------------------------------

/** The target of `collie orders`: `--target <host>` (a host id or `*`), else this host. */
function ordersTarget(args: ParsedArgs): string {
  const flag = args.flags.target;
  if (flag === undefined) return hostId();
  // A bare `--target` parses as true.
  if (flag === true || flag === false || flag === "" || flag.length > 128 || /\s/u.test(flag)) throw new UsageError("collie orders --target takes a host id, or * for all hosts");
  return flag;
}

function ordersVerb(args: ParsedArgs): number {
  const sub = args.positional[1];
  if (sub === undefined || !CARDS_VERBS.has(sub)) throw new UsageError("collie orders needs on, off or unset");
  if (args.positional.length > 2) throw new UsageError(`collie orders ${sub} takes no argument`);
  const value = CARDS_VERBS.get(sub) ?? null;
  const target = ordersTarget(args);
  // A run must not open a way to start runs from the phone.
  if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return refuse(args, "darius collie orders is for a person; a run does not open the phone to new runs");
  if (value === "on") {
    const refusal = ordersOnRefusal(readCollieCards(), target);
    if (refusal !== undefined) return refuse(args, refusal);
  }
  try {
    setCollieOrders({ target, value });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = target === ALL_HOSTS ? "all hosts" : `host ${target}`;
  const message =
    value === null
      ? `The orders setting for ${where} is unset: ${target === ALL_HOSTS ? "a host with its own setting keeps it, the rest are off" : "this host takes the default for all hosts, else off"}.`
      : value === "off"
        ? `Orders are off for ${where}. The web service reads this within 60 s.`
        : `Orders are on for ${where}: the phone can start and continue orders, with the cards' caller rule. They are active when the Collie agent and the question cards are active too. The web service reads this within 60 s.`;
  if (args.json) {
    printJson({ ok: true, target, value, message });
    return 0;
  }
  console.log(`✓ ${message}`);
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
  summary: "show runs in Collie as conversations, with question cards for held runs and orders from the phone, for a person: status, on, off, unset, cards, orders",
  usage: `collie ${VERBS.replaceAll(" | ", "|")}`,
  help: `usage: darius collie status|on|off|unset|cards

  collie status [--json]
  collie on [--all-hosts] [--json]
  collie off [--all-hosts] [--json]
  collie unset [--all-hosts] [--json]
  collie cards on --unit <name> [--unit <name>...] [--no-own-push] [--all-hosts] [--json]
  collie cards off|unset [--all-hosts] [--json]
  collie orders on|off|unset [--target <host>] [--json]

darius shows each unattended run in Collie as one conversation, through the durable agent SDK.
The web service (darius serve) serves a private socket when the agent is on for this host.
Without question cards it is read only: nothing is asked or answered from the phone.
With cards on, a held run shows one card, and only a process in one of the named systemd
units (the Collie service) may answer it. The answer takes the web app's path: darius saves
it and starts the run again. Cards are off by default. See docs/collie.md.
With orders on (they need question cards), the phone can start an order (a djinn in a new
worktree) and talk to it, turn by turn. Only the cards' units may do so. Orders are off by default.
darius never attaches itself to Collie. status prints the command you run once:
  collie durable attach darius --socket <path> --restart
Without --all-hosts, on, off and unset change this host. With it, they change the default for all hosts.
A host's own setting wins over the default. With nothing set the agent is off. See docs/collie.md.`,
  run(args: ParsedArgs): Promise<number> {
    const verb = args.positional[0];
    if (verb === undefined || !VERB_FLAGS.has(verb)) throw new UsageError(`collie needs a verb: ${VERBS}`);
    checkFlags(args, verb);
    if (verb === "cards") return Promise.resolve(cardsVerb(args));
    if (verb === "orders") return Promise.resolve(ordersVerb(args));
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
