/**
 * `darius digest [--since 24h|7d|ISO] [--json]` and `darius digest daily on|off|unset|status` (0.153.0,
 * docs/concept.md, "Inbox and digest"): the facts of the last day across all workspaces, and the switch of
 * the daily send. Read only for the digest itself, with no model call.
 *
 *   digest [--since W] [--json]       runs, failures by reason, cost split billed and notional, the keys against
 *                                     their budgets, and the first items of the inbox. Default window: 24h
 *   digest daily on [--at HH:MM] [--email] [--all-hosts]
 *   digest daily off|unset [--all-hosts]
 *                                     one `digest.daily` line in `_global` (src/core/digest-daily.ts). Off by
 *                                     default. Default time 07:30 local, default channel push; --email adds a mail
 *                                     of the full text to the `to` list of `<config>/email.json`
 *   digest daily status [--json]      the switch, the watcher host, the last day sent and the next time
 *
 * A person's command: no `audience`. Every verb refuses while DARIUS_RUN or DARIUS_RUN_POLICY is set. The gate has
 * no rule for `digest daily on` (its text rules name `watch`, `collie`, `login`, `key`, `candle` and `email`), so
 * this CLI guard is the wall for a run; see docs/concept.md.
 */

import { collectDigest, digestText, parseSince } from "../core/digest.ts";
import { ALL_HOSTS, dailyStatus, DEFAULT_AT, isSendTime, sendTimeProblem, setDaily, type DailyValue } from "../core/digest-daily.ts";
import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import { refuseInRun } from "./inbox.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const DAILY_VERBS = new Map<string, DailyValue | null>([
  ["on", "on"],
  ["off", "off"],
  ["unset", null],
]);

function refuse(args: ParsedArgs, reason: string): number {
  if (args.json) console.log(JSON.stringify({ ok: false, error: reason }));
  else console.log(`! ${reason}`);
  return 1;
}

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function digestVerb(args: ParsedArgs): number {
  for (const name of Object.keys(args.flags)) {
    if (!["since", "json", "help", "project"].includes(name)) throw new UsageError(`unknown option --${name} for digest`);
  }
  if (args.flags.project !== undefined) throw new UsageError("digest covers all workspaces and takes no --project");
  const until = new Date();
  let since: Date;
  try {
    since = parseSince(stringFlag(args, "since") ?? "24h", until);
  } catch (cause) {
    throw new UsageError(errorMessage(cause));
  }
  const digest = collectDigest({ since, until });
  if (args.json) {
    console.log(JSON.stringify({ ok: true, host: hostId(), ...digest }));
    return 0;
  }
  for (const line of digestText(digest, until)) console.log(line);
  return 0;
}

function dailyStatusVerb(args: ParsedArgs): number {
  const status = dailyStatus();
  if (args.json) {
    console.log(JSON.stringify({ ok: true, ...status }));
    return 0;
  }
  const how = status.value === "on" ? `on at ${status.at} local time, ${status.email ? "push and email" : "push"}` : "off";
  const from = status.from === "host" ? "set for this host" : status.from === "all-hosts" ? "the default for all hosts" : "nothing set";
  console.log(`daily digest on ${status.host}: ${how} (${from})`);
  console.log(`watcher host: ${status.watcher ?? "none known"}${status.isWatcher ? " (this host)" : ""}`);
  if (status.lastSent === null) console.log("last sent: never");
  else {
    const lost = status.lastSent.failedChannels.length === 0 ? "" : `; ${status.lastSent.failedChannels.join(", ")} did not take it`;
    console.log(`last sent: ${status.lastSent.day} by ${status.lastSent.host} (${status.lastSent.channels.join(", ") || "no channel named"}${lost})`);
  }
  if (status.triesToday > 0) console.log(`tries today: ${String(status.triesToday)}`);
  console.log(status.words);
  if (status.next !== null) console.log(`next: ${status.next.slice(0, 16).replace("T", " ")} UTC or later`);
  return 0;
}

