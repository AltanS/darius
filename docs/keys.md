# API keys

darius can start agent runs with an API key that darius itself stores. This page is for the
operator. It says what a key is in darius, where the secret lives, what protects it, and how to
use the `darius key` command.

## What a key is

A key is the secret of one provider: Anthropic, OpenAI, OpenRouter or Google Gemini. darius
stores it on one host. A run on that host gets it from the runner, in the variable that the
provider's tools read:

| Provider | Name in the CLI | Variable |
|---|---|---|
| Anthropic | `anthropic` | `ANTHROPIC_API_KEY` |
| OpenAI | `openai` | `OPENAI_API_KEY` |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` |
| Google Gemini | `google` | `GEMINI_API_KEY` |

A key never leaves the host where you set it. To use one key on two hosts, set it on each host.
The hosts share facts about the key, never the key: its fingerprint, its label, its last check,
whether it is blocked, and its budget.

The **fingerprint** is the first 12 hex characters of the SHA-256 of the key. It is safe to show
and to sync. It tells two keys apart. It does not let anyone rebuild the key.

## Scopes

A key has one scope:

- `global`: every project on this host. This is the default.
- `workspace:<project>`: one project. Set it with `--workspace <project>`.

There is at most one key per provider and scope. A new `key set` for the same provider and scope
replaces the old key.

A run of a project takes the project's own key first. Without one, it takes the global key. When
the project's key is blocked, the run does not fall back to the global key. You chose that key for
that project, so darius stops and says why.

## Where the secret is stored

Two files in the folder `keys` in the darius config folder (`~/.config/darius/keys`, or
`$DARIUS_CONFIG_DIR/keys`). The folder has mode 0700:

- `master.key`: 32 random bytes, made the first time you set a key.
- `keys.json`: one record per key. The record holds the provider, the scope, the label, the
  fingerprint, the date, and the key in encrypted form.

The folder also holds the lock file `keys.lock`. A build before 0.146.0 kept the two files
directly in the config folder. darius moves them into `keys` the first time it reads them.

Both files have mode 0600: only your user can read them. darius refuses a file whose mode lets
the group or other users read it, and tells you the `chmod` command that fixes it. darius writes
each file in full to a temporary file, flushes it to disk, and then renames it, under a lock, so
two commands at the same time cannot damage it, and a crash leaves the old file or the new one.

The `keys` folder must be a real folder that your user owns. darius refuses a symlink, a file or
another user's folder there, and says so. It also refuses to write `keys.json` or `master.key`
through a symlink.

### A broken key file

When `keys.json` is empty or broken, `darius key list` and `darius key set` say so, with the path.
Run `darius key set <provider> --replace-broken`: it moves the broken file aside to
`keys.json.broken-<time>` (mode 0600) and starts a new one with this key. Set each other key
again.

When `master.key` is missing or broken while keys exist, the stored keys cannot be read any more.
`darius key list` says so and exits with 1. Set each key again. For a broken `master.key`, the
first `key set` needs `--replace-broken`: it moves the broken file aside and makes a new one.

### What the encryption does

darius encrypts each key with AES-256-GCM, through the WebCrypto API that Bun and Node have. The
master key is the encryption key. Each write uses a new random 12-byte nonce. The encryption also
binds the provider and the scope: a record copied to another provider or scope does not decrypt.

This protects the key when `keys.json` leaks alone: in a backup, a copied file, a log, a paste or
a search over your disk. Without `master.key`, the record is useless. A `keys.json` copied to
another host does not decrypt there, because that host has another master key.

### What it does not do

The master key sits next to the key file, under the same user. Anyone who can act as your Unix
user can read both files and decrypt every key. That includes a program you run, a person at your
open terminal, and root. The encryption does not stop them. Keep your user account safe, and give
each key only the money and the rights that its runs need.

### What a run can see

A run must not read or change the keys:

- The run's gate denies a read of any file in the darius config folder, and any shell line that
  calls `darius key`. It also denies a shell line that expands `$ANTHROPIC_API_KEY` or
  `${ANTHROPIC_API_KEY}` (or another provider's variable), and a line that names such a variable
  next to `printenv`, `env`, `set` or `export`. These text checks stop a confused run, not a
  hostile one: a run that builds the name from parts, or uses python, passes them.
- `darius key` refuses every verb while `DARIUS_RUN` is set.
- The run sandbox (the box) hides the whole `keys` folder behind an empty folder, on every
  launch. darius makes the folder before it builds the box, also on a host with no key yet. So a
  key that you set while a run is going lands in the real folder, and the run never sees it. The
  mask (`[run] sandbox = "mask"`) hides the folder the same way.
- Snapshots never pack the config folder. They also stop when the store holds a file or folder
  named `keys`, `keys.json` or `*.key`.

The run itself gets the key in its environment (see "Which login a run uses"). On the Claude Code
path the harness process holds the key in its environment for the whole run, and a program that it
starts inherits it. So a determined run can still find the key. The engine of darius 1.0 keeps the
key outside the box. Until then, give the key only the money and the rights that its runs need, and
set a budget.

## The commands

`darius key` is a command for a person. Every verb takes `--json`. No output, `--json` included,
ever holds a key.

### Set a key

The key never goes on the command line: there it would stay in your shell history. darius refuses
a word that looks like a key (it starts with `sk-` or `AIza`, or it is 30 or more key characters)
and exits with code 2. If you typed a real key there, rotate it with the provider.

Give the key in one of three ways:

```sh
# A hidden prompt, on a terminal. Paste the key and press Enter.
darius key set anthropic

