# Glossary

This file is the one source for the words darius uses. It says what each term means. It says which
word to use on which surface. It lists the words not to use.

The rule: **one thing, one word per surface.** A surface is a place where a person reads darius
words: the command line (CLI), the config files, the ledger, or the web app. When two surfaces use
two words for one thing, this file maps them. A word never means two things on one surface.

## The model in one paragraph

A **machine** is a computer that runs darius. A **workspace** is one tracked project. A machine
**runs** a workspace when the project folder is linked there. Otherwise it only shows a **copy**.
A workspace holds **rituals**: recurring work that darius starts by itself, on a schedule. When a
ritual is due, darius starts a **djinn**: an unattended session that performs that one ritual. The
work of one djinn is one **run**. A run may stop and ask a question. Then it is **held** until you
answer. A **vigil** is a one-time check that waits for a date or an event. A **candle** is a
problem that needs your decision. A run can report **findings**: items for the record, tracked
from run to run by key.

```text
machine ---runs---> workspace ---holds---> ritual ---is performed by---> djinn
   |                    |                     |                            |
   |                    |                     +-- each execution --------> run
   |                    |                                                    |
   +--shows a copy of---+                                                    +--> findings
                        +---holds---> vigil  --(its check fails)--> flagged
                        +---holds---> candle (lit by a run, a script or a vigil)
```

## Web words and CLI words

The CLI, the config files and the ledger say **project** and **host**. The web app says
**workspace** and **machine**. They are the same things. The web app never shows the words host or
project in visible text. The CLI never says workspace or machine, with one exception: the scope of
an API key (`--workspace <project>`, `workspace:<project>`), see **API key**.

| Web word | CLI and config word | Meaning |
|---|---|---|
| machine | host | A computer that runs darius. |
| workspace | project | One tracked repo, named in its `.darius.toml`. |
| a machine runs a workspace | checkout (internal), `darius link`, `darius unlink` | The project folder is linked on that machine. Unlinking makes the workspace a copy there. |
| copy | mirrored project (`[sync] mirror = true`) | A workspace a machine shows but does not run. |
| late | overdue | The due time has passed and the work has not run. |
| waits for your answer | held (a run) | A run stopped to ask you, or finished with an open question. |
| sandbox check | `darius box check` | The test that the run sandbox works on a machine. |
| activity, last activity | ledger | The record of what happened. |
| backed up, backup stale, backup failed | snapshot (file), `darius snapshot` | The daily copy of a machine's store. |
| needs you | needs-decision, needs-you | An item that waits for a person. |
| unreachable | offline, unreachable | A machine that did not answer. |

## Places

**Machine** (web) or **host** (CLI, config). One computer that runs darius. Each host keeps its own
copy of the store and syncs through the bucket.
- Web: Machines place. CLI: `host` in config and ledger lines.
- Do not say: node, server, box (the box is the sandbox).

**Workspace** (web) or **project** (CLI, config). One tracked repo. Its name comes from the
`project` key in `.darius.toml`. It holds rituals, vigils, candles and findings.
- Web: Workspaces place. CLI: `--project`.
- Do not say: repo, when you mean the tracked thing. The repo is only its git folder.

**Store.** The state of darius on one host. It lives outside your git repo, in
`~/.local/share/darius`. It holds item files and ledgers.
- Do not say: database, cache.

**Bucket.** An S3-compatible bucket that you run. The stores of all hosts sync through it.
- Do not say: cloud, remote store.

**Ledger.** The append-only record of what happened: runs, answers, evidence, notes and changes.
Status is never stored. darius computes it from the ledger.
- Web: "activity" and "last activity". CLI and docs: ledger.
- Do not say: log, history (for the ledger itself).

**Marker.** The `.darius.toml` file at the root of a repo. It names the project and, in version 3,
holds the rituals and policies. It is committed to git. `darius marker check` checks it.
- Do not say: config (config is `config.toml`, one per host).

**Link.** `darius link` records which folder holds a project on this host. The folder is the
project's **checkout**. A host with a link runs the project. This is `links.toml`.
`darius unlink` takes the link away: the host then holds a copy, and `darius link` inside a
checkout brings the link back.
- Web: "a machine runs a workspace". Do not say: attach, bind.

**Copy.** A workspace a machine can show but does not run, because no folder is linked there.
- Web: copy. CLI: a mirrored project. Do not say: replica, clone.

**Mirror.** The setting `[sync] mirror = true` and the act of pulling every bucket project onto a
host. "Mirror" names the setting and the act. "Copy" names the result.
- A mirrored copy never runs work until `darius link` names a folder. Its runs skip as `no-workdir`.
  A project that a host unlinked (`darius unlink`) is a copy there in the same way.

