# Marker v3: rituals in git

A marker with `v = 3` can define rituals and policies. `darius marker check` checks them, and the
run-due timer runs them (see "How a v3 marker runs"). Root `tz` is required. Hosts need 0.53.0 or
later before a v3 marker is committed.

```toml
# .darius.toml
v = 3
project = "acme-web"
max_mode = "act"
tz = "Europe/Berlin"
icon = "🎯"

[profiles.watch]
surface = "herdr"
permissions = "skip"

[defaults]
ritual = "watch"
follow_up = "watch"

[policies.read-only]
mode = "report"
may = [
  "Bash(cd tools)",
  "Bash(pnpm cli *)",
  "Bash(date *)",
]
hold = ['\bdeploy\b', '--confirm\b']
on_hold = "deny"

[rituals.daily-report]
title = "Daily site report"
cadence = "1d"
at = "07:00"
skill = "daily-report"
policy = "read-only"
timeout = "30m"

[rituals.weekly-audit]
title = "Weekly audit"
cadence = "1w"
from = "2026-10-05"
at = "09:05"
tz = "UTC"
skill = "weekly-audit"
mode = "act"
may = ["Bash(cd tools)", "Bash(pnpm cli *)"]
hold = ['\bdeploy\b']
notes = "Never push. Hand in a diff."
model = "opus"
max_turns = 200
```

Arrays may span lines. `'...'` is a literal string: nothing is escaped, so a regex keeps its
backslashes. A `'` inside one is not allowed.

`"""..."""` is a multi-line string, as in the TOML spec, for a long `notes` text. A newline right
after the opening `"""` is dropped. Other newlines stay. A backslash at the end of a line drops that
newline and the spaces before the next word. One or two quotes may sit inside; the string ends at
the first `"""` that is not escaped. Wrapping a value one way or the other never changes the
ritual's definition hash, because the hash covers the value. An unterminated one is an error that
names the line it opened on.

```toml
notes = """
Never push.
Hand in a diff.
"""
```

Root keys:

| Key | Rule |
|---|---|
| `v` | 1, 2 or 3. `tz`, `kinds`, `icon`, `[rituals.*]`, `[policies.*]` and `[email]` need 3. `[profiles.*]` and `[defaults]` need 2 or 3. |
| `project` | The project name. |
| `max_mode` | `off`, `report` or `act`. The ceiling for every ritual. A ritual with `mode = "act"` needs `max_mode = "act"`. |
| `tz` | Required when `v = 3`. An IANA zone name, such as `Europe/Berlin`. |
| `kinds` | Optional, needs `v = 3`. The kinds the darius store owns in this project. Exactly one of `["ritual"]` (the default), `["ritual", "vigil"]` or `["ritual", "vigil", "milestone"]`. |
| `icon` | Optional, needs `v = 3` (0.70.0). The workspace icon in the web app: one emoji, or a relative path to a `.svg`, `.png` or `.webp` file in the repo. |

`kinds` says which kinds the store owns in this project. `ritual` is always owned. `vigil` means the store owns this project's vigils, so `darius vigil` verbs act on the store and not on `.tracker/vigils/`. Only then do the vigil flags `--in 7d` (a due date counted from today), `--candle <severity>`, `--candle-deliver` and `--no-candle` work; without `vigil` they exit 2 with "unknown option". `milestone` means the store owns the whole tracker tree: milestones, specs, worklogs and the archive. Each list adds one kind to the one before, so no other list is valid, and a wrong list is a marker error.

An older darius refuses the unknown key `kinds`. Update every host before you commit the first marker with `kinds`. With `milestone`, `.tracker` in a checkout is a link to the store's working copy and `/.tracker` is in `.gitignore`. `darius onboard` adds the `kinds` line to a legacy repo; `darius init` writes it in a fresh one.

`icon` puts an icon next to the workspace name in the web app: in Places, in the Workspaces list
and in the phone top bar. Two forms are valid:

- One emoji: `icon = "🎯"`. Exactly one grapheme with a pictographic character, a flag such as
  `"🇩🇪"` or a keycap such as `"1️⃣"`. A ZWJ sequence such as `"👩‍👩‍👧"` counts as one. At most 16
  UTF-16 units.