# From stdin.
printf '%s\n' 'sk-ant-your-key-here' | darius key set anthropic --stdin

# From a file that holds only the key, or from an env file with a line ANTHROPIC_API_KEY=...
darius key set anthropic --from-file ~/secrets/anthropic.env
```

More flags:

```sh
darius key set openai --workspace my-project --label "client work"
darius key set openrouter --budget 20 --reset-day 1
darius key set google --stdin --no-check
```

After it stores the key, `key set` checks it with the provider and says the state in one
sentence. `--no-check` skips the check. The exit code is 1 when the provider rejects the key or it
has no credit.

`--replace-broken` moves an empty or broken `keys.json` or `master.key` aside first (see "A broken
key file").

darius trims blanks around the key. It refuses an empty key, a key with a blank or a line break
inside, and a key shorter than 16 characters. An Anthropic key that does not start with `sk-ant-`
gets a warning, not a refusal, because providers change their formats.

### List the keys

```sh
darius key list
```

One line per key on this host: provider, scope, label, fingerprint, state, the time of the last
check, and the spend this month against the budget. Then one line per key that other hosts
report.

### Check the keys

```sh
darius key check
darius key check anthropic --live
```

A check makes one free, read-only request to the provider: it lists models, or for OpenRouter it
reads the key's own record. It never spends money. The request never follows a redirect, so the key
header cannot reach another host; a redirect counts as "provider not reachable". Without `--live`, a check of the same key on
this host from the last 24 hours is reused, so a key costs at most one request per host per day.
The exit code is 1 when a key is rejected, has no credit, or cannot be read. A provider that does
not answer gives exit 0.

### Remove a key

```sh
darius key remove anthropic
darius key remove openai --workspace my-project
```

### Set a budget

```sh
darius key budget anthropic 25
darius key budget anthropic 25 --reset-day 15
darius key budget anthropic 0
```

The amount is US dollars per month. The month starts on the reset day (1 to 28, default 1) at
00:00 UTC. `0` clears the budget. The budget belongs to the key's fingerprint, so one key on two
hosts spends one budget. The spend is the sum of `cost_usd` of every run that used the key since
the reset day, in every workspace, on any machine whose ledger lines this machine has synced. A
line dated up to one day in the future counts too, because the clocks of two machines can differ.
A cost that is negative or not a number counts as nothing.

### Unblock a key

```sh
darius key unblock anthropic
darius key unblock plan
```

This ends a block by hand. Use it when you fixed the cause outside darius, for example after you
added credit with the provider. `darius key unblock plan` ends the block of this host's Claude
plan login (see "Why a run failed").

## The states

| Words | Meaning |
|---|---|
| accepted, credit unknown | The provider took the key. The check cannot see the credit. |
| accepted | The provider took the key and reports credit left. |
| rejected by the provider | The provider refused the key. The key is blocked. |
| no credit left | The key works, but its account or limit has no money left. The key is blocked. |
| budget used up until `<date>` | Runs spent the monthly budget. The key is blocked until the reset. |
| provider not reachable (does not block) | The check got no answer, a server error or an answer darius does not know. The key stays usable. |
| not checked yet | This host has not checked the key. |
| not set | There is no key for this provider and scope. |

A block holds on every host, because one key is one account. A rejected block ends when a later
check of the same key on any host is accepted, or when you unblock it. A no-credit block ends after
24 hours, so darius tries the key again once a day (a start with no credit costs nothing). A check
that reports credit left, or your unblock, ends it sooner. The Anthropic check cannot see the
credit ("accepted, credit unknown"), so it never ends a no-credit block. A budget block ends at the
next reset day, when you unblock it, or when you raise the budget. A check that gets no answer
never blocks a key and never ends a block.

## In the web app

Settings, Keys (`/settings/keys`) shows the keys of this machine and does what the `darius key`
verbs do. It never shows a key, only its fingerprint.

- **The head.** One sentence counts the keys by state: "2 keys on this machine: 1 accepted, 1
  rejected by the provider." With no key it says that runs use the Claude plan login.
- **Needs attention.** One item for each key that is rejected, has no credit, has no budget left, or
  has used 80 percent of its budget. Each item has its fix: set a new key, check again, unblock, or
  raise the budget.
- **Login.** A card above the keys. It shows the plan login of this machine (present or not, and the
  plan type), when it is at its usage limit and when the limit ends, and the plan blocks other machines
  report. It sets the login default for all workspaces and for each workspace, with the same order
  choices as `darius login set`. It says what each row uses now, and one sentence of consequence:
  with "Plan login" alone, runs wait while the plan is at its limit; with "Plan login, then key", runs
  go to the key while the plan is at its limit and cost money, within the budget of the key. It never
  shows the account email or the organization.
- **Keys on this machine.** The state, provider, what it is used for, the label, the fingerprint, the
  last check and what runs spent this month. Each key has Check now, Set budget, Unblock (only when
  it is blocked) and Remove (it asks first).
- **Add or replace a key.** Provider, use, label, the key, a budget and a reset day. The page shows
  the sentence of the check. The key field is a password field and is cleared after each send.
- **Other machines.** One line for each machine that reports keys, from the synced view. A key is set
  on each machine by itself.

The page reads through `GET /api/keys.json` and writes through `POST /api/key/set`, `check`, `remove`,
`budget` and `unblock` (see "The web API"). Each write runs `darius key ... --json` as an argv list. The
key of `set` goes to the command on stdin, never in argv, the environment or a file, and no answer, log
line or error text holds it.

Who can change a key through the page:

- A request over loopback is refused. Open the page by the machine's tailnet address.
- A request needs a tailnet identity of an allowed person.
- A process that runs as the operator on this machine is inside the trust boundary. It can reach
  the page through the machine's own tailnet address and pass as the operator, just as it can run
  `darius key remove` itself. This is the same rule as for every other write of the web app.
- A boxed run has no network path to the web app: the box proxy refuses the machine's own
  addresses.
- An unboxed run (`sandbox = "off"`, or the mask) is stopped only by the gate's text check of the
  `/api/key/` paths and of `/api/keys.json`. That check stops a confused run, not a hostile one.

### The web API

Six addresses serve the keys of the Keys page, and three more its login defaults (0.147.0). A script
on the tailnet can call them too.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/api/keys.json` | none | 200 `{ host, unreadable, keys, needs, otherMachines }` |
| POST | `/api/key/set` | `{ provider, workspace?, label?, key, budget?, resetDay? }` | 200 `{ ok, message, state, notes }` |
| POST | `/api/key/check` | `{ provider, workspace? }` | 200 `{ ok, message, state, notes }` |
| POST | `/api/key/remove` | `{ provider, workspace? }` | 200 `{ ok, message, notes }` |
| POST | `/api/key/budget` | `{ provider, workspace?, monthlyUsd, resetDay? }` | 200 `{ ok, message, notes }` |
| POST | `/api/key/unblock` | `{ provider, workspace? }` | 200 `{ ok, message, notes }` |
| GET | `/api/login.json` | none | 200 `{ host, defaults, planLogin, planBlock, otherBlocks, workspaces, sources }` |
| POST | `/api/login/set` | `{ order, workspace? }`, for example `{ "order": ["plan", "key"] }` | 200 `{ ok, message }` |
| POST | `/api/login/unset` | `{ workspace? }` | 200 `{ ok, message }` |