**Sync.** `darius sync` copies the store to the bucket and back. A timer runs it every 15 minutes.

## Work

**Ritual.** Recurring work that darius starts by itself, on a schedule. A skill holds its steps. A
ritual is the thing you list, count and open. It is a table in `.darius.toml`.
- Web and CLI: ritual. Say "11 rituals".
- Do not say: djinn (for the ritual), job, task, cron.

**Djinn.** The unattended session that darius starts to perform one ritual. It exists only while it
runs. A djinn performs a ritual. It is never a row, a column or a count.
- The Machines pages do not use the word; they say "starts 11 rituals". Never say "11 djinns".
- Do not say: agent, bot, worker, daemon, for a ritual.

**Order.** A job you give the djinn of one workspace (0.155.0): an id, a branch, a git worktree,
your texts and its runs. `darius order add` makes one, `darius order continue` adds your next text.
Its state is queued, running, held, idle (the djinn waits for you), failed or closed. The
`[orders]` table of `.darius.toml` names the ritual its runs use.
- Web and CLI: order. Say "2 open orders".
- Do not say: task, ticket, job (in the interface).

**Skill.** A folder `.claude/skills/<name>/SKILL.md` in the repo. It holds the steps of one
ritual. A ritual names its skill with `skill = "..."`.
- Do not say: script, prompt, playbook.

**Policy.** The limits of a ritual: its mode, the commands it may use (`may`) and the patterns that
stop it (`hold`). A policy may have a name in `[policies.*]`.
- Do not say: permissions (a profile has a `permissions` key, a different thing).

**Mode.** The `mode` of a policy. `off`: the timer never starts the ritual, and only a person does.
`report`: the timer starts it and it may read and write findings. `act`: it may also run the
commands in `may`. `max_mode` in the marker caps every ritual.
- Do not say: level, tier.

**Cadence.** How often a ritual is due, such as `1d` or `1w`. With `at = "07:00"` it names a time.
- Do not say: frequency, interval.

**Due.** A ritual is due when its next due time has come and no run has met it. `darius due` lists
due work.

**Late** (web) or **overdue** (CLI). The same state. The due time has passed and the work has not
run. The web app says "3 days late". The CLI says overdue.
- Do not say: missed, expired.

**Pinned.** A ritual pinned to one host runs only there. Without a pin, the host with the link runs
it.
- Do not say: assigned.

**Run.** One execution of a ritual, by a djinn or by hand. It ends with one outcome. The ledger
records it from `run.started` to `run.completed`.
- Do not say: job, task, execution, session (the session is the djinn).

**Held.** A run is held when it stops to ask you a question. It waits until you answer. Then it
resumes with the same run id. The web app says "waits for your answer".
- A vigil also has a verdict "held". It means the check passed. See "Words with more than one
  meaning".
- Do not say: paused (a ritual or vigil is paused, a run is held), blocked, stuck.

**Question.** A thing a run asks in its result block. It may list the exact commands a yes would
run. A held run has questions. A complete run may end with an open question too.

**Your answer** (web). The Runs filter for runs that wait for a person: a held run, and a run that
finished with a question nobody answered. It was called "Questions". Same list as "waits for your
answer".

**Runs to answer** (web). The count of those runs, as the Overview says it: "2 runs to answer". It
is a part of the "need you" count. Each part of that count links to its own list.
- Do not say: "need you" for this one part.

**Answer.** Your reply to a question. `darius run answer`, or the web form. A reply to a candle is
also an answer, but it is a different act (see Candle).

**Ack.** `darius run ack` marks a failed or abandoned run, or a complete run with an open
question, as seen. It then stops asking for you. It can carry one answer per question and a note to
the next run of the ritual. It refuses a held run: answer and resume that one. It refuses a second
ack. The web app shows "Failed, seen".
- Do not say: dismiss, for an ack. The web button "Dismiss all earlier asks" is another action.

**Follow-up.** A run you start by hand after you approve a question. It may run the approved
commands as written, and nothing else is new. It never counts as a completion of the schedule.
`darius run follow-up`.

**Outcome.** How a run ended. Only three exist: `complete`, `failed`, `abandoned`. A run that
stops to ask is held, and it has no outcome yet.
- Do not say: result (the result is the block of findings a run hands in), status.

**Reason** (0.150.0). Why a run failed, in one word: the `reason` of a `run.completed` that the
runner wrote with outcome `failed`. The words are `key-rejected`, `no-credit`, `plan-limit`,
`rate-limit`, `spend-limit`, `no-hand-in` (the harness ended and the run neither completed nor held),
`timeout`, `auth-failed`, `box-broken`, `not-started`, `turn-limit` and `harness-error`. A reader of a
line with no reason shows its `failure`, else `unknown`. A run the model fails itself has none.
`failure` is the older field: only the five login and limit words, the trigger of key and login blocks.
- CLI: `reason` in `run show` and `run list --json`. Web: the sentence on the run page.
- Do not say: cause, error code. Do not confuse it with a skip reason.

