/**
 * `darius key set|list|check|remove|budget|unblock`: the API keys darius
 * stores for agent runs (src/core/keys.ts, src/core/key-providers.ts;
 * docs/keys.md).
 *
 *   key set <provider> [--workspace <project> | --global] [--label <text>]
 *       [--budget <usd>] [--reset-day <n>] [--from-file <path>] [--stdin]
 *       [--no-check] [--replace-broken]
 *                    stores the key, then checks it live. The key comes from
 *                    --from-file (only the key, or an env file with a
 *                    <ENVVAR>= line), --stdin, or a hidden prompt on a
 *                    terminal. Never from the command line: a key-like word
 *                    there is refused with exit 2. --replace-broken moves an
 *                    empty or broken keys.json or master.key aside to
 *                    <file>.broken-<time> and starts a new one
 *   key list         the keys of this host, with state, last check and spend;
 *                    then the keys other hosts report
 *   key check [<provider>] [--workspace <project> | --global] [--live]
 *                    exit 1 when a key is rejected, has no credit or cannot
 *                    be read. Without --live a check younger than a day is
 *                    reused
 *   key remove <provider> [--workspace <project> | --global]
 *   key budget <provider> [--workspace <project> | --global] <usd> [--reset-day <n>]
 *   key unblock <provider> [--workspace <project> | --global]
 *   key unblock plan  ends this host's plan login block (the Claude plan hit
 *                    its usage limit; src/runner/failure.ts)
 *
 * A person's command: no `audience`, so the session skill does not teach it.
 * A run must not use it. Two walls hold that: every verb refuses while
 * DARIUS_RUN or DARIUS_RUN_POLICY is set, and src/harness/gate.ts (callsKey)
 * denies the line. No output, `--json` included, ever holds a key.
 */

import { readFileSync } from "node:fs";

import { PROVIDER_IDS, isProviderId, provider, type FetchImpl, type ProviderId } from "../core/key-providers.ts";
import {
  activeBlock,
  blockWords,
  checkKey,
  checkWords,
  GLOBAL_SCOPE,
  lastCheckOf,
  listKeys,
  masterKeyProblem,
  parseScope,
  readKeyView,
  readMonthSpend,
  removeKey,
  scopeFlags,
  scopeString,
  setBudget,
  setKey,
  unblockKey,
  readLoginBlock,
  unblockPlanLogin,
  workspaceScope,
  type CheckOutcome,
  type KeyFact,
  type KeyRecord,
  type KeyScope,
  type KeyView,
  type LedgerWrite,
} from "../core/keys.ts";
import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

const VERBS = "set | list | check | remove | budget | unblock";

/** What the command reaches outside itself: injected in tests. */
export interface KeyDeps {
  fetchImpl?: FetchImpl;
  now: () => Date;
  isTerminal: () => boolean;
  promptHidden: (question: string) => Promise<string>;
}

const SCOPE_FLAGS = ["workspace", "global"];
const VERB_FLAGS = new Map<string, readonly string[]>([
  ["set", [...SCOPE_FLAGS, "label", "budget", "reset-day", "from-file", "no-check", "replace-broken"]],
  ["list", []],
  ["check", [...SCOPE_FLAGS, "live"]],
  ["remove", SCOPE_FLAGS],
  ["budget", [...SCOPE_FLAGS, "reset-day"]],
  ["unblock", SCOPE_FLAGS],
]);
const ALWAYS_FLAGS = new Set(["json", "help", "stdin", "project"]);
/** The key verbs that change a key, a budget or a block: they refuse --project (0.147.0). */
const WRITING_VERBS: ReadonlySet<string> = new Set(["set", "remove", "budget", "unblock"]);

// --- the guard against a key on the command line -------------------------------------

const KEY_LIKE = /^[A-Za-z0-9_-]{30,}$/u;

/** True when a word of the command line looks like an API key: `sk-...`, `AIza...`, or 30 or more key characters. */
export function looksLikeKey(value: string): boolean {
  const word = value.trim();
  return word.startsWith("sk-") || word.startsWith("AIza") || KEY_LIKE.test(word);
}