A write that fails answers 400, 403, 404, 405, 409, 413 or 415 with `{ ok: false, error }`. `workspace`
left out means the key for all workspaces.

The body of `GET /api/keys.json` is the model of the Keys page:

- `keys`: the keys stored on this machine. Each one has `provider`, `scope` (`global` or
  `workspace:<name>`), `label`, `fingerprint`, `state`, `words`, `lastCheck`, `spendUsd`, `budget`
  (`monthlyUsd`, `resetDay`, `nextReset`) and `block` (`reason` and `until`, or `null`).
- `needs`: one entry for each key that is rejected, has no credit, has no budget left, or has used 80
  percent of its budget (`budget-near`). A key file that cannot be read adds `unreadable`.
- `otherMachines`: the keys other machines report, with the same fields. `spendUsd` is `null` for them.

The body never holds a key, a piece of one, the encrypted form, or a path. The read has the access rule
of a page: the Host check and the identity check come first, so a caller that a page refuses gets
nothing. It does not change anything. The run gate denies a line that names `/api/keys.json`.

```sh
# Read the state of the keys.
curl -s http://host-a:4747/api/keys.json

# Check one key now. The page sends the same body from its own origin.
curl -s -X POST http://host-a:4747/api/key/check \
  -H 'Origin: http://host-a:4747' -H 'Content-Type: application/json' \
  -d '{"provider":"anthropic"}'
```