- A path to an image in the repo: `icon = "assets/logo.svg"`. Relative to the repo root, with no
  leading `/` or `~`, no `..` or empty part, no backslash and no control character. At most 200
  characters. It ends in `.svg`, `.png` or `.webp`, in any case.

Anything else, such as two emoji, a word or an absolute path, is a marker error. The parser checks
the text only. The web checks the file before it shows it: the real path must stay inside the
checkout (a symlink out of the repo is refused), it must be a regular file of at most 64 KB, and its
first bytes must be a PNG, a WebP or an SVG that matches the extension. An SVG may start with a BOM,
an XML prolog and comments, but not a DOCTYPE. An image that fails a check shows no icon, and
`darius marker check` warns about it. An older darius refuses the unknown key `icon`. Update every
host to 0.70.0 or later before you commit the first marker with `icon`.

`[email]` (0.128.0, needs `v = 3`) names who gets this project's mail: its candle mails and its ritual
reports. It takes one key, `to`:

```toml
[email]
to = ["ops@example.com", "Web Team <web@example.com>"]
```

- `to` is a list of addresses, in the same form as `to` in `email.json`: `name@host`, or
  `Display Name <name@host>`. A repeated address counts once.
- The list replaces the host's default `to` for this project. `to = []` means no mail for this project.
  Without `[email]`, the project gets the host's default.
- The sending host reads the marker of its own checkout when it sends. It ignores the list while the
  marker has uncommitted changes, and then sends no mail for the project. The box mounts `.darius.toml`
  read-only, so a boxed run cannot choose its recipients.
- The list is never copied into the store. `darius marker check` prints `email: N recipients` (and
  `email_recipients` in the JSON), never an address. An error names the entry by its index, never by its text.
- **An address in the marker of a public repo is public.** For a public repo, keep the recipients in each
  host's `email.json`.
- An older darius refuses the unknown section `[email]`. Update every host to 0.128.0 or later before you
  commit the first marker with `[email]`.

See "Mail recipients per project" in the README.

`[rituals.<slug>]` takes a slug of lowercase letters, digits, `-` and `_` (at most 64, no dots):