/** Refuses a command line that holds a key-like word anywhere: a positional, a flag value or a flag name. */
function refuseKeyOnCommandLine(args: ParsedArgs): void {
  const words = [...args.positional, ...Object.values(args.repeated).flat(), ...Object.keys(args.flags)];
  if (!words.some(looksLikeKey)) return;
  throw new UsageError(
    "a key on the command line is refused. It is now in your shell history: rotate that key with the provider, " +
      "then give the new one with --stdin, --from-file <path> or the hidden prompt",
  );
}

// --- small parsers -------------------------------------------------------------------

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

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

function checkFlags(args: ParsedArgs, verb: string): void {
  const known = new Set(VERB_FLAGS.get(verb) ?? []);
  for (const name of Object.keys(args.flags)) {
    if (!known.has(name) && !ALWAYS_FLAGS.has(name)) throw new UsageError(`unknown option --${name} for key ${verb}`);
  }
  if (args.flags.stdin === true && verb !== "set") throw new UsageError(`key ${verb} reads nothing from stdin`);
  // 0.147.0: a key verb that writes chooses its scope by --workspace or --global; --project was ignored and changed the global key.
  if (args.flags.project !== undefined && WRITING_VERBS.has(verb)) throw new UsageError(`key ${verb} does not take --project: name the scope with --workspace <project> or --global`);
}

function providerArg(args: ParsedArgs, verb: string): ProviderId {
  const value = args.positional[1];
  if (value === undefined) throw new UsageError(`key ${verb} needs a provider: ${PROVIDER_IDS.join(", ")}`);
  if (!isProviderId(value)) throw new UsageError(`'${value}' is not a provider darius knows: ${PROVIDER_IDS.join(", ")}`);
  return value;
}

/** The scope `--workspace` or `--global` names; undefined when neither is given. */
function scopeArg(args: ParsedArgs): KeyScope | undefined {
  const workspace = stringFlag(args, "workspace");
  const isGlobal = args.flags.global === true;
  if (workspace !== undefined && isGlobal) throw new UsageError("use --workspace <project> or --global, not both");
  if (workspace !== undefined) return workspaceScope(workspace);
  return isGlobal ? GLOBAL_SCOPE : undefined;
}

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function parseUsd(text: string, what: string): number {
  if (!/^\d+(?:\.\d+)?$/u.test(text)) throw new UsageError(`${what} must be a number of US dollars, such as 20 or 7.50`);
  return Number(text);
}

function resetDayFlag(args: ParsedArgs): number | undefined {
  const value = stringFlag(args, "reset-day");
  if (value === undefined) return undefined;
  const day = Number(value);
  if (!/^\d+$/u.test(value) || day < 1 || day > 28) throw new UsageError("--reset-day must be a whole number from 1 to 28");
  return day;
}

function when(at: string): string {
  return `${at.slice(0, 16).replace("T", " ")} UTC`;
}

function ledgerNote(ledger: LedgerWrite): string | undefined {
  if (ledger.ok) return undefined;
  return `the change is made on this host, but the shared ledger line was not written (${ledger.error}). Other hosts do not see it yet.`;
}

// --- reading the key -----------------------------------------------------------------

const ENV_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/u;

function unquote(value: string): string {
  const trimmed = value.trim();
  const first = trimmed[0];
  if (trimmed.length >= 2 && (first === '"' || first === "'") && trimmed.endsWith(first)) return trimmed.slice(1, -1);
  return trimmed;
}

/**
 * The key in a file or on stdin: the one line it holds, or the value of the `<envVar>=` line
 * of an env file (quotes and `export` dropped). An error never quotes the text.
 */
export function secretFromText(text: string, envVar: string): string {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  for (const line of lines) {
    const match = ENV_LINE.exec(line);
    if (match?.[1] === envVar) return unquote(match[2] ?? "");
  }
  const [only] = lines;
  if (lines.length === 1 && only !== undefined) return only;
  if (lines.length === 0) throw new UsageError("the key is empty");
  throw new UsageError(`the text holds ${String(lines.length)} lines and no ${envVar}= line; give only the key, or an env file with ${envVar}=<key>`);
}