function dailySetVerb(args: ParsedArgs, sub: string, value: DailyValue | null): number {
  const time = stringFlag(args, "at");
  const isEmail = args.flags.email === true;
  if (value !== "on" && (time !== undefined || isEmail)) throw new UsageError(`digest daily ${sub} takes no --at and no --email`);
  if (time !== undefined && !isSendTime(time)) throw new UsageError(sendTimeProblem(time));
  const isAll = args.flags["all-hosts"] === true;
  const host = hostId();
  const target = isAll ? ALL_HOSTS : host;
  try {
    setDaily({ target, value, at: time ?? DEFAULT_AT, email: isEmail });
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const where = isAll ? "all hosts" : `host ${host}`;
  const status = dailyStatus();
  const note = value === "on" && !isAll && !status.isWatcher ? ` Only the watcher host (${status.watcher ?? "none known"}) sends it, so set it for all hosts or on the watcher.` : "";
  const message =
    value === null
      ? `The daily digest setting for ${where} is unset: ${isAll ? "a host with its own setting keeps it, the rest are off" : "this host takes the default for all hosts, else off"}.`
      : value === "off"
        ? `The daily digest is off for ${where}.`
        : `The daily digest is on for ${where}, at ${time ?? DEFAULT_AT} local time, by push${isEmail ? " and email" : ""}. The watcher host sends it from its next 15-minute run.${note}`;
  if (args.json) {
    console.log(JSON.stringify({ ok: true, target, value, at: time ?? DEFAULT_AT, email: isEmail, message }));
    return 0;
  }
  console.log(`✓ ${message}`);
  return 0;
}

function dailyVerb(args: ParsedArgs): number {
  const sub = args.positional[1];
  if (sub === undefined || (sub !== "status" && !DAILY_VERBS.has(sub))) throw new UsageError("digest daily needs on, off, unset or status");
  if (args.positional.length > 2) throw new UsageError(`digest daily ${sub} takes no argument`);
  const known = sub === "status" ? ["json"] : sub === "on" ? ["at", "email", "all-hosts", "json"] : ["all-hosts", "json"];
  for (const name of Object.keys(args.flags)) {
    if (!known.includes(name) && !["help", "project"].includes(name)) throw new UsageError(`unknown option --${name} for digest daily ${sub}`);
  }
  if (args.flags.project !== undefined) throw new UsageError(`digest daily ${sub} does not take --project: the switch is for this host, or for every host with --all-hosts`);
  if (sub === "status") return dailyStatusVerb(args);
  return dailySetVerb(args, sub, DAILY_VERBS.get(sub) ?? null);
}

export const digestCommand: Command = {
  name: "digest",
  summary: "the facts of the last day across all workspaces, and the daily send, for a person: --since W, daily on|off|unset|status",
  usage: "digest [daily on|off|unset|status]",
  flags: ["since", "json", "at", "email", "all-hosts"],
  help: `usage: darius digest [--since 24h|7d|ISO] [--json]
       darius digest daily on [--at HH:MM] [--email] [--all-hosts] [--json]
       darius digest daily off|unset [--all-hosts] [--json]
       darius digest daily status [--json]

The digest is a program with no model: the runs that started in the window by state, the failures by reason,
the cost billed (key runs) and notional (plan runs), the keys against their budgets, and the first items of
the inbox. The default window is 24 hours. It refuses inside a run.

The daily send is off by default. When it is on, the watcher host (the host that also watches for stale
backups) sends the digest of the 24 hours before the set time, once a day, from its 15-minute run-due run:
a push (title "darius: daily digest") and, with --email, a mail of the full text to the to list of
email.json. Default time 07:30 local, latest 23:30. A send is tried at most three times a day, 60 minutes apart. daily status says
when the next one goes. Without --all-hosts, on, off and unset change this host.`,
  run(args: ParsedArgs): Promise<number> {
    const refused = refuseInRun(args, "digest", "read the facts of other workspaces or change the daily send");
    if (refused !== null) return Promise.resolve(refused);
    if (args.positional[0] === "daily") return Promise.resolve(dailyVerb(args));
    if (args.positional.length > 0) throw new UsageError("digest takes no argument; the verbs are daily on|off|unset|status");
    return Promise.resolve(digestVerb(args));
  },
};