| Key | Required | Rule |
|---|---|---|
| `title` | yes | Non-empty text. |
| `cadence` | no | `Nd`, `Nw` or `Nm`, such as `1d` or `2w`. Without it the ritual is on demand: only `run now` starts it. `at` and `from` need it. |
| `skill` | yes | The name of a skill in `.claude/skills/<skill>/SKILL.md`. The procedure is the skill; git holds no body. |
| `args` | no | Input for the skill, such as `args = "--site acme"`. One line, at most 256 characters, not empty. The run prompt passes it on under `## Arguments`, right after the skill. It is input, not procedure. It is part of the definition. |
| `anchor` | no | `due` (default) or `completion`. |
| `at` | no | `HH:MM`, 24 hour. In the ritual's `tz`, else the root `tz`. |
| `tz` | no | An IANA zone name. Overrides the root. |
| `from` | no | `YYYY-MM-DD`. The first date of the cadence grid. |
| `timeout` | no | `<N>m` or `<N>h`, from `1m` to `12h`. The budget of one run. |
| `profile`, `model`, `max_turns` | no | As on a v2 ritual. |
| `policy` | no | Names a `[policies.<name>]` table. Do not combine it with `mode`, `may`, `hold`, `on_hold` or `follow_up_may`. Its `notes` may be combined with it. |
| `mode` | no | `off` (default), `report` or `act`. Not above `max_mode`. |
| `may` | no | A list of Claude Code permission rules, such as `Bash(date *)` or an MCP tool name such as `mcp__some-server__get_thing`. A tool name may hold `-` after its first character. |
| `hold` | no | A list of regular expressions. Each must compile with the `u` flag. |
| `on_hold` | no | `stop` (default) or `deny`: what a `hold` match or a report-mode write verb does in a run. `stop` holds the run until a person answers. `deny` refuses that one call with a reason that names the pattern or the verb, and the run goes on; the model records the command as a needs-decision item. The command never runs either way. A run can still hold itself with `darius run hold`. |
| `notes` | no | Plain text, or a `"""` string. Keep it short: over 300 characters `marker check` warns. With a `policy`, the policy's notes come first, then a blank line, then these. |
| `may_extra` | no | Rules to add to the `may` of the named policy, or of the ritual's own `may`. Same rules as `may`. |
| `hold_extra` | no | Patterns to add to the `hold` of the named policy, or of the ritual's own `hold`. Same rules as `hold`. |
| `follow_up_may` | no | Rules only a follow-up run of this ritual may use, on top of `may` (0.69.0). Same rules as `may`. A follow-up gets them in its run files; a scheduled run never does. `hold` still wins over them. Use it for the writes an approved proposal needs. |
| `follow_up_may_extra` | no | Rules to add to the `follow_up_may` of the named policy, or of the ritual's own. |
| `follow_up` | no | `attended` (default) or `headless` (0.69.0). How a follow-up of this ritual runs: in a herdr tab, or headless without herdr, from the CLI and from the web page. |
| `candle_deliver` | no | The channels for the candles a run of this ritual lights (0.108.0): a list of `push` and `email`. `[]` means the app only. Absent means `["push"]`. A run cannot choose its own channel, so the marker does. `email` sends only on a host where `darius email set` has run. |
| `report_deliver` | no | `["email"]` (0.127.0): a complete run of this ritual mails its findings as a report, from the host that ran it. `[]` or absent means no report. `email` is the only value. It sends only on a host where `darius email set` has run; elsewhere the run completes and sends nothing, and `darius doctor` says so. A run cannot choose its own report or its recipients. See "Ritual reports by email" in the README. |
| `net` | no | `public` (default), `listed` or `none` (0.117.0). What a run in the box may reach on the network. See "Box keys". |
| `reach` | no | A list of `"host:port"` pairs (0.117.0). The hosts a run in the box may reach, also on a private address, and port 22. |
| `writable` | no | A list of paths (0.117.0), `~/...` or absolute. Extra folders a run in the box may write. |
| `ssh_agent` | no | `true` (0.117.0). Gives a run in the box the ssh agent. Leave the key out for no agent. |
| `tools` | no | A list (0.117.0) of `"gh"` and `"aws"` (0.124.0). Shows that login to a run in the box. |
| `sandbox` | no | `"off"` (0.124.0). Runs this ritual outside the box on a box host (`[run] sandbox = "box"`, or no key: the default since 0.132.0). See "Box keys". |

`[policies.<name>]` takes `mode` (required), `may`, `hold`, `notes`, `on_hold` and `follow_up_may`, with the same rules.
A policy's `on_hold` applies to every ritual that names the policy.
`may_extra` and `hold_extra` only add. The effective `may` is the base `may` and then the
extra rules; `hold` works the same way. A rule that is already there appears once. An extra can
never remove a rule, so a ritual never has fewer `hold` patterns than its policy. The mode stays
the base mode. The run, reconcile and the web all use the effective lists.
Unknown keys and sections are errors that name the file and line.

Check a marker before you commit it:

```bash
darius marker check          # the marker at or above the working directory
darius marker check ../repo  # the marker in another checkout
darius marker check --resolved daily-report  # the effective policy of one ritual
```

It prints `ok: v3, 2 rituals, 1 policies`, or the first error as `file:line: message` and exit 1.
A ritual whose skill file `.claude/skills/<skill>/SKILL.md` is missing in this checkout is an
error too (exit 1): the timer would skip it as `skill-missing`. Warnings do not change the exit
code: a policy no ritual uses, a v3 marker with no rituals, two rituals that share most of their
`hold` patterns (at least 5 in the shorter list, 80 percent of it in the other), and a `notes` text
over 300 characters. The overlap warning reads `[rituals.a] and [rituals.b] share 5 of 6 hold
patterns: factor into [policies.<name>] with hold_extra`, once per pair, and skips two rituals that
name the same `policy`. The notes warning says procedure belongs in the skill and rules in `hold`.
A hold pattern with a literal shell operator outside a character class (`\|`, `;` or `&&`)
gets a warning too (0.66.0). Since 0.66.0 the gate matches a pattern against each command of a
line apart, so such a pattern cannot span commands. It still matches a line that is read whole:
one where a command may run code from its arguments, such as a pipe into `bash` or `sh`, or a
line the shell split refuses. A class such as `[^|;&]` or `[;&|(]` is fine. Each pattern is
reported once, at the policy that holds it, or at the ritual for its own `hold` and `hold_extra`.
`--resolved <slug>` prints `mode:`, then `on_hold: deny` when the policy sets it, then
one `may:`, one `hold:` and one `follow_up_may:` line per entry, each list sorted. An inline policy and a factored
one print the same lines. Since 0.146.2 it ends with `login:` and `max_usd:`, the `login` and `max_usd` of the
ritual's profile, or `not set (...)` with what a run does then; a `login` list prints as `plan, key`. In `--json` they are `login` (a string or a list) and `max_usd` (null
when not set), and `profile` names the profile that applies. The key store is never read. `darius link --list` adds `v3 (N rituals)` to a linked v3 checkout.