async function readSecret(args: ParsedArgs, providerId: ProviderId, deps: KeyDeps): Promise<string> {
  const { envVar, label } = provider(providerId);
  const file = stringFlag(args, "from-file");
  const isStdin = args.flags.stdin === true;
  if (file !== undefined && isStdin) throw new UsageError("use --from-file or --stdin, not both");
  if (file !== undefined) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (cause) {
      throw new UsageError(`cannot read ${file}: ${errorMessage(cause)}`);
    }
    return secretFromText(text, envVar);
  }
  if (isStdin) return secretFromText(args.stdin ?? "", envVar);
  if (!deps.isTerminal()) throw new UsageError(`key set needs the key from --from-file <path>, --stdin, or a terminal for the hidden prompt`);
  return deps.promptHidden(`Paste the ${label} key and press Enter (it does not show): `);
}

/** Reads one line from the terminal with echo off. Ctrl-C cancels. `darius setup` asks for the first key with it. */
export function promptHidden(question: string): Promise<string> {
  const input = process.stdin;
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (): void => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
    };
    const onData = (chunk: Buffer | string): void => {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003" || char === "\u0004") {
          finish();
          reject(new UsageError("cancelled; no key was stored"));
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    process.stderr.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}

// --- state words ---------------------------------------------------------------------

interface KeyState {
  /** A short code for `--json`: a block reason, a check state, or `not-checked`. */
  code: string;
  words: string;
}

function stateOf(view: KeyView, host: string, fingerprint: string): KeyState {
  const block = activeBlock(view, fingerprint);
  if (block !== undefined) return { code: block.reason === "budget" ? "budget" : block.reason, words: blockWords(block) };
  const check = lastCheckOf(view, host, fingerprint);
  if (check === undefined) return { code: "not-checked", words: "not checked yet" };
  return { code: check.state, words: checkWords(check) };
}

function isBad(outcome: CheckOutcome): boolean {
  if (!outcome.ok) return true;
  return outcome.check.state === "rejected" || outcome.check.state === "no-credit";
}

function outcomeLine(outcome: CheckOutcome): string {
  if (!outcome.ok) {
    const label = provider(outcome.provider).label;
    return outcome.reason === "no-key" ? `· ${label}, ${outcome.scope}: not set` : `! ${label}, ${outcome.scope}: cannot be read. ${outcome.detail}`;
  }
  const label = provider(outcome.record.provider).label;
  const mark = isBad(outcome) ? "!" : "✓";
  const from = outcome.cached ? ` (from the check at ${when(outcome.at)}; --live asks again)` : "";
  return `${mark} ${label}, ${outcome.record.scope}: ${checkWords(outcome.check)}. ${outcome.check.detail}${from}`;
}

/** One checked key in `--json`. Never the key itself. */
interface OutcomeJson {
  provider: ProviderId;
  scope: string;
  state: string;
  detail: string;
  fingerprint?: string;
  credit?: string;
  words?: string;
  at?: string;
  cached?: boolean;
}

function outcomeJson(outcome: CheckOutcome): OutcomeJson {
  if (!outcome.ok) return { provider: outcome.provider, scope: outcome.scope, state: outcome.reason === "no-key" ? "not-set" : "unreadable", detail: outcome.detail };
  return {
    provider: outcome.record.provider,
    scope: outcome.record.scope,
    fingerprint: outcome.record.fingerprint,
    state: outcome.check.state,
    credit: outcome.check.credit,
    words: checkWords(outcome.check),
    detail: outcome.check.detail,
    at: outcome.at,
    cached: outcome.cached,
  };
}

// --- verbs ---------------------------------------------------------------------------