`GET /api/login.json` is the data of `darius login show --json` for the machine that answers, without
the rituals: `defaults` (`global` and `workspaces`, each `{ workspace, order, at, host }`), `planLogin`
(`present`, `plan`, `method`), `planBlock` of this machine and `otherBlocks`. It has the access rule of
`/api/keys.json`, and the run gate denies a line that names it or `/api/login/`.

```sh
# Read the login defaults and the plan login of this machine.
curl -s http://host-a:4747/api/login.json

# Let acme-web run on the plan login, and on the key while the plan is at its limit.
curl -s -X POST http://host-a:4747/api/login/set \
  -H 'Origin: http://host-a:4747' -H 'Content-Type: application/json' \
  -d '{"order":["plan","key"],"workspace":"acme-web"}'
```

The run pages show what a run cost: "Cost" and "Login" among the facts of one run, a Cost column in the
Runs list, and "Cost, last 30 days" on a ritual page. A failed run page says its failure reason in a
sentence. The words are in `docs/glossary.md`.

A key that blocks runs is also one entry of Needs you: on the Overview of all workspaces for a key for
all workspaces, on the workspace Overview for a key for that workspace. On a machine page, the line
"Keys" gives the count and the worst state, and each blocked key is one entry of Needs a look.
`darius setup` ends with a Key step: at a terminal, with no key set, it asks for an Anthropic key with
a hidden prompt. Enter alone skips it. Before the prompt it names the login default for all workspaces
and the command that changes it (`darius login set plan`).

## Which login a run uses

The harness is Claude Code. A run logs in with one of two **login sources**:

- `plan`: the Claude plan login, Claude Code's own login. It never uses a key.
- `key`: the Anthropic key darius stores for the project (see "Scopes").

A **login order** is a list of one or two different sources, first choice first. darius takes
the first source that can start a run now. A source that cannot start is **passed over**:

- `plan` cannot start when this machine has no Claude plan login (`no-plan`), while the plan login
  is blocked at its usage limit (`plan-limit`), or while it is blocked after an authentication failure
  (`plan-auth`).
- `key` cannot start when no key resolves (`no-key`), the key is blocked (`key-blocked`),
  darius cannot read it (`key-unreadable`), or it spent its budget (`budget-used-up`).

When no source of the order can start, the ritual skips with the reason of the first source. The
detail names each source and its reason. A run never changes its login while it runs. A run that
fails as `plan-limit` blocks the plan login, as before; the next due run then takes the key, if the
order has it. A plan run that fails authentication (`auth-failed`, such as an expired OAuth session)
blocks this host's plan login for 24 hours (`login.blocked` with reason `auth-failed`), and if the
login order names another source such as `key`, darius immediately starts a fresh run with that
source instead of leaving later runs in the batch to fail the same way.

An order of one source is strict: `"key"` with no key skips as `no-key` and never takes the plan,
and `"plan"` never takes a key.

### Where the order comes from

The most specific setting wins:

| Origin | Set by | Example |
|---|---|---|
| `profile` | `login` in a `[profiles.<name>]` table of `.darius.toml` (see `docs/marker.md`) | `login = ["plan", "key"]` |
| `workspace` | the operator, for one workspace | `darius login set plan --workspace acme-web` |
| `global` | the operator, for all workspaces | `darius login set key,plan` |
| `built-in` | nothing is set anywhere | the key when one resolves, else the plan |

The built-in path is the behavior of 0.146.0: the key when one resolves for the project. With no key
at all, the run uses the Claude plan login, and the report and `darius doctor` warn: "no key is set,
this run uses the Claude plan login; from 1.0 a run needs a key or login = "plan"". A blocked key
skips as `key-blocked`, and a key that darius cannot read skips as `key-unreadable`, with no fallback
to the plan.

The operator's defaults are `login.default` lines in the `_global` ledger, so they sync to every
machine, as a budget does. The newest line per scope wins. Each machine decides with its own
keys and its own plan login.

Update every host to 0.147.0 or later before you set a login default. An older host ignores the
default: it takes the key when one resolves, and the plan login only when no key exists. So a
default of `plan` does not stop an older host from spending on the key.

A profile whose `login` names a source its harness does not offer is a marker error. An operator
default that names such a source passes it over (`not-offered`). When no source of the order is
offered, the ritual skips as `no-login`. Claude Code offers both sources.

Some examples:

```toml
[profiles.subscription]
login = "plan"                 # the plan login only

[profiles.plan-first]
login = ["plan", "key"]        # the plan login, and the key while the plan is at its limit
```

```sh
darius login set plan --workspace acme-web   # acme-web runs on the plan login
darius login set plan,key                    # all other workspaces: the plan, then the key
darius login unset --workspace acme-web      # acme-web takes the global default again
```

### The commands

`darius login` is a command for a person. Every verb takes `--json`.

```sh
darius login show
darius login set <order> [--workspace <project>]
darius login unset [--workspace <project>]
```

`<order>` is `plan`, `key`, `plan,key` or `key,plan`. Without `--workspace`, `set` and `unset`
change the default for all workspaces. `show` prints the defaults, the plan login of this machine,
the plan blocks of every machine, and for the project here (or `--project <name>`) each ritual with
its order and where the order comes from. It reads the marker of the project's checkout on this
machine, as a run does; with no checkout here it says so and shows no order. `set` and `unset` take
`--workspace`, never `--project`. It reads the plan login with `claude auth status`: present or not, and the plan
type. It never prints the account email or the organization; `--json` holds only `present`, `plan`
and `method`. When Claude Code is missing or does not answer, it says "not known". `show` reads no
key.