**Blocked** (0.150.0). A ritual is blocked on a host when its last three runs that host started failed
for the same ritual-level reason: exactly four, `no-hand-in`, `timeout`, `spend-limit` and
`turn-limit`. The others say nothing about the ritual: a login, a key, the provider or the host is at
fault (`harness-error` also covers a provider outage). The runner writes `ritual.blocked`, lights the
candle `ritual-blocked:<host>:<slug>`, and starts the ritual no more on that host. The timer stays
quiet; the daily digest lists it. `darius ritual unblock <slug>` ends the blocks on all hosts. The ritual stays due. Pause, resume and retire do not clear a block. The web app shows the
word "Blocked" on the ritual.
- Do not say: disabled, paused (a person pauses; darius blocks).

**Skip reason.** Why the runner did not start a due ritual. Examples: `policy-off`, `other-host`,
`held`, `open-run`, `failed-today`, `lease-held`, `no-workdir`, `box-broken`, `checkout-behind`,
`marker-dirty`, `skill-missing`, `ritual-blocked` (three equal failures stopped it on this host),
`tool-missing` (a tool the ritual names is not on the runner's PATH, or, since 0.150.0, not in the
box: `inside the box: <names>`). A skip is not a run and has no outcome. The full list is the
`SkipReason` type in `src/runner/report.ts`.
- Do not say: failure, for a skip.

## Checks and problems

**Vigil.** A one-time check that waits for a date or an event, such as "check the logs after the
first real batch". It has a due date, an event gate, or both. You close it with a verdict.
- Do not say: reminder, monitor, alert.

**Sweep.** The timer job that runs due vigil checks. It runs daily at 06:30 local time on every
host. One host wins per project and day. `darius vigil sweep`.
- Do not say: scan, cron (for the sweep).

**Open** (web, vigil). A vigil that waits for its gate and has nothing wrong. The CLI word is
armed. The web app says "open" (it was "armed"). A closed vigil has a verdict.
- Do not say: armed (web), active.