async function setVerb(args: ParsedArgs, deps: KeyDeps): Promise<number> {
  const providerId = providerArg(args, "set");
  const scope = scopeArg(args) ?? GLOBAL_SCOPE;
  const budgetText = stringFlag(args, "budget");
  const budget = budgetText === undefined ? undefined : parseUsd(budgetText, "--budget");
  const resetDay = resetDayFlag(args);
  if (resetDay !== undefined && budget === undefined) throw new UsageError("--reset-day goes with --budget");
  const secret = await readSecret(args, providerId, deps);
  const { label } = provider(providerId);
  let stored: Awaited<ReturnType<typeof setKey>>;
  try {
    stored = await setKey({ provider: providerId, scope, label: stringFlag(args, "label"), secret, replaceBroken: args.flags["replace-broken"] === true });
  } catch (cause) {
    if (cause instanceof UsageError) throw cause;
    return refuse(args, errorMessage(cause));
  }
  const { record, warnings, ledger } = stored;
  const notes: string[] = [...warnings];
  const note = ledgerNote(ledger);
  if (note !== undefined) notes.push(note);
  if (budget !== undefined) {
    try {
      setBudget(providerId, scope, budget, resetDay ?? 1);
    } catch (cause) {
      notes.push(`the budget was not set: ${errorMessage(cause)}`);
    }
  }
  let outcome: CheckOutcome | undefined;
  if (args.flags["no-check"] !== true) {
    try {
      outcome = await checkKey(providerId, scope, { live: true, fetchImpl: deps.fetchImpl, now: deps.now });
    } catch (cause) {
      notes.push(`the check did not finish: ${errorMessage(cause)}`);
    }
  }
  const code = outcome !== undefined && isBad(outcome) ? 1 : 0;
  if (args.json) {
    printJson({
      ok: code === 0,
      host: hostId(),
      provider: providerId,
      scope: record.scope,
      label: record.label,
      fingerprint: record.fingerprint,
      notes,
      check: outcome === undefined ? null : outcomeJson(outcome),
      budget: budget === undefined ? null : { monthly_usd: budget, reset_day: resetDay ?? 1 },
    });
    return code;
  }
  console.log(`✓ the ${label} key is stored for ${record.scope} on ${hostId()} (fingerprint ${record.fingerprint}).`);
  if (budget !== undefined) console.log(budget === 0 ? "· no budget." : `· budget: ${usd(budget)} a month, from day ${String(resetDay ?? 1)}.`);
  for (const line of notes) console.log(`! ${line}`);
  if (outcome === undefined && args.flags["no-check"] === true) console.log(`· not checked. Run darius key check ${providerId} ${scopeFlags(record.scope)} --live when you want to know.`);
  if (outcome !== undefined) console.log(outcomeLine(outcome));
  return code;
}

function factLine(fact: KeyFact, view: KeyView): string {
  return `  ${fact.host}: ${provider(fact.provider).label}, ${fact.scope}: ${stateOf(view, fact.host, fact.fingerprint).words}`;
}