Every host must run 0.56.0 or later before a marker uses `may_extra` or `hold_extra`, and 0.57.0
or later before it uses `args` or a `"""` string, 0.66.0 or later before it uses `on_hold`, and
0.69.0 or later before it uses `follow_up_may`, `follow_up_may_extra` or `follow_up`, 0.108.0
or later before it uses `candle_deliver`, and 0.127.0 or later before it uses `report_deliver`:
an older host refuses an unknown ritual key, and it cannot read a mirrored item that has `args`,
`on_hold`, `follow_up_may`, `follow_up`, `candle_deliver`, `report_deliver` or a note with a newline.

## Profile login and spend keys

Two keys of a `[profiles.<name>]` table (0.146.0, needs `v = 2` or `3`) choose how a run logs in
and what one run may spend. See `docs/keys.md`.

| Key | Type | Default | Rule |
|---|---|---|---|
| `login` | `"key"`, `"plan"`, or a list of both in either order | absent | `"key"`: the API key darius stores for the project, and no run without one (`no-key`). `"plan"`: the harness's own login, the Claude plan, never a key. A list (0.147.0) such as `["plan", "key"]` is a login order: the run takes the first source that can start now and passes over the others. Absent: the operator's default for the workspace, else the global one (`darius login set`), else the key when one resolves, else the plan, with a warning. An empty list, a repeated source, an unknown source, a source the harness does not offer, or any other value is a marker error. |
| `max_usd` | US dollars above 0 | absent | The most one headless run may spend. Claude Code stops the run there (`--max-budget-usd`), and the run fails as `spend-limit`. A whole number such as `2`, or a quoted decimal such as `"0.50"`. Anything else is a marker error. Absent: a key run gets 5 USD, a plan run no limit. It raises or lowers the 5 USD of a key run. When the key has a budget, the limit is never more than the budget left in this period. Runs that start at the same moment each get the whole budget left, so the overshoot is bounded by the number of parallel runs times the limit. See `docs/keys.md`, "The spend limit of one run". |

```toml
[profiles.cheap]
model = "haiku"
login = "key"
max_usd = "0.50"

[profiles.on-plan]
login = "plan"

[profiles.plan-first]
login = ["plan", "key"]   # the key only while the plan login is at its limit
```

Only the marker sets them, not `darius profile add`, so the login of a ritual is in a reviewed
commit. A profile's `args` may not hold `--max-budget-usd`. An older darius refuses the unknown
keys. Update every host to 0.146.0 or later before you commit a marker with them, and to 0.147.0 or
later before a `login` holds a list.

## Profile watch

One more key of a `[profiles.<name>]` table (0.148.0, needs `v = 2` or `3`) gives a headless run a
viewer in an hc terminal. See "Surfaces" in `docs/concept.md`.

| Key | Type | Default | Rule |
|---|---|---|---|
| `watch` | `"hc"` or `"off"` | absent | `"hc"`: next to a headless run darius starts `darius run watch <run>` in an hc terminal, and the run stays as it is. `"off"`: no viewer. Absent: the operator's default for the workspace, else the global one (`darius watch set`), else `off`. It has an effect only when the run's surface is `headless`, after any fallback; on `hc` and `herdr` it is ignored. Any other value is a marker error. |

```toml
[profiles.viewed]
surface = "headless"
watch = "hc"
```

A store profile takes it too (`darius profile add|set <name> --watch hc|off`). An older darius
refuses the unknown key, in the marker and in a store profile. Update every host to 0.148.0 or later
before you commit a marker with `watch`, or set it on a store profile.