`set` and `unset` refuse while `DARIUS_RUN` or `DARIUS_RUN_POLICY` is set, and the run gate denies a
line that calls them. A run does not choose how runs log in.

### What a key run and a plan run get

For a key run, darius puts the key into `ANTHROPIC_API_KEY` in the environment of the harness
process only, and removes `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_AUTH_TOKEN` there. In the box
the key reaches the harness through a pipe: the runner writes it on the stdin of `darius box
enter --secret-stdin` and closes the pipe, and `box enter` reads it before it starts the harness,
which gets an empty stdin. So the key is never on disk in the box, not even when the runner is
killed. It never goes on the command line of `bwrap`, which other users of the host can read. A
plan run never sees `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, even when the timer's
environment has them.

A key run is always headless. When the profile asks for a herdr tab or an hc terminal, the run
falls back to headless, and the report says so.

A watched run (`watch = "hc"`, see "Surfaces" in `docs/concept.md`) stays headless, so a key run can
be watched too: its viewer is a separate terminal that never holds the key. The run keeps its login,
its cost and its limit.

A plan run in an hc terminal outside the box starts the harness through `env -u` for those two
variables, because the terminal gets the environment of the hc core. A plan run in a herdr tab
outside the box cannot drop them: herdr starts the harness from the tab's shell. The batch report
then warns (`herdr-env`). In the box, `bwrap` clears the environment for both. Both surfaces go in
darius 1.0.

The key is never written to a file darius keeps: not to `settings.json`, `prompt.md`,
`policy.json`, `run.log` or `session.json`, not to a ledger line, the batch report or an error
text. When the harness prints the key, darius replaces it with `[key]` in the failure record. It
does so before it cuts a text to its tail, and it also replaces a piece of 8 or more characters of
the key at the start or the end of each text it keeps, so a key cut in half leaves no part.

The gate check per harness version (`darius harness check`) logs in the same way. run-due gives it
the login of the ritual that asked for it.

To see the login before a run starts, use `darius run now <slug> --dry-run`. Its line ends with
the login and the spend limit, for example `headless, key 0123456789ab (global), limit 5 USD`, or
`headless, plan login, limit 2 USD`. A run with a viewer says so after the surface (0.148.0):
`headless, watched in hc (global default), plan login`. An operator default names its origin, and a passed-over source
comes last: `headless, plan login (workspace default)`, or `headless, key 0123456789ab (global,
global default), limit 5 USD (plan login passed over: plan-limit until 2026-12-02 02:00)`. A run that
would skip names the skip reason instead, such as `no-key` or `budget-used-up`. A dry run reads the
key store and the ledger and writes nothing, not even the budget block of a key it passed over.
`--json` adds `login`, `key`, `scope`, `limitUsd`, `loginOrder` (the list, or null on the built-in
path), `loginFrom` (`profile`, `workspace`, `global` or `built-in`) and `passedOver` (a list of
`{ source, reason }`) to the entry. `darius marker check --resolved <slug>` prints `login:` and
`max_usd:` as the marker sets them (a list prints as `plan, key`, and `not set` when it sets none).
It reads the marker only, never the key store or the operator's defaults, so it cannot say which
login a run would take; `darius login show` can.

A real run writes `login`, `login_from` and, when it passed a source over, `login_passed` (a list
of `{ source, reason }`) on its `run.started` and `run.cost` lines. `darius run show` then says it
in one sentence: "login: the run passed over the plan login (plan-limit) and used the key."

## Cost

After each harness exit, darius writes one `run.cost` line to the project's ledger, for every
outcome: complete, failed or held.

| Field | Meaning |
|---|---|
| `run` | The run id. |
| `cost_usd` | What this harness process cost. Absent when the harness reported nothing. After a resume of the same session, the session's figure minus what it had spent before (0.151.0). |
| `cost_source` | `harness` for a key run (the provider bills it), `notional` for a plan run (an API-equivalent figure, not a bill), `partial` when darius stopped the session after the run ended and no turn had reported since (the figure may be too low, 0.151.0), `none` when there is no figure. |
| `login` | `key` or `plan`. |
| `login_from` | Where the login order came from: `profile`, `workspace`, `global` or `built-in` (0.147.0). |
| `login_passed` | The sources the run passed over, as `{ source, reason }`; only when there was one (0.147.0). |
| `key` | The key's fingerprint, only for a key run. |
| `provider` | `anthropic`. |
| `model` | The model the profile asked for, when it named one. |
| `turns` | The harness's turn count, summed over all its results (0.151.0). |
| `duration_ms` | How long the harness process ran, as darius measured it (0.151.0; before, the harness's figure for its last turn). |
| `api_ms` | The harness's API time for this process (0.151.0). Absent after a resume of a session whose earlier line has no `session_api_ms`. |
| `results` | How many results the harness gave: one per turn end (0.151.0). |
| `session_id` | The harness session (0.151.0). |
| `session_total_usd`, `session_api_ms` | The raw figures the harness gave for its whole session (0.151.0). The next part of a resumed run subtracts them. |
| `stopped` | `after-run-end` when darius stopped the session because its run had ended (0.151.0). |
| `ended` | `clean` when the process ended with an exit code that is not 137, with no signal and no spawn error; else `killed` (0.151.0). |
| `limit_usd` | The spend limit the run got (`--max-budget-usd`). Every key run has one; a plan run only with `max_usd`. |

A resumed run writes one more `run.cost` line for the part after the resume. The run's cost is the
sum. Claude Code's `total_cost_usd` counts the whole session, also the part before a `--resume`.
It saves that total only when a process ends cleanly: by itself, or by its own SIGTERM handling
(exit 143). After a SIGKILL it saves nothing, also 5 s after the result. A resumed process starts
from the total of the last cleanly ended process of the session, or from 0 (measured on Claude Code
2.1.332, 2026-11-30). So since 0.151.0 the line of a resumed session holds the figure minus the
`session_total_usd` of the latest earlier line of the run and session that is not `ended: "killed"`
(a line without `ended` counts as clean; for a line without `session_total_usd`, its `cost_usd`).
With no such line, or for a fresh session, the baseline is 0. When the new figure is below the
baseline, the counter started again, and the line holds the figure itself. `api_ms` follows the same
rule. Lines before 0.151.0 are not rewritten: a run held and resumed before then counts its first
part twice. `darius run show` prints it in one line, and `run show --json` and `run list --json` have
`cost` (`{ usd, source }` or `null`), `login` and `key`.

## The budget

Before a key run starts, darius adds up the month's spend of the key: the `cost_usd` of every
`run.cost` line with its fingerprint since the reset day, in every workspace and in `_global`, from
every machine whose lines this machine has synced (the gate checks). A budget belongs to the key, not
to the machine or the workspace.

- From 80 percent, darius sends one alert per key and month, with the spend, the budget and the
  reset date. Once a device took it (`alert.sent` in `_global`), later batches do not queue it again.
- At 100 percent or more, the ritual skips as `budget-used-up`. darius writes one `key.blocked`
  line (reason `budget`, until the next reset) when no budget block is active, and that line sends
  one alert. The next rituals skip on the block without a new line.

When you unblock the key by hand, its runs go on until the reset. Only your own unblock does that:
it must come after the newest budget block of the period and after the newest budget change. When
you raise the budget, the block ends, and the key is blocked again when it spends the new budget.
Lowering the budget again, or setting it to 0 and back, never counts as an unblock.

### The spend limit of one run

Every key run gets a spend limit, and Claude Code stops the run there (`--max-budget-usd`). The limit
counts only the spend of that process, not the session's total before a resume (measured on Claude
Code 2.1.332, 2026-11-30):

- The default is 5 USD per key run.
- A profile's `max_usd` replaces the default. It can raise it or lower it (see `docs/marker.md`).
- When the key has a budget, the limit is never more than the budget left in this period,
  rounded down to the cent, and at least 0.01 USD. After your unblock at 100 percent, the budget
  left does not apply: you chose to let runs go on.
- A plan run gets a limit only when its profile sets `max_usd`.

The `run.cost` line records the limit in `limit_usd`. A run that hits it fails as `spend-limit`
(see "Why a run failed").

The limit has two honest gaps. Claude Code checks it after each turn, so one turn can pass it a
little. And runs that start at the same moment each get the whole budget left, because none of
them has spent anything yet. So the most a period can overshoot is about the number of parallel
runs times their limit.

## Why a run failed

When the harness ends a run without completing or holding it, darius reads its result and names
the reason. The run fails with that reason, the report says what happened and until when, and the
ledger line `run.completed` has `failure`.

darius reads only the structured fields of the harness's final result: `is_error`, `subtype`,
`terminal_reason`, `api_error_status` and `api_error_type`. It reads words (the plan limit, the
credit text) only from the `result` field, and only when the result is an API error. It never
reads the permission denials, the `errors` list, raw stdout or stderr, because they can hold what
the model wrote. A run that darius stopped at its timeout is never classified this way.

| Reason | When | What darius does |
|---|---|---|
| `key-rejected` | The provider refused the key (401 or 403) on a key run. | It checks the key once, live. When the check confirms the rejection, the key is blocked. |
| `no-credit` | An API error with HTTP 402 or a billing error, or an API error status with the words "credit balance is too low", on a key run. | The key is blocked (`no-credit`) for 24 hours. |
| `plan-limit` | An API error whose text is the plan limit with its reset words ("You've hit your weekly limit · resets Dec 2, 2am", or the 5-hour form). A bare "limit reached" is not. | It blocks this host's plan login until the reset (`login.blocked`), at most 8 days. |
| `rate-limit` | Another 429: too many requests for now. | Nothing is blocked. The next due run tries again. |
| `spend-limit` | The run reached its spend limit: Claude Code ends it with `subtype` `error_max_budget_usd` and `terminal_reason` `budget_exhausted`. The sentence is "The run stopped at its spend limit of N USD." | Nothing is blocked. |

darius reads the reset time of the plan limit in the host's time zone. When the text has no time
that darius can read, or a time in the past or more than 8 days ahead, the block holds for 60
minutes. While the plan login is blocked, every ritual
on this host that would use the plan skips as `plan-limit`, with the reset time in its words. The
block ends at the reset, or when you run `darius key unblock plan`.

Each block is one ledger line and one alert, not one per ritual that skips. A blocked key or login
never costs a model call: the skip comes before the harness starts.

## Skip reasons

| Reason | Meaning |
|---|---|
| `no-key` | The login order names `key` (in the profile, or in the workspace or global default), the key is the first source of the order or the only one left, and no key resolves for the project on this host. |
| `key-blocked` | The key is blocked: rejected by the provider, or no credit left. |
| `key-unreadable` | darius cannot read the key file: its mode, a broken file, or another machine's master key. |
| `budget-used-up` | The key spent its monthly budget. |
| `plan-limit` | The Claude plan login of this host is at its usage limit. |
| `no-plan` | This host has no Claude plan login (`claude auth status` reports not logged in). |
| `plan-auth` | The Claude plan login of this host failed authentication and waits until `darius key unblock plan` or 24 hours pass. |
| `no-login` | The login order names no source that the harness offers (0.147.0). |

With an order of two sources, a run skips only when neither can start, with the reason of the
first source. All eight are failing skips: the batch fails, and `darius run now --dry-run` names them. `no-key`,
`key-unreadable`, `no-plan` and `no-login` send one alert per host, ritual and day, as other failing skips do.
The other four (`key-blocked`, `budget-used-up`, `plan-limit` and `plan-auth`) send none: their block sent one.

## darius doctor

`darius doctor` has a "Keys" section. It lists each key of this host with its state and the
month's spend against its budget. It warns when rituals run unattended and no key resolves for
their project, while the plan login of this host is blocked, and when an operator default or a
profile of the marker in the current folder names the plan login and this host has none (it asks
`claude auth status` only then).