function listVerb(args: ParsedArgs, deps: KeyDeps): number {
  const now = deps.now();
  const host = hostId();
  let records: KeyRecord[];
  try {
    records = listKeys();
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const view = readKeyView(now);
  const planBlock = readLoginBlock(now);
  const problem = masterKeyProblem();
  const others = view.keys.filter((fact) => fact.host !== host);
  const rows = records.map((record) => {
    const state = stateOf(view, host, record.fingerprint);
    const check = lastCheckOf(view, host, record.fingerprint);
    const budget = view.budgets[record.fingerprint];
    const spend = readMonthSpend(record.fingerprint, now, budget?.reset_day ?? 1);
    return { record, state, check, budget, spend };
  });
  if (args.json) {
    printJson({
      host,
      keys: rows.map(({ record, state, check, budget, spend }) => ({
        provider: record.provider,
        scope: record.scope,
        label: record.label,
        fingerprint: record.fingerprint,
        added_at: record.added_at,
        state: state.code,
        words: state.words,
        last_check: check === undefined ? null : { at: check.at, state: check.state, credit: check.credit, detail: check.detail },
        budget: budget === undefined ? null : { monthly_usd: budget.monthly_usd, reset_day: budget.reset_day },
        spend_usd: spend,
      })),
      others: others.map((fact) => ({ host: fact.host, provider: fact.provider, scope: fact.scope, fingerprint: fact.fingerprint, state: stateOf(view, fact.host, fact.fingerprint).code })),
      plan_login: planBlock === undefined ? { blocked: false } : { blocked: true, until: planBlock.until, detail: planBlock.detail },
      problem: problem ?? null,
    });
    return problem === undefined ? 0 : 1;
  }
  if (rows.length === 0) console.log(`· no API keys on ${host}. Add one: darius key set anthropic --stdin`);
  for (const { record, state, check, budget, spend } of rows) {
    const named = record.label === "" ? "" : ` "${record.label}"`;
    const checked = check === undefined ? "" : `, checked ${when(check.at)}`;
    const money = budget === undefined ? `spent ${usd(spend)} this month, no budget` : `spent ${usd(spend)} of ${usd(budget.monthly_usd)} this month`;
    console.log(`${provider(record.provider).label}, ${record.scope}${named}, ${record.fingerprint}: ${state.words}${checked}; ${money}.`);
  }
  if (others.length > 0) {
    console.log("Other hosts:");
    for (const fact of others) console.log(factLine(fact, view));
  }
  if (planBlock !== undefined) console.log(`! the Claude plan login on ${host} is blocked until ${when(planBlock.until)}: ${planBlock.detail} End it early: darius key unblock plan`);
  if (problem !== undefined) console.log(`! ${problem}.`);
  return problem === undefined ? 0 : 1;
}

async function checkVerb(args: ParsedArgs, deps: KeyDeps): Promise<number> {
  const providerId = args.positional[1] === undefined ? undefined : providerArg(args, "check");
  const scope = scopeArg(args);
  let records: KeyRecord[];
  try {
    records = listKeys();
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  const chosen = records.filter((record) => (providerId === undefined || record.provider === providerId) && (scope === undefined || record.scope === scopeString(scope)));
  const outcomes: CheckOutcome[] = [];
  if (chosen.length === 0 && providerId !== undefined) {
    const wanted = scope ?? GLOBAL_SCOPE;
    outcomes.push({ ok: false, provider: providerId, scope: scopeString(wanted), reason: "no-key", detail: `no ${provider(providerId).label} key for ${scopeString(wanted)}` });
  }
  for (const record of chosen) {
    outcomes.push(await checkKey(record.provider, parseScope(record.scope), { live: args.flags.live === true, fetchImpl: deps.fetchImpl, now: deps.now }));
  }
  const code = outcomes.some(isBad) ? 1 : 0;
  if (args.json) {
    printJson({ ok: code === 0, host: hostId(), keys: outcomes.map(outcomeJson) });
    return code;
  }
  if (outcomes.length === 0) console.log(`· no API keys on ${hostId()} to check. Add one: darius key set anthropic --stdin`);
  for (const outcome of outcomes) console.log(outcomeLine(outcome));
  return code;
}

function removeVerb(args: ParsedArgs): number {
  const providerId = providerArg(args, "remove");
  const scope = scopeArg(args) ?? GLOBAL_SCOPE;
  const { label } = provider(providerId);
  let result: ReturnType<typeof removeKey>;
  try {
    result = removeKey(providerId, scope);
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  if (result.removed === null) return refuse(args, `no ${label} key for ${scopeString(scope)} on ${hostId()}`);
  const note = ledgerNote(result.ledger);
  if (args.json) {
    printJson({ ok: true, provider: providerId, scope: scopeString(scope), fingerprint: result.removed.fingerprint, notes: note === undefined ? [] : [note] });
    return 0;
  }
  console.log(`✓ the ${label} key for ${scopeString(scope)} is removed from ${hostId()}.`);
  if (note !== undefined) console.log(`! ${note}`);
  return 0;
}

function budgetVerb(args: ParsedArgs): number {
  const providerId = providerArg(args, "budget");
  const scope = scopeArg(args) ?? GLOBAL_SCOPE;
  const amount = args.positional[2];
  if (amount === undefined) throw new UsageError("key budget needs an amount in US dollars a month, 0 to clear: darius key budget <provider> <usd>");
  const monthly = parseUsd(amount, "the budget");
  const resetDay = resetDayFlag(args) ?? 1;
  const { label } = provider(providerId);
  let record: KeyRecord;
  try {
    record = setBudget(providerId, scope, monthly, resetDay);
  } catch (cause) {
    if (cause instanceof UsageError) throw cause;
    return refuse(args, errorMessage(cause));
  }
  if (args.json) {
    printJson({ ok: true, provider: providerId, scope: record.scope, fingerprint: record.fingerprint, monthly_usd: monthly, reset_day: resetDay });
    return 0;
  }
  if (monthly === 0) console.log(`✓ the ${label} key for ${record.scope} has no budget now.`);
  else console.log(`✓ the ${label} key for ${record.scope} may spend ${usd(monthly)} a month, counted from day ${String(resetDay)} (UTC).`);
  return 0;
}

/** `key unblock plan`: ends this host's plan login block, as the operator. */
function unblockPlan(args: ParsedArgs, deps: KeyDeps): number {
  if (scopeArg(args) !== undefined) throw new UsageError("key unblock plan takes no scope: the plan login belongs to this host");
  let ended: ReturnType<typeof unblockPlanLogin>;
  try {
    ended = unblockPlanLogin(deps.now());
  } catch (cause) {
    return refuse(args, errorMessage(cause));
  }
  if (args.json) {
    printJson({ ok: true, login: "plan", host: hostId(), was_blocked: ended !== null, until: ended?.until ?? null });
    return 0;
  }
  if (ended === null) console.log(`· the Claude plan login on ${hostId()} is not blocked.`);
  else console.log(`✓ the Claude plan login on ${hostId()} is unblocked. It was blocked until ${when(ended.until)}: ${ended.detail}`);
  return 0;
}

function unblockVerb(args: ParsedArgs, deps: KeyDeps): number {
  if (args.positional[1] === "plan") return unblockPlan(args, deps);
  const providerId = providerArg(args, "unblock");
  const scope = scopeArg(args) ?? GLOBAL_SCOPE;
  const { label } = provider(providerId);
  let ended: ReturnType<typeof unblockKey>;
  try {
    ended = unblockKey(providerId, scope, deps.now());
  } catch (cause) {
    if (cause instanceof UsageError) throw cause;
    return refuse(args, errorMessage(cause));
  }
  if (args.json) {
    printJson({ ok: true, provider: providerId, scope: scopeString(scope), was_blocked: ended !== null, reason: ended?.reason ?? null });
    return 0;
  }
  if (ended === null) console.log(`· the ${label} key for ${scopeString(scope)} is not blocked.`);
  else console.log(`✓ the ${label} key for ${scopeString(scope)} is unblocked. It was: ${blockWords(ended)}.`);
  return 0;
}

const HELP = `usage: darius key set|list|check|remove|budget|unblock

  key set <provider> [--workspace <project> | --global] [--label <text>]
      [--budget <usd>] [--reset-day <n>] [--from-file <path> | --stdin] [--no-check]
      [--replace-broken]
  key list
  key check [<provider>] [--workspace <project> | --global] [--live]
  key remove <provider> [--workspace <project> | --global]
  key budget <provider> [--workspace <project> | --global] <usd> [--reset-day <n>]
  key unblock <provider> [--workspace <project> | --global]
  key unblock plan

Providers: ${PROVIDER_IDS.join(", ")}. The default scope is global.
The key comes from --from-file, --stdin or a hidden prompt, never from the command line.
Every verb takes --json. See docs/keys.md.`;

const DEFAULT_DEPS: KeyDeps = {
  now: () => new Date(),
  isTerminal: () => process.stdin.isTTY === true,
  promptHidden,
};

/** The `key` command with its outside reach injected; `keyCommand` is the real one. */
export function makeKeyCommand(overrides: Partial<KeyDeps> = {}): Command {
  const deps: KeyDeps = { ...DEFAULT_DEPS, ...overrides };
  return {
    name: "key",
    summary: "API keys for agent runs, for a person: set, list, check, remove, budget, unblock",
    usage: `key ${VERBS.replaceAll(" | ", "|")}`,
    help: HELP,
    async run(args: ParsedArgs): Promise<number> {
      refuseKeyOnCommandLine(args);
      const verb = args.positional[0];
      if (verb === undefined || !VERB_FLAGS.has(verb)) throw new UsageError(`key needs a verb: ${VERBS}`);
      checkFlags(args, verb);
      if (isSet("DARIUS_RUN") || isSet("DARIUS_RUN_POLICY")) return refuse(args, "darius key is for a person; a run gets its key from the runner");
      switch (verb) {
        case "set":
          return setVerb(args, deps);
        case "list":
          return listVerb(args, deps);
        case "check":
          return checkVerb(args, deps);
        case "remove":
          return removeVerb(args);
        case "budget":
          return budgetVerb(args);
        case "unblock":
          return unblockVerb(args, deps);
        default:
          throw new UsageError(`key needs a verb: ${VERBS}`);
      }
    },
  };
}

export const keyCommand: Command = makeKeyCommand();