## Box keys

Six ritual keys set what a run gets when the host runs it in the box (`[run] sandbox = "box"` in `config.toml`, or no `sandbox` key there: the box is the default since 0.132.0; see the README and "The box" in `docs/concept.md`). On a host with `off` or `mask` they have no effect. They are part of the ritual's definition. A run cannot change them: the box mounts `.darius.toml` read-only.

| Key | Type | Default | Rule |
|---|---|---|---|
| `net` | `"public"`, `"listed"` or `"none"` | `"public"` | `public`: public addresses, plus `reach` and the harness hosts. `listed`: only `reach` and the harness hosts. `none`: only the harness hosts. Any other value is a marker error. |
| `reach` | list of `"host:port"` | none | Each entry is a host name, an IPv4 address in dotted decimal, or an IPv6 address in brackets, then a port from 1 to 65535. Lower-cased and de-duplicated. A host on a private address (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7) is reachable only through an entry. Port 22 to any host needs an entry, in every `net` mode. Loopback is a marker error. An entry on port 22 also gives the run the ssh agent; an entry on another port does not (0.124.0). |
| `writable` | list of paths | none | Each path starts with `~/` or `/`, with no `..`. Added to the host's `[box] writable`. A path in or holding the darius store or config, `~/.claude`, `~/.ssh`, a shell rc file, `~/.local/bin`, git config, `/tmp`, `/run` and the like is a marker error. `~/.cache` itself is refused too: name a folder in it. A path that is a PATH entry of the runner is refused at launch. So is a path that holds a `.git`, `.claude`, `.darius.toml`, `.mcp.json` or bare repo: the box keeps those read-only only in the work dir, and the error names the one it found. A path that does not exist is left out. |
| `ssh_agent` | `true` | absent | Binds the ssh agent socket into the box without a `reach` entry on port 22. Use it for ssh on another port, such as `reach = ["git.example.com:2222"]`. `false` is a marker error: leave the key out. |
| `tools` | list of `"gh"`, `"aws"` | none | `"gh"` leaves `~/.config/gh/hosts.yml` visible. `"aws"` (0.124.0) leaves `~/.aws/credentials` visible, so a tool that calls S3 through the AWS SDK or CLI works. Without the name the box masks that file. Any other name is a marker error. |
| `sandbox` | `"off"` | absent | `"off"` (0.124.0) takes this ritual out of the box. On a box host it runs as on an `off` host: no box and no mask. It skips the box check gate, and its `run.log` gets the line `box: off for this ritual by the marker`. Any other value is a marker error. |

The harness API hosts (for Claude Code: `api.anthropic.com` and its login hosts, port 443) pass in every `net` mode, and never to a private address.

A tool only changes the mount. The gate still refuses the run's own `Read` of the file, and a
shell line that names it, so only a child process such as `gh` or the AWS SDK opens it. The box
masks `~/.aws/credentials` only. `~/.aws/config` is not masked. A file that
`AWS_SHARED_CREDENTIALS_FILE` or `AWS_CONFIG_FILE` names elsewhere is not masked either, and
the box passes those variables only when the profile's `env_pass` names them. The tool must
reach its host through the box proxy, so it must honor `HTTPS_PROXY`.

```toml
[rituals.dep-audit]
title = "Dependency audit"
cadence = "1w"
skill = "dep-audit"
net = "listed"                        # no public network
reach = ["registry.example.com:443"]  # the one host it needs

[rituals.staging-notes]
title = "Notes from the staging host"
cadence = "1d"
skill = "staging-notes"
reach = ["staging.example.com:22"]    # ssh to this host only; the agent is bound
writable = ["~/.cache/acme-tool"]     # one folder, not ~/.cache

[rituals.issue-triage]
title = "Issue triage"
cadence = "1d"
skill = "issue-triage"
tools = ["gh", "aws"]                 # the run may use the gh and AWS logins
ssh_agent = true                      # the agent, with no reach entry
```

A run in the box cannot commit, because `.git` is read-only. A ritual that changes files writes them in the work dir and hands in the diff.

Some rituals cannot run in the box at all, for example one that commits and pushes through git
hooks that start a test database in containers. Opt such a ritual out with `sandbox = "off"`:

```toml
[rituals.release-notes]
title = "Release notes"
cadence = "1w"
skill = "release-notes"
mode = "act"
sandbox = "off"                       # this ritual never runs in the box
```

The opt-out is the operator's, in a reviewed commit. The box mounts `.darius.toml` read-only, so a
run in the box cannot add the key for a later run. `darius ritual list` shows `sandbox=off`, and
the run's start line and `darius run show` say that the run did not start in the box. The other
box keys do nothing for such a ritual. Its runs keep only the gate, as on an `off` host.

Every host must run 0.117.0 or later before a marker uses these keys, and 0.124.0 or later before
it uses `"aws"` in `tools` or `sandbox`: an older host refuses the unknown key or name. Host-wide settings live in
`config.toml` under `[box]` (see the README).

## Factor shared rules

`darius marker factor` shows the fix for the overlap warning:

```bash
darius marker factor          # print a summary and a diff; write nothing
darius marker factor --write  # write .darius.toml; never runs git
```

It groups rituals with an inline policy (no `policy = "<name>"`) and no `follow_up_may` that have the same mode and
the same `on_hold`, and pass the overlap rule above. A group's `on_hold = "deny"` moves into its
new policy table. A group is every ritual linked to another by that rule, in file
order, with at least 2 rituals. The shared `may` and `hold` rules (the ones every member has) go
into a new `[policies.<mode>-base]` table, placed right before the first member's table. Each
member then names that policy and keeps only its own rules in `may_extra` and `hold_extra`. Its
`mode` line goes, because the policy holds the mode. Its `notes` stay on the ritual. Rituals
that already name a policy are never touched. The names are placeholders (`report-base`,
`report-base-2`, ...): rename them by hand. Comments, key order, blank lines and every other table
stay byte for byte.

Before it prints anything, it parses the proposed file and compares every ritual with the
current one: every field, the mode, the sorted `may` and `hold`, and the notes. Any difference
exits 1 and writes nothing. It also exits 1, naming the ritual, for a layout it does not edit: a
table written in two places, a key set twice, or a comment inside or after a moved value. Nothing
to group prints `nothing to factor`. `--write` refuses (exit 2) a marker that is not v3, fails
`marker check`, or has uncommitted changes. After a write, check each ritual with
`darius marker check --resolved <slug>` and commit. The resolved lists keep their entries but may
change order, so the next reconcile can report a factored ritual once as updated.
`--json` prints `{ ok, groups: [{ policy, rituals, may, hold }], proposed, diff, written, file }`.

## One skill, many rituals

Keep the procedure in the skill and the differences in the ritual:

- Variation is `args`. Two rituals may name one skill with `args = "--site acme"` and
  `args = "--site other"`.
- Chaining is two rituals. Step B runs on its own schedule or by hand after step A.
- A wrapper skill is for the case where step B needs the output of step A in the same session.
  Then list the union of the `may` rules of both steps on the ritual, so review sees what the
  wrapper may do.

## Orders

`[orders]` (0.155.0) turns on orders for the workspace: `darius order add` and `darius order
continue` (see "Orders" in [`concept.md`](concept.md)).

```toml
[rituals.djinn]
title = "Djinn"
skill = "djinn"
mode = "act"
may = ["Bash(pnpm test *)", "Read", "Write", "Edit"]

[orders]
ritual = "djinn"   # an on-demand ritual (no cadence) in mode act
base = "main"      # optional: where a new worktree starts; default: the checkout's HEAD
per_day = 20       # optional: at most this many order add plus order continue per day
```

- `ritual` names a `[rituals.<slug>]` table of the same file. It must have no cadence, and its
  effective mode must be `act`. Its skill, policy, profile, model, max_turns, timeout, net and
  host are what every order run uses. There is no second policy format.
- `base` is a branch name. `per_day` is a whole number from 1 to 1000.
- A missing ritual, a cadence, a mode below act, an unknown key or a bad value is a marker error
  with its file and line. `[orders]` needs `v = 3`. A host older than 0.155.0 refuses the section,
  so update every host first.
- The order ritual runs only for an order, in the order's worktree. `darius run now` of it skips as
  `order-only`.

## How a v3 marker runs