**Flagged.** A vigil whose check failed and needs a look. It stays open. The web app adds why:
"Pending" when the failure is the expected one (it matches the check's `Pending:` clause), "Check broken"
when the check itself could not run (a timeout, a signal, exit 124, 126, 127 or 128 and above), and "A check failed"
for any other failure.
- Do not say: failing (that is a health word), red.

**Verdict.** How a vigil closed: `held` (the check passed) or `failed`. A sweep closes a vigil as
held when every check passes.

**Candle.** A problem that needs the operator's decision. A run, a script or a failed vigil lights
it, by project and key. It has no schedule and does no work. It has four states: lit, answered,
accepted, out.
- Do not say: alert, ticket, issue, incident.

**Lit, answered, accepted, out.** The candle states. Lit: open and waiting for you. Answered: you
replied. Accepted: you took the risk. Out: the cause is fixed, or you blew it out.
- Do not say: open, closed, resolved, for a candle.

**Finding.** An item that a run reports for the record. It has a key, so darius tracks it from run
to run. It is not a decision request. If it needs a decision, light a candle.
- States: open, needs-you, closed, lapsed, fixed.
- Do not say: issue, bug, alert.

**Open findings** (web). The findings that are not closed, not fixed and not lapsed: the ones that
need a decision plus the ones that are open. One number, the same everywhere: the Findings badge of
the places list and the "open findings" count in the calm line of an Overview.
- A finding that needs a decision also counts in "need you". Do not add the two numbers.

**Key.** The stable name of a finding or a candle. One line, at most 120 characters. The same
problem carries the same key in every report.

**Severity.** How bad an item is: `critical`, `high`, `medium`, `low`, `info`. Findings and
candles carry one.
- Do not say: priority, level.

## Health

The web app gives each workspace one health word. The first rule that matches wins. The rules are
in `src/web/health.ts`. A short counted reason, such as "2 candles lit", always comes with the
word.

**Unreadable.** The store or the marker cannot be read.

**Failing.** One of these holds: a lit candle of severity high or critical, a flagged vigil, or an
active ritual whose last two runs failed.

**Needs you.** None of the above, and one of these holds: a lit candle below high; a finding that
needs a decision; a held run; a late ritual; a vigil that is due or late; an active ritual whose
last run failed once; a copy this machine last synced over 45 minutes ago; a tree conflict; a
ritual that cannot start here (the box is broken, or the checkout is behind).

**Quiet.** None of the above, and no ledger line in 14 days, and nothing active: no active ritual
and no open vigil. Version, alert and sync lines do not count as activity.

**OK.** None of the above.

**Needs you** (the word, outside health). Anything that waits for a person: a held run, a run with
an open question, a lit candle, a finding in needs-you, an API key that is rejected, has no credit
or has its budget used up. The web app shows these on Overview, from the inbox. A key for one workspace counts for
that workspace. A key for all workspaces counts on the Overview of all workspaces only, as "1 key to fix".
An item that has waited more than 14 days shows its age on its card, "60 d".
- Do not say: action required, attention, pending (Pending is a flagged-vigil word).

**Inbox.** One list of everything that waits for you, across all workspaces, built on the server from the
ledgers. `darius inbox`, and `GET /api/inbox.json`. Its items are a held run, a run that asks questions, a
failed run nobody acknowledged, a stuck run, a lit candle, a flagged vigil, a blocked key and a workspace darius
cannot read. It is the one source of "Needs you" in the web app: the list and every count there are its items. A run that asks may name older open asks of the same ritual; they fold under it and add to no count. A held run is an item of the
inbox, not a candle. Nothing is stored: the list is derived at each read. A paused flagged vigil is not in it. A vigil that only a legacy checkout holds is never flagged, so it is not in it either.
- Do not say: queue, notifications (for the list), to-do list.

**Digest.** The facts of a window of time across all workspaces: runs by state, failures by reason, cost billed and
notional, the keys against their budgets, and the first items of the inbox. `darius digest`. A program with no
model. The **daily digest** is its send, off by default: the watcher host sends one push, and one mail when chosen,
once a day, at 00:00 to 23:30 local time. `darius digest daily`. Billed is the cost of key runs, which a provider bills. Notional is the figure of
a plan run, which nobody bills.
- Do not say: report (a report is a ritual's findings), summary (for the digest), newsletter.

## Tracker

**Milestone.** A goal with an ordered list of specs. It is open until its specs are done.

**Spec.** A unit of work with a goal, requirements and checks. A spec is done when all its checks
are ticked.

**Worklog.** A thread of notes that agents share across sessions.

Milestones, specs and worklogs live in the darius store, never in a `.tracker/` folder, in a
project whose marker lists `milestone` in `kinds`. A `.tracker/` folder in git is the deprecated
mode.
- Do not say: ticket, task, epic.

## Safety and upkeep

**Box** (CLI, config) and **sandbox** (plain word). The run sandbox, built on bubblewrap. A run in
the box cannot write the store, reach the web API, or settle its own hold. It is on by default.
`[run] sandbox = "box" | "off" | "mask"`.
- Do not say: container, jail, VM.

**Sandbox check** (web) or **`darius box check`** (CLI). The test that the box works on this
machine. A broken box makes rituals skip as `box-broken`.

**Snapshot** and **backup.** A snapshot is the file: a daily `tar.gz` of one host's store. A backup
is the act of making it, and the state of that act. Say "the newest snapshot" and "the backup
failed".
- Do not say: dump, export (the old `darius export` is gone), archive.

**API key** (plain word), **key** (CLI). A provider secret that darius stores for agent runs, set
with `darius key set`. Its **scope** is `global` (every project on the host) or `workspace:<project>`
(one project); the `--workspace` flag names that project. Its **fingerprint** is the first 12 hex
characters of its SHA-256, safe to show and sync. A **budget** belongs to the key: it caps what every
run that used the key may spend in a month, on any machine. A key is **blocked** when the provider
rejected it, it has no credit, or its budget is
used up. The web app says **key** (Settings, Keys), **used for** ("all workspaces" or the workspace
name) and **fingerprint** (a short hash that identifies a key without revealing it). It shows the
state words below, with a capital. A key is set on each machine by itself: machines share only its
state. See [`docs/keys.md`](keys.md).
- Do not say: token, credential (for this), password.

**Login** (CLI and marker, `login = "key"` or `"plan"` in a profile). How a run's harness logs in:
with an **API key** that darius stores, or with the **plan login**, the harness's own login (the
Claude plan). The plan login of a host is **blocked** while the plan is at its usage limit; `darius
key unblock plan` ends that early. `darius run now <slug> --dry-run` names the login of a run before
it starts: "key a1b2c3d4e5f6 (global), limit 5 USD" or "plan login". `darius marker check --resolved <slug>`
prints `login:` and `max_usd:` from the marker, with "not set" when the profile sets none.
- Do not say: auth mode, account (for this).

**Login source** (0.147.0, CLI and marker). One way a run can log in: `plan` (the plan login) or
`key` (an API key darius stores). A harness offers some of them; Claude Code offers both.

**Login order** (0.147.0, CLI, marker and the Keys page). A list of one or two different login
sources, first choice first: `login = ["plan", "key"]` in a profile, or an operator **login
default** set with `darius login set plan,key [--workspace <project>]`. A run takes the first source
that can start now. The order comes from the profile, else the workspace default, else the global
default, else the built-in path (the key when one resolves, else the plan). The dry run names the
origin: "plan login (workspace default)". `darius login show` prints the defaults and the order of
each ritual.

**Login section** (0.147.0, Settings, Keys). The card "Login" on the Keys page. It shows the **plan login**
of this machine ("Present (max)", "Not present" or "Not known") and, while it is at its limit, when
the limit ends. It shows the machines that report a blocked plan login ("None blocked" or "1
blocked"). It has one row for all workspaces and one row for each workspace, each with a select
and a Save button. The choices are "Plan login", "Key", "Plan login, then key" and "Key, then plan
login", and the choice that unsets the default: "Not set (the key when one is set, else the plan
login)" for all workspaces, "Use the global default" for a workspace. Under each row it says what
the row uses now: "Uses its own default: key.", "Uses the global default: plan login, then key." or
"Uses the built-in path: the key when one is set, else the plan login." It never shows an account
email or an organization.
- Do not say: account, subscription login (say plan login).

**Passed over** (0.147.0, the dry run, `darius run show`). A source of the order that could not start
now, so the run took the next one: "plan login passed over: plan-limit until 2026-12-02 02:00". The
run's lines name it in `login_passed`.

**Cost** (CLI, the `run.cost` line, `darius run show`). What one run spent: the sum of its
`run.cost` lines. Its source is `harness` (a key run, billed), `notional` (a plan run, an
API-equivalent figure, not a bill), `partial` or `none`. Since 0.151.0 a line after a resume holds
only what that part cost, not the session's total.

**partial** (the `cost_source` of a `run.cost` line, `darius run show`). darius stopped the session
after its run ended, and no turn had reported since. A turn may have been in flight, so the figure
may be too low. The budget counts it as a real number. `run show` prints "partial" after the cost.
- Do not say: estimate, unknown.

**stopped** (the `run.cost` line and the batch report entry, value `after-run-end`). The run had
completed or held, but its session stayed alive, for example for a background command. darius
stopped the session. The run keeps the outcome it handed in. The batch report says it as a note,
not a warning.

**ended** (the `run.cost` line, `clean` or `killed`). How the harness process ended. `clean`: an exit
code that is not 137, no signal. Claude Code saves a session's cost total only then, so the next
resume of the session counts from that line.

**Profile.** A named preset for starting a harness: the harness, model, surface and permissions.
`[profiles.<name>]` in the marker.
- Do not say: persona, template.

**Harness.** The agent program darius starts for a run, such as Claude Code. The **surface** is how
its session shows: headless, or in a herdr pane.

**Watch** (CLI, the profile key `watch`). A viewer of a headless run in an hc terminal. The run itself
stays headless, with its cost, limits and failure classes. Set it with `watch = "hc"` in a profile or
`darius watch set hc`. The viewer is `darius run watch <run>`.

**Collie agent** (CLI, `darius collie`). darius as a durable agent of the Collie phone app: it shows each
unattended run as one conversation (a pane with chat items), read only unless question cards are on. It lives in the web service, is off
by default, and is switched with `darius collie on|off`. You attach it to Collie yourself. See `docs/collie.md`.

**Question card** (Collie, `darius collie cards`). One card on the phone for the current hold of a held run:
a text card for one question, a form for two to six, none for more. An answer on it is saved as a web app answer
is, with `who` `collie:phone`, and the run starts again. Off by default; needs the Collie agent on, the cards
switch on with a unit, and Bun on Linux. See `docs/collie.md`.

**Cards switch** (`collie.cards` in `_global`). The second switch of the Collie agent, for one host or for all.
It names the systemd units whose processes may answer a card (`--unit`) and whether darius keeps its own push for
a held run (`own_push`, default true; `--no-own-push` turns it off).

**Caller rule** (Collie). The check that lets only a process directly in one of the named systemd units of
darius's own user manager answer a card. darius reads `/proc/<pid>/cgroup` itself and accepts only the cgroup v2
path `/user.slice/user-<uid>.slice/user@<uid>.service/[<x>.slice/...]<unit>`. A heuristic: a program of the same
user can enter that unit. The box is the wall for runs.

**collie:phone**. The `who` of a `run.answered` line and of a resume that came from a question card.

**Timer.** A systemd timer that darius installs. `run-due` every 15 minutes (at :05, :20, :35
and :50), `sync` every 15 minutes (at :00, :15, :30 and :45), the vigil sweep daily at 06:30, the
snapshot daily at 04:00.
- Do not say: cron, scheduler job.

**Run-due.** The command `darius run-due`. The timer calls it. It starts each due ritual that may
start here, and prints a report with the skip reasons.

**Self-test.** `darius selftest`. It seeds a test project, `darius-selftest`, to prove that the
runner, the sweep and sync work end to end.

**Heartbeat.** The ritual that the self-test seeds. It runs `darius --version` and `date` and
reports them. It proves that an unattended run can start, act and report.

## State words

Each list gives the web word, the CLI word and the meaning. Where the CLI has no separate word,
the cell says "same".

**Ritual state**

| Web word | CLI word | Meaning |
|---|---|---|
| Running | open run | A run is in progress. |
| waits for your answer | held | A held run waits for you. |
| N days late | overdue | The due time has passed. |
| Due today | due | It is due today, not yet late. |
| a date ("Fri 2 Oct") | next due | It waits for its next date. |
| No schedule | no cadence | It has no cadence. |
| Paused | paused | The ritual is paused. The timer skips it. |
| Blocked | blocked (`ritual.blocked`) | Three equal failures stopped the ritual on this machine. `darius ritual unblock` ends it. |
| Retired | retired | The ritual is retired. This is final. |

**Run state**

| Web word | CLI word | Meaning |
|---|---|---|
| Running | running | The run is working. |
| waits for your answer | held | The run asked a question and stopped. |
| waits for your answer | complete, with an open question | The run finished with a question nobody answered. |
| Complete | complete | The run finished. This is an outcome. |
| Failed | failed | The run failed. This is an outcome. |
| Failed, seen | failed, acknowledged | You marked the failure as seen. |
| Abandoned | abandoned | The run was given up. This is an outcome. |
| Starting, Not started | none | The web asked for a start. No run shows yet, or the CLI refused it. |

**Vigil state**

| Web word | CLI word | Meaning |
|---|---|---|
| open | armed | It waits for its gate. |
| Due today, N days late | fired, due | Its date has come, or its event fired. |
| Checking | none | The web asked for a check and it has not ended. |
| Flagged | flagged | The last check failed. |
| Pending | flagged, `fail_kind` pending | The failure is the expected one. The event is still ahead. |
| Check broken | flagged, `fail_kind` broken | The check itself failed. |
| Paused until a date | paused | The sweep skips it until then. |
| Held | closed, verdict held | The check passed. This is a verdict, not a run state. |
| Failed | closed, verdict failed | You closed it as failed. |

**Candle state**

| Web word | CLI word | Meaning |
|---|---|---|
| Lit | lit | Open. It waits for you. |
| Answered | answered | You replied. |
| Accepted | accepted | You accepted the risk. |
| Out | out | Put out: fixed, or blown out. |

**Finding state**

| Web word | CLI word | Meaning |
|---|---|---|
| needs you | needs-you | The newest run confirmed it, and it needs a decision, or it is high or critical. |
| open | open | Reported, and nothing more is asked. |
| closed | closed | You closed it. A higher severity reopens it. |
| fixed | fixed | The newest report says it is fixed. |
| lapsed | lapsed | Two full runs in a row left it out. It leaves the default list. |

The state of one item in a run's result is another list: `open`, `fixed`, `needs-decision`,
`needs-code`, `not-verified`.

**Machine state**

| Web word | CLI word | Meaning |
|---|---|---|
| online | self, online | The machine answers, or it is the one that serves the page. |
| unreachable | unreachable, offline | It did not answer. The web app cannot tell a stopped machine from a stopped web server. |
| checking | checking | The first probe has no answer yet. |
| not asked | none | The probe does not know this machine. |

**Backup state**

| Web word | CLI word | Meaning |
|---|---|---|
| Backed up | ok | The newest snapshot is recent. |
| Backup stale | stale | No good snapshot or upload for too long. |
| Backup failed | failed | The newest backup run failed. |
| Backups off | off | Backups are off on purpose. |
| Silent | silent | No line of any kind for 30 days. The machine is gone, not late. |

**Key state** (`darius key list` and `check`, and Settings, Keys)

| Web word | CLI word | Meaning |
|---|---|---|
| Accepted, credit unknown (ok mark) | accepted, credit unknown | The provider took the key. The check cannot see the credit. |
| Accepted (ok mark) | accepted | The provider took the key and reports credit left. |
| Rejected by the provider (failed mark) | rejected by the provider | The provider refused the key. It is blocked. |
| No credit left (failed mark) | no credit left | The key works, but its account or limit has no money left. It is blocked for 24 hours, then darius tries it again. |
| Budget used up until <date> (needs attention mark) | budget used up until <date> | Runs spent the key's monthly budget. It is blocked until the reset. |
| Provider not reachable (does not block) (quiet mark) | provider not reachable (does not block) | The check got no clear answer. The key stays usable. |
| Not checked yet (quiet mark) | not checked yet | No check of this key on this host. |
| none | not set | No key for this provider and scope. The web app shows no row for it. |

The Keys tab says "Needs attention" for a key that is rejected, has no credit, has its budget used
up, or has spent 80 percent of its budget. Needs you and the machine pages say "Key blocked" for the
first three.

**Skip reasons for keys and logins** (0.146.0). Each is a failing skip. The CLI word is in the
run-due report. The web app words them in health reasons and in the word of a run, and says what to do.

| Web words | CLI word | Meaning |
|---|---|---|
| "No key is set for this workspace. Set one in Settings, Keys." | no-key | The profile says `login = "key"`, and no key resolves for the project here. |
| "The key for this workspace is blocked. Open Settings, Keys to see why and fix it." | key-blocked | The key is blocked: rejected by the provider, or no credit left. |
| "darius cannot read the key file on this machine. Set the key again in Settings, Keys." | key-unreadable | darius cannot read the key file. |
| "The key spent its monthly budget. Raise the budget in Settings, Keys, or wait for the reset day." | budget-used-up | The key spent its monthly budget. |
| "The Claude plan is at its usage limit on this machine. The ritual starts again after the limit resets." | plan-limit | The Claude plan login of this host is at its usage limit, until its reset. |
| "This machine has no Claude plan login. Log in with claude, or run darius login set key." | no-plan | This host has no Claude plan login (`claude auth status` reports not logged in). |
| "The Claude plan login failed authentication on this machine. Log in with claude, then run darius key unblock plan." | plan-auth | The Claude plan login failed authentication on this host, until unblocked or 24 hours pass. |
| "The login order names no login that this harness offers. Set another order in Settings, Keys, or with darius login set." | no-login | No source of the login order is offered by the harness (0.147.0). |

`ritual-blocked` (0.150.0) is a skip too, but not a failing one: the web app words it ("Three runs in a row failed for the same reason, so darius stopped this ritual on this machine. Fix the cause, then run darius ritual unblock."), the timer stays quiet, and the daily digest lists it.

In a list of reasons of a workspace the web app uses the short phrases "no key set", "key blocked",
"key unreadable", "key budget used up", "plan limit reached", "no plan login", "plan login failed"
and "no login offered".

**Run failure reasons** (`failure` on `run.completed`, 0.146.0). The page of a failed run shows the
sentence.

| Web words | CLI word |
|---|---|
| "The provider rejected the key, so the run stopped. Set a new key in Settings, Keys." | key-rejected |
| "The key has no credit left, so the run stopped. Add credit with the provider, then unblock the key in Settings, Keys." | no-credit |
| "The Claude plan hit its usage limit, so the run stopped. Runs on the plan start again after the limit resets." | plan-limit |
| "The provider said there were too many requests, so the run stopped. Nothing is blocked. The next due run tries again." | rate-limit |
| "The run stopped at its spend limit. Nothing is blocked. The default is 5 USD for one run. Set max_usd in the profile if the run needs more." | spend-limit |

Since 0.150.0 the page also words the other reasons (`no-hand-in`, `timeout`, `auth-failed`,
`box-broken`, `not-started`, `turn-limit`, `harness-error`). `unknown` has no sentence.

See [`docs/keys.md`](keys.md), "Why a run failed".

**Cost, Login** (the facts of a run, 0.146.0). **Cost** is what the run cost, from its `run.cost`
lines: "0.42 USD" with "reported by the harness" for a key run, and "0.42 USD, not billed (plan
login, API equivalent)" for a plan run, whose figure nobody bills. With no figure it is a muted dash
titled "no cost was recorded". The Runs list shows the number only, two decimals, "< 0.01" below one
cent, and mutes a plan figure. A ritual page shows **Cost, last 30 days**: the sum of the billed
costs of its runs, when any exist. **Login** is "key a1b2c3d4e5f6" (the key's fingerprint) or
"Claude plan".

## v2 Control Plane terms

These terms apply to the darius v2 platform (`src/v2/`, `sql/v2/`, [`docs/v2/architecture.md`](v2/architecture.md)).

**Control Plane.** The central PostgreSQL 17 HTTP, WebSocket, and MCP server (`src/v2/main.ts`,
`src/v2/server.ts`). It owns global fleet state (workspaces, vaulted keys, trusted model overrides,
Djinns, jobs, runs, Candles, and tracker tables), runs the central single-dispatch scheduler
(`idempotencyKey = job:<id>:<nextDueAt>`), discovers live provider models (`GET /v2/models`), and
serves the Automation Dashboard (`/v2/ui`).

**Master Djinn.** One durable Djinn per workspace (`role = "master"`). It sleeps at zero cost when
idle, wakes on schedules, failed checks, inbound events, or operator messages, stays speakable in
`darius console` and Collie v2, and spawns Task Djinns for heavy work.

**Task Djinn.** A sandboxed Djinn (`role = "task"`) spawned by a Master Djinn or a branch handoff
(`POST /v2/djinns/:workspace/handoff`). It runs work on a plain `darius/...` git branch and commits
edits outside the sandbox.

**Machine Worker.** A thin daemon (`src/v2/worker/main.ts`, `src/v2/worker/daemon.ts`) on a machine
that probes local isolation drivers (`container`, `microvm`), connects outbound to `/v2/ws/worker`
with 25-second heartbeats, and executes runs dispatched by the Control Plane. Workers never
self-schedule. Inspect them via `GET /v2/workers` or `/workers`.

**Capability Proxy.** The host-side HTTP proxy (`src/v2/worker/capability-proxy.ts`) running
outside a v2 sandbox. It enforces domain and method allowlists, blocks SSRF to private and metadata
IPs, blocks mutating HTTP methods when a job reads untrusted external input, and injects scoped
auth headers so raw secrets never enter the sandbox.

**Trusted Override.** A human-approved model remap stored in `workspace_model_overrides`
(`sql/v2/003_model_routing.sql`). It maps a concrete model pin or neutral tier (such as `sonnet` or
`balanced`) to a chosen model without editing `.darius.toml`. Managed via `/model` or
`GET`/`POST`/`DELETE /v2/workspaces/:ws/model-overrides`; saving one logs a `trusted`
`operator.ruling` event and marks matching `missing-key:<provider>` Candles as `answered`.

**`darius console`.** The interactive terminal console (`src/cli/console.ts`, `src/v2/console/`)
for operating a v2 Control Plane. It provides slash commands (`/`, `/status`, `/auth`, `/model`,
`/db`, `/backup`, `/djinn`, `/candles`, `/memory`, `/workspaces` or `/ws`, `/workers`, `/help`,
`/quit`), masked TTY secret paste, live provider model pickers, plain-text Master Djinn chat, and
an ANSI-free `--exec` mode for scripts and agents. Each machine keeps only a local pointer in
`v2-console.json` and local secrets in `0o600` `v2-secrets.json`.

## Words with more than one meaning

- **held.** A run is held when it asks you. A vigil closes with the verdict "held" when its check
  passed. The first waits for you. The second is done and good. Say "held run" and "closed as
  held". The web app says "waits for your answer" for the run.
- **check.** A vigil check is one step of a vigil. `darius box check` is the sandbox check.
  `darius marker check` validates a marker. `darius snapshot check` tests the bucket. The gate check
  proves the run gate. Always name the object.
- **mirror.** The setting and the act of pulling projects onto a host (`[sync] mirror`). Also what
  reconcile does with a marker: it mirrors the rituals into the store. Say "mirror" for the first.
  Say "reconcile" for the second.
- **skill.** The `SKILL.md` folder that holds a ritual's steps. A skill may also grant tools with
  `allowed-tools`. It is never the ritual itself.
- **kind.** An item kind: ritual, vigil, milestone, spec. The marker key `kinds` lists the kinds
  the store owns. A vigil's `fail_kind` is a different thing. A web place has a `kind` of checkout
  or copy.
- **outcome.** The outcome of a run is complete, failed or abandoned. A sweep also writes an
  outcome per vigil check, such as held, failed or skipped. Say "run outcome" and "sweep outcome".
- **manual.** A manual ritual is one in mode `off`: only a person starts it. A manual item in a
  vigil is a step a person must confirm. Say "manual ritual" and "manual step".
- **answer.** You answer a held run's question. You also answer a candle. The first resumes a run.
  The second closes a candle.
- **late and due.** Due means the time has come. Late means the time has passed and nothing ran.

## How to keep this file true

- When a term or a visible word changes, the same commit changes this file.
- A term that the web app shows must have an entry here.
- The web app takes its short definitions from `web/app/lib/terms.ts`. That file must agree with
  this file. A test checks the list of terms.
- A word in the web app and a word in the CLI for one thing go in "Web words and CLI words".
- When this file and the code disagree, fix the code or fix this file in the same commit. Do not
  leave both.