The timer fires every 15 minutes at `*:05/15` (:05, :20, :35, :50). A ritual with `at = "07:00"`
starts at the first tick after 07:00 in its zone. A host that was off starts it at its first tick
after boot. Before it judges a project, `run-due` reconciles the checkout's marker into the store:
each `[rituals.<slug>]` becomes a store item that mirrors git. You can do the same by hand:

```bash
darius ritual reconcile             # mirror this checkout's marker into the store
darius ritual reconcile --dry-run   # say what would change, write nothing
```

In a v3 project the file owns the ritual. `ritual add` is refused. `ritual set` changes only
`--host`, `--owner`, `--agent`, `--tag` and `--due`. For any other flag it names the file and line
to edit. `ritual retire` is refused for a repo ritual: remove the table and commit, and the next
reconcile retires it. A retired slug stays retired. Use a new slug if you want it back.
A store ritual that the marker does not name is `unmanaged`: it never runs from the timer.

### Two hosts

Each host reconciles from its own checkout. A host reconciles only when its checkout is at or
after the commit the store was last reconciled from, by another host. A host that moved its own
checkout (a rebase, an amend, another branch) reconciles as before, and says so once. A host that has not pulled yet
writes nothing: it does not adopt, change or retire a ritual. Its timer skips the project's
rituals as `checkout-stale`, and the report and `darius doctor` say so:

```text
the checkout of acme-web is older than the marker the store holds (reconciled on host-a at 0123456789ab): pull it
```

Pull the checkout, and the next reconcile goes on. darius compares commits with local git only. It
needs no network, and it never pulls for you. If git fails, or the checkout is not in git,
reconcile works as before.

If you rebased or force-pushed the commit the store was reconciled from, no checkout can catch
up with it. Then reconcile from the checkout you trust:

```bash
darius ritual reconcile --force     # reconcile from this checkout anyway; it may retire rituals
```

A run cannot use `--force`. The timer never uses it.

## Move a project to v3

`darius ritual export` builds a v3 marker from the store rituals of a v2 project. It never commits.

```bash
darius ritual export             # print the v3 marker to stdout
darius ritual export --write     # write .darius.toml and the skill files in the linked checkout
```

It keeps the root keys, `[profiles.*]` and `[defaults]` of the current marker as they are, sets
`v = 3`, and adds `tz` with this host's zone. It adds one `[rituals.<slug>]` per active or paused
ritual. It leaves out retired rituals and never writes `host`. A ritual with no skill gets
`skill = "<slug>"`, and its body becomes `.claude/skills/<slug>/SKILL.md`. Policies are written
inline; you can move them into `[policies.<name>]` by hand. If `.claude/skills/<slug>/SKILL.md`
already exists in the checkout, it stays, and the store body becomes the skill `<slug>-ritual`
instead, with a warning.

Export stops with exit 2 when a slug has a dot or is not a v3 slug,
or when a `may` or `hold` value would not pass `marker check`. `--write` also stops when
`.darius.toml` or a target skill file has uncommitted changes, when the marker is already v3, or
when a target skill file exists (including `<slug>-ritual` after a `<slug>` collision).

1. Run `darius ritual export` and read the result. Rename any slug it refuses.
2. Run `darius ritual export --write` in the linked checkout of `acme-web`.
3. Run `darius marker check`. Review the files, commit and push.
4. On each host that runs the timer, pull the commit and run `darius ritual reconcile`.

A ritual's `timeout` replaces the unit's `--timeout` for that run, and the lease follows it.
`run-due` skips a ritual, and says why in its report:

| Skip | Meaning | Fails the batch |
|---|---|---|
| `marker-invalid` | `.darius.toml` does not parse. Every ritual of the project skips. | yes |
| `marker-dirty` | `.darius.toml` has uncommitted changes. `run now` warns and runs instead. | yes |
| `skill-missing` | `.claude/skills/<skill>/SKILL.md` is not in the checkout. | yes |
| `skill-dirty` | `.claude/skills/<skill>/` has uncommitted or untracked files. Only that ritual skips. `run now` warns and runs instead. | yes |
| `not-in-marker` | A store ritual that a v3 marker does not name. | no |
| `lease-held` | Another host holds the ritual lease. Exit 0. | no |
