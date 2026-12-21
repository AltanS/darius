# darius

> **Warning: darius is highly experimental. Use it at your own risk.**
>
> - A lot will change. Commands, config keys, file formats, and the store layout can break
>   between releases, with little or no notice.
> - Expect bugs and missing parts. Some features are half built.
> - darius runs agents without a human present. Those agents can change files and run commands.
>   Read what a ritual does before you let it run unattended.
> - Back up your data. Do not depend on darius for anything you cannot afford to lose.
> - The software comes with no warranty. See [License](#license).

A workflow scheduler, speakable durable Djinn platform, and project tracker for agent-driven work.
It tracks milestones, specs, recurring rituals, one-shot vigils, and keyed Candles, and keeps a
human operator in control of decisions and spend.

## Two coexisting generations (v0.178.0)

**darius v2 (Control Plane, Djinns, MCP Server, and `darius console`)** is the central PostgreSQL 17
platform under `src/v2/` and `sql/v2/`:

- **Control Plane and central scheduler:** one PostgreSQL 17 database (`001` through `008`
  migrations) owns shared workspaces, vaulted provider keys, paired API tokens (with expiry and
  one-tap revocation), trusted model overrides, Djinns, runs, encrypted Run Journals, WebAuthn
  passkeys, short-lived QR approval handoffs, global operator audits, Candles, and tracker tables.
  One central single-dispatch scheduler queues idempotent runs (`job:<id>:<nextDueAt>`), preventing
  double-runs across connected Machine Workers (`GET /v2/workers`), and flushes immutable events to
  S3 as ZSTD Parquet (`POST /v2/memory/flush`).
- **Fail-closed model routing and live discovery:** neutral tiers (`fast`, `balanced`, `deep`,
  `default`) auto-route across configured keys, while concrete pins fail closed and light a
  `missing-key:<provider>` Candle until you add a key or approve a trusted override. `GET /v2/models`
  discovers live chat models directly from Anthropic, Gemini, OpenAI, and OpenRouter using vaulted
  keys inside the Control Plane.
- **Zero-dependency MCP server (`POST /v2/mcp` and `darius mcp`):** shares one JSON-RPC 2.0 catalog
  across remote Streamable HTTP and local stdio (`darius mcp [--project <name>] [--url <url>]
  [--remote-only]`). Exposes 43 `read` and `order` tools (local and remote tracker operations,
  umbrella discovery, Work Loop verbs, scheduled jobs, Djinns, read-only DuckDB memory and S3 event
  flushes, SEP-3415 MCP events, and one-way lossless `darius_v2_push_tracker`), plus all 16
  canonical Darius skills (including `migrate-v2`) via `darius_skills_list` / `darius_skill_get`,
  MCP Resources (`darius://skills/<slug>`), and MCP Prompts (`migrate-v1-to-v2`, `work-loop`,
  `triage-candles`, `umbrella-discovery`, `crystal-compile`, and `darius-<slug>`). Human-only
  `approve` actions are never exposed over MCP.
- **Interactive `darius console`, QR handoffs, and `/v2/ui`:** run `darius pair` or `darius vault
  push` for one-scan phone QR device pairing (zero-wire hash activation, `read`/`order` only,
  revocable from `/v2/ui/settings/models`) and encrypted credential staging. Run `darius console`
  for a terminal UI with slash commands (`/`, `/status`, `/auth`, `/model`, `/ws`, `/candles`,
  `/workers`, `/memory`, `/djinn`), automatic QR handoff fallback on non-approver hosts, live model
  pickers, and plain-text Master Djinn chat, or use `darius console --exec` for ANSI-free scripting.
  The zero-CDN Lut Gholein Automation Dashboard (`/v2/ui`) serves fleet status, phone-first
  Approvals (`/v2/ui/approve` with 1-second hold-to-confirm and header bar pending counts), Djinns,
  Paired Device Tokens & WebAuthn passkeys (`/v2/ui/settings/models`), Adopt/Create workspace
  registration (`?adopt=<slug>`), and Milestone Finder.
- **Zero-secret Machine Workers and World Continuum:** Machine Workers (`bun src/v2/worker/main.ts`)
  connect over `/v2/ws/worker` with 25-second heartbeats, repo-affinity routing, fail-closed
  rootless OCI (`container`) or `microvm` sandboxes, Control Plane LLM proxy turns
  (`/v2/worker/llm-step`, zero raw keys on workers), AAD-encrypted Run Journals (`resume`/`fork`/
  `thaw`), `exit 75` pinned fast paths, 3-level causal taint (`$h:...` handles, `darius/tainted/...`
  branches), and single-use human-approved write execution.
- **v2 guides:** [v2 Architecture](docs/v2/architecture.md),
  [Bay Deployment](docs/v2/bay-deploy.md), [Cutover Checklist](docs/v2/cutover.md), and
  [Bay Manifest Example](deploy/bay.toml.example).

**darius v1 (CLI, local store, and S3 bucket sync)** stays active and backwards compatible until
operator-approved cutover. Everything below documents the v1 CLI, S3-synced store, unattended
Claude Code runner, bubblewrap box, and React Router web app. Rituals, vigils, runs, sync,
snapshot backups, legacy `.tracker/` import, the terminal UI, and the v1 web app (`/all`,
`/machines`, `/workspaces`) all keep working. Since 0.67.0 a project can keep its whole tracker
tree in the darius store, and `darius onboard` moves a repo there. The v1 design record lives in
[`docs/concept.md`](docs/concept.md).

## The words darius uses

The full list is in [`docs/glossary.md`](docs/glossary.md). It also gives the web words. The CLI
says project and host. The web app says workspace and machine. They are the same things.

- **Project**: one tracked repo. Its name comes from `.darius.toml`. The web app says **workspace**.
- **Ritual**: recurring work that darius starts by itself, on a schedule, such as "write the daily
  report at 07:00". A skill holds the steps. darius starts a headless Claude Code session, a
  **djinn**, to perform it. One execution is a **run**.
- **Vigil**: a one-time check that waits for a date or an event, such as "check the logs after the
  first real batch". You close it with a verdict.
- **Held run**: a run stops when it reaches something the ritual's `hold` list names. It asks you.
  You answer in the terminal UI, and the run goes on. The web app says the run "waits for your
  answer".
- **Candle**: a problem that needs you, such as a vulnerable dependency. A run or a script lights it by
  key. It stays open until you answer it, accept it or it goes out.
- **Policy**: the limits of a ritual. It sets the mode (`off`, `report` or `act`), the commands the
  run may use (`may`), and the patterns that stop it (`hold`).
- **Key**: an API key that darius stores on one host and hands to the runs that need it. A key can
  have a monthly budget. See [API keys for runs](#api-keys-for-runs).
- **Store**: darius's own state. It lives outside your repo, in `~/.local/share/darius`.
- **Bucket**: an S3-compatible bucket that you run. The store of every host syncs through it.
- **Host**: one machine that runs darius. Each host has its own copy of the store. The web app says
  **machine**.

## What it looks like in use

The example below is one project, `acme-web`, on one host, `host-a`. It shows what you commit and
what stays on the machine.

### In the repo

```text
~/projects/acme-web/
├── .darius.toml                 # committed: project name, time zone, kinds, rituals, policies
├── .claude/skills/              # committed: one folder per ritual procedure
│   ├── daily-report/SKILL.md    #   the steps of one ritual
│   └── weekly-audit/SKILL.md
└── src/ ...                     # your own code
```

Git holds the definition of the work. A ritual is a table in `.darius.toml`. Its procedure is the
skill file. Review both like code, in a pull request.

Where the tracker lives depends on `kinds` in `.darius.toml`. The block above is a project with
`kinds = ["ritual", "vigil", "milestone"]`: the milestones, specs, worklogs and archive are in the
darius store, and the checkout has no `.tracker` path at all. `darius root` prints where the tree
is. Verbs take a spec path as `M12-checkout-redesign/01-cart-page.md`, as the old
`.tracker/M12-checkout-redesign/01-cart-page.md`, or as the absolute path in the store. Nothing of
the tree is in git. A repo without that `kinds` line keeps a real `.tracker/` folder in git, which
the vendored code reads and writes. That mode is deprecated.
`darius onboard` moves such a repo (see [Move a repo's tracker into the store](#move-a-repos-tracker-into-the-store)).
The `/darius-*` skills and the `darius` command do the work that the old `tracker` plugin did.

### On the host (never in git)

```text
# The app: one clone per release
~/.local/
├── bin/darius                      # link to the installed release
└── opt/darius/
    ├── current -> versions/v0.61.0 # the live release
    └── versions/                   # one shallow clone per release

# The store: this host's state, synced through the bucket
~/.local/share/darius/
└── acme-web/                       # one folder per project
    ├── items/
    │   ├── rituals/                # each ritual, mirrored from .darius.toml
    │   └── vigils/
    ├── tracker/                    # the tracker tree, when kinds lists milestone
    ├── runs/<id>/                  # per run: prompt, policy, findings
    ├── ledger/host-a/              # the log of what happened, in chunks
    ├── blobs/                      # older versions and large outputs
    └── sync.json                   # what this host pulled from the bucket

# The daily backup of the store
~/.local/share/darius-snapshots/
└── darius-host-a-<time>.tar.gz

# Host settings
~/.config/darius/
├── config.toml                     # host name, [remote] bucket, timers
├── credentials                     # this host's bucket key (mode 0600)
├── keys/                           # API keys, sealed, and the master key (mode 0700), from `darius key`
└── links.toml                      # project -> checkout, from `darius link`, removed by `darius unlink`

# Claude Code files, written by `darius skill install`
~/.claude/
├── skills/
│   ├── darius/SKILL.md             # teaches a session the darius commands
│   └── darius-work/SKILL.md        # one of 12 procedure skills
```

### A normal day

1. You write a ritual in `.darius.toml` and its skill in `.claude/skills/`. You run
   `darius marker check`, then commit and push.
2. On each host, pull the commit. The run-due timer fires every 15 minutes. Each time, it copies
   the marker's rituals into the store first. You can do that by hand with
   `darius ritual reconcile`.
3. At 07:00 the timer finds `daily-report` due. It starts a headless Claude Code session in
   `~/projects/acme-web`, and the session follows the skill.
4. The run writes its findings to `runs/<id>/`. If it reaches a `hold` pattern, it stops and
   waits for you.
5. You open the terminal UI (`darius`) or the web page, read the findings, and answer held
   questions. `darius due` shows what is due now.
6. The sync timer pushes the result to the bucket, so `host-b` sees it too.

## Quick start (one host, no bucket)

You need darius installed (step 1 of [Install](#install)) and a git repo. Sync needs a bucket, but
everything below works without one.

Runs start in the box by default: darius's own sandbox, built on bubblewrap (`bwrap`). Install
bubblewrap first, and allow unprivileged user namespaces. Then run `darius box check` once. On a host
where the box cannot work, every run skips as `box-broken` and never starts unboxed. To run without
the box on a host, set `[run] sandbox = "off"` in `~/.config/darius/config.toml`. See
[Unattended runs: the box](#unattended-runs-the-box).

```bash
cd ~/projects/acme-web
darius init                 # writes .darius.toml, links this checkout, makes the tracker tree in the store
mkdir -p .claude/skills/daily-report   # then write the steps in SKILL.md inside it
```

Add a ritual to `.darius.toml`:

```toml
[rituals.daily-report]
title = "Daily site report"
cadence = "1d"
at = "07:00"
skill = "daily-report"
mode = "report"
```

```bash
darius marker check                    # prints ok, or the first error with its line
git add .darius.toml .claude && git commit -m "add the daily report ritual"
darius run now daily-report --dry-run  # show what a run would do
darius run now daily-report            # run it once, now, in a headless Claude Code session
darius due                             # what is due now
```

From here the run-due timer starts the ritual every day at 07:00. Add a bucket later to share the
store between hosts (steps 2 and 3 of [Install](#install)).

## Contents

- [Two coexisting generations (v0.168.0)](#two-coexisting-generations-v01680)
- [The words darius uses](#the-words-darius-uses)
- [What it looks like in use](#what-it-looks-like-in-use)
- [Quick start](#quick-start-one-host-no-bucket)
- [Install](#install), [Update](#update), [NixOS and Nix](#nixos-and-nix), [API keys for runs](#api-keys-for-runs)
- [Link a repo](#link-a-repo), [Move a repo's tracker into the store](#move-a-repos-tracker-into-the-store)
- [Milestones, specs and tasks](#milestones-specs-and-tasks), [Vigils](#vigils), [Runs](#runs), [Candles](#candles), [Inbox and digest](#inbox-and-digest), [Worktrees](#worktrees), [Exit codes](#exit-codes)
- [Commands](#commands)
- [Develop](#develop)
- More: [v2 Architecture](docs/v2/architecture.md), [v2 Bay Deploy](docs/v2/bay-deploy.md), [v2 Cutover](docs/v2/cutover.md), [Backups](docs/backups.md), [Marker reference](docs/marker.md), [v1 Design](docs/concept.md)

## Requirements

Node 22.6+ or [Bun](https://bun.sh), and git. No build step and no runtime dependencies. On Nix,
the flake supplies its own runtime (see [NixOS and Nix](#nixos-and-nix)).

Runs need bubblewrap (`bwrap`) and unprivileged user namespaces, because they run in the box by
default (0.132.0). Without them, set `[run] sandbox = "off"` on the host (see
[Unattended runs: the box](#unattended-runs-the-box)).

## Install

One host runs the bucket. Every host runs the CLI and the timers. Each tracked repo gets a
small committed `.darius.toml`, and each host links its checkout once (see
[Link a repo](#link-a-repo)).

darius installs the same way on every host, including NixOS: as an app in `~/.local/opt/darius`.
A release is a git tag. Each installed release is a shallow clone in `versions/vX.Y.Z/`, and the
symlink `current` names the live one. `~/.local/bin/darius` points to `current/bin/darius`.

1. Install the newest release. `scripts/install.sh` clones it, links `~/.local/bin/darius`,
   writes a config skeleton to `~/.config/darius/config.toml`, creates the store dir
   `~/.local/share/darius`, and enables the units: sync every 15 minutes, the vigil sweep daily
   at 06:30, run-due every 15 minutes at :05/15, and the web page. Its last lines say what to do next:
   `darius init` in each repo, and `darius skill install` when no Claude Code plugin teaches
   darius yet.

   ```bash
   bash <(curl -fsSL https://raw.githubusercontent.com/AltanS/darius/main/scripts/install.sh)
   ```

2. On the bucket host only, start SeaweedFS. It runs as the user unit `darius-seaweedfs.service`
   (rootless podman) and listens on `127.0.0.1:9910` and the tailnet address, never on `0.0.0.0`.
   It creates one key per host. This host's key goes to `~/.config/darius/credentials` (mode 0600).
   Name other hosts in `DARIUS_CLIENT_HOSTS`. Their keys go to
   `~/.config/darius/keys/<host>.credentials`. A rerun never rotates a key.

   ```bash
   DARIUS_CLIENT_HOSTS="host-b host-c" ~/.local/opt/darius/current/scripts/seaweedfs-install.sh
   ```

3. Add a `[remote]` table to `config.toml`. Then create the bucket:

   ```toml
   [remote]
   endpoint = "http://127.0.0.1:9910"   # other hosts: http://<bucket host tailnet ip>:9910
   bucket = "darius"
   region = "us-east-1"
   path_style = true
   allow_http = true                     # only for loopback or 100.64.0.0/10
   sse = true
   credentials = "~/.config/darius/credentials"
   ```

   ```bash
   darius setup --remote
   ```

Another host (here `host-b`, with `host-a` as bucket host) needs its key and config.
Then push the install from a host that runs darius. On `host-b`:

```bash
# 1. copy its key from the bucket host
mkdir -p ~/.config/darius && scp host-a:.config/darius/keys/host-b.credentials ~/.config/darius/credentials && chmod 600 ~/.config/darius/credentials
# 2. write its config, pointing at the bucket over the tailnet
printf '%s\n' 'host = "host-b"' '' '[notify]' 'webhook = ""' '' '[remote]' 'endpoint = "http://100.64.1.10:9910"' 'bucket = "darius"' 'region = "us-east-1"' 'path_style = true' 'allow_http = true' 'sse = true' 'credentials = "~/.config/darius/credentials"' > ~/.config/darius/config.toml
```

Then, on `host-a`:

```bash
darius update --hosts host-b   # installs host-a's version on host-b, over your SSH
```

### Units per host

`[setup] units` in `config.toml` selects the units a host runs. Without this key it runs all of
them. A sync-only host sets one:

```toml
[setup]
units = ["sync"]   # any of "sync", "vigil-sweep", "run-due", "web", "snapshot"
```

`darius setup --systemd` enables the listed units. It disables and removes the others, but
touches only the unit files it wrote. `darius update` reruns it, preserving your choices.

### Mirror every project on a host

A host syncs the projects it has. To make it copy every project in the bucket, set `[sync] mirror`
in `config.toml`. It is off by default, and a host with no `[sync]` table lists nothing.

```toml
[sync]
mirror = true
mirror_exclude = ["demo", "darius-proof", "darius-selftest", "box", "_global"]   # the default list
```

With `mirror = true`, `darius sync --all-projects` also lists the bucket once. It creates each
project that is not in `mirror_exclude` and not on this host, and runs a normal full sync on it.
`mirror_exclude` replaces the default list, so repeat the names you still want to leave out. A
mirrored copy never runs work on this host until you run `darius link` inside a checkout of it: run-due
and the vigil sweep skip it as `no-workdir`. A project that fails is skipped for 24 hours, then tried
again, and the sync exits 1. `--pull-only` and `--reseed` skip the mirror. `darius sync --json` adds
`mirrored` and `mirrorFailed` when the mirror is on.

### API keys for runs

darius can start runs with an API key that it stores on the host. A key belongs to one provider
(`anthropic`, `openai`, `openrouter` or `google`). Its scope is every workspace (the default) or one
workspace. The secret is encrypted in `~/.config/darius/keys`, never goes on a command line, and
never syncs: hosts share only its fingerprint, its state and its budget. A run cannot read the
folder: the gate denies it and the box hides it.

```bash
darius key set anthropic                 # a hidden prompt; --stdin and --from-file also work
darius key set openai --workspace my-project --label "client work"
darius key list                          # state, last check and this month's spend per key
darius key budget anthropic 25           # US dollars per month; one alert from 80 percent, a block at 100
darius key check [anthropic] [--live]    # a free request that lists models
darius key unblock anthropic             # end a block by hand; `unblock plan` ends a plan block
darius key remove anthropic
```

A profile in the marker picks the login with `login = "key"`, `"plan"` or an order such as
`["plan", "key"]` (the first that can start now), and caps one run with `max_usd`. With no `login`,
a run takes the operator's default for its workspace or for all (`darius login set plan,key
[--workspace <project>]`, `darius login show`). With neither, it uses the key when one resolves, and
the Claude plan login with a warning when none does. From 1.0 a run needs a key or `login = "plan"`. After each run darius writes
its cost (`run.cost`), and `darius run show` and the web app show it. A key that is rejected, has no
credit or has used its budget, and a plan that hit its usage limit, stop the rituals that use them
with a named skip reason (`no-key`, `key-blocked`, `key-unreadable`, `budget-used-up`, `plan-limit`,
`no-login`).
Settings, Keys in the web app does the same as `darius key`. The full page is
[`docs/keys.md`](docs/keys.md).

### Unattended runs: the mask

The mask is the older, weaker sandbox. A host with `sandbox = "mask"` starts each unattended run through
bubblewrap, which hides darius secret files from the run's whole process tree: every file directly in
the config dir but `config.toml` and `links.toml`, `keys/`, and `remote.credentials`. Without bwrap a run
still starts, unmasked, and `darius doctor` warns. To turn it on for a host:

```toml
[run]
sandbox = "mask"   # "box" is the default; the mask breaks ssh in a run
```

Inside the mask no_new_privs is on, so `sudo` and rootless podman fail. `darius sync` fails there too,
because it needs `credentials`. The mask is not a full boundary: a run is your own Unix user, and
`systemd-run --user` or ssh to the same host starts a process outside it. See "What the gate does not
stop" in `docs/concept.md`.

### Unattended runs: the box

The box is a stronger sandbox for unattended runs, built on bubblewrap. It is on by default since
0.132.0: a host with no `[run] sandbox` key runs in the box. A run in
the box has a read-only store and config, no host sockets, and no network of its own: its only way out
is a proxy that darius runs outside, and it finishes or holds itself through a small broker. The
work dir's `.git`, `.claude` and `.darius.toml` are read-only, so a run in the box cannot commit.
Unlike the mask, the box fails closed: a box that cannot be built skips the ritual as `box-broken`.
It is not tied to one harness. Claude Code is the first adapter.

```toml
[run]
sandbox = "box"        # "box" (default), "off" or "mask"

[box]
ssh_agent = false      # true: every boxed run gets the ssh agent
writable = []          # extra folders every boxed run may write; empty by default
slice = "agents.slice" # optional: start each boxed run in a systemd user scope of this slice
```

`[box] slice` keeps the resource limits of a slice for boxed runs. Inside the box there is no session
bus, so a wrapper that puts each session in its own scope cannot do it there. With `slice` set, darius
starts bwrap in a scope of that slice itself, outside the box (`systemd-run --user --scope`). The name
must end in `.slice`. Resource limits are not a security boundary: when `systemd-run` is missing or the
scope does not start, the run goes on without it, and its `run.log` says so. `darius box check` shows
whether a run lands in the slice.

`[box] writable` is empty on purpose: a shared cache holds code that later runs and shells load. Inside
the box the cache is per run. To share one, name a folder, such as `["~/.cache/acme-tool"]`. Darius
refuses `~/.cache` itself, the store, `~/.claude`, `~/.ssh` and other paths that start code later. At
each launch it also walks every writable folder and refuses the run when one holds a `.git`, `.claude`,
`.darius.toml`, `.mcp.json` or bare repo: the box cannot keep those read-only there. An unknown key or a
refused path is an error that names it. A ritual sets its own network and paths in
`.darius.toml` with `net`, `reach`, `writable`, `ssh_agent` and `tools` (see `docs/marker.md`). A ritual
that cannot run in the box at all opts out with `sandbox = "off"` in the committed marker; on a box host
it then runs with no box and no mask.

Before the first boxed run of a darius version, `darius box check` must pass on the host. It proves the
box with a fake harness and no paid call. `run-due`, `run now`, `run resume` and `run follow-up` run it
by themselves when there is no passing check. When the check fails, or bwrap fails its probe, every
boxed run on the host skips as `box-broken`. It never starts unboxed.

To run a host without the box, set the key:

```toml
[run]
sandbox = "off"        # no box and no mask for every run on this host
```

On a host with no key, `darius setup` (which `darius update` runs), `darius doctor` and
`darius box status` print one line: the box is on by default, the result of the box check here, and
the two ways out (fix bubblewrap and run `darius box check`, or set `sandbox = "off"`).

```bash
darius box check [--json]    # prove the box on this host; exit 0 pass, 1 fail
darius box status [--json]   # box on by default or by key, the newest check per host and version, tainted work dirs
darius box clear <work dir>  # remove a work dir's taint after you looked at it
```

The box needs bwrap and a kernel with `dev.tty.legacy_tiocsti = 0` (for a herdr tab or an hc terminal). `darius doctor`
warns when the box is on, by default or by the key, and bwrap fails its probe. The box does not stop public exfiltration under
the default `net = "public"`, a host you list in `reach`, or files in the work dir that you run later.
See "The box" and "What the box does not stop" in `docs/concept.md`.

A profile picks where a run's harness runs: `surface = "headless"` (the default), `"herdr"` (a herdr
tab) or `"hc"` (a herdr-core terminal, 0.133.0). Set it with `darius profile add|set <name> --surface hc`.
An attended surface that is not available here runs the ritual headless and says so (`surface-fallback`).
Attach to an hc run with `hc attach d-<run>`; see "Surfaces" in `docs/concept.md`.

An interactive terminal loses the cost, the limits and the failure classes of a headless run, and a
key run cannot use it. So to see every unattended run in your list of hc terminals, keep the run
headless and add a viewer (0.148.0): `watch = "hc"` in a profile, or `darius watch set hc [--workspace
<project>]` for all profiles that set none. darius then starts `darius run watch <run>` in an hc
terminal next to the run. The viewer prints the assistant's text and one line per tool call, and
ends with the sign-off when the run ends. If hc does not answer within 5 seconds, the run goes on
without a viewer and the report has a `watch-fallback` warning. `darius watch show` prints the
defaults and the value of each ritual here.

### Unattended runs: a checkout behind its upstream

A host with a stale checkout would run old ritual definitions from an old `.darius.toml`. Before the
first due ritual of a checkout starts, `run-due` fetches the branch's upstream once (10 s at most, no
prompt, never a pull or merge) and counts the commits the checkout lacks. The report then says
`checkout of <project> is N commits behind <upstream>`, and `darius doctor` repeats the last result.

```toml
[run]
behind = "warn"     # default: the run goes ahead; "refuse" skips the ritual as checkout-behind
```

Every unclear case lets the run go ahead and is recorded: no git, no upstream, a detached HEAD, a
fetch that fails or times out. A branch that is only ahead is not behind. Runs by hand do not check.

A host also does not reconcile from a checkout that is older than the marker the store holds. The
store remembers the commit of its last reconcile, from any host. If this checkout is behind that
commit, lacks it, or is on another history, reconcile writes nothing, so it cannot retire a ritual
the other host just added. The project's rituals skip as `checkout-stale` until you pull, and the
report and `darius doctor` say `the checkout of <project> is older than the marker the store holds
(reconciled on <host> at <commit>): pull it`. This check uses local git only. A host that moved its own
checkout after its own last reconcile is not blocked: it reconciles and says so once. After a
rebase or a force-push on another host, `darius ritual reconcile --force` reconciles from this
checkout anyway.

### Backups

A darius host keeps one backup of its store: a daily `tar.gz` file, called a snapshot. It stays on
the host. You can also copy each one to an S3 bucket on another machine. A host that ran
`darius setup --systemd` or `darius update` already has the timer (04:00 every day).

```bash
darius snapshot status    # the timer, the last run, any problems
darius snapshot create    # make one now
darius snapshot list      # the snapshots on this host
```

To set up every host once, `darius snapshot config push --hosts host-b,host-c` copies the settings
and the key pair over your ssh. `darius snapshot status --hosts` lists the last backup of every host
and marks a host that stopped.

If a host or the sync bucket is lost, `darius restore` brings a store back from a snapshot, and
`darius sync --reseed` refills an empty sync bucket. The full guide covers the bucket, the settings,
the key pair, a key that cannot delete, the recovery playbooks and troubleshooting:
[`docs/backups.md`](docs/backups.md).

## Update

```bash
darius update --check                # this host's version and the newest release; changes nothing
darius update                        # move this host to the newest release
darius update v0.16.0                # move to a given release; an older one is a rollback by hand
darius update --major                # cross into a new major; read its CHANGELOG.md first
darius update --hosts host-b,host-c  # bring other hosts to this host's version, over your SSH
```

`darius update` clones the release alongside the live one and verifies that it starts. Then it
switches `current`, runs `darius setup --systemd --keep-stopped` from the new version, and restarts
the web page. A timer that you stopped stays stopped, and update prints a line for it.
Finally, it checks that `darius --version` reports the new version and that
`http://127.0.0.1:4747/healthz` responds. If a check fails, it rolls back once and exits with 1.
`~/.local/opt/darius/update.json` records the last update. The live version and two backups stay
on disk; pruning removes the rest.

`--hosts` updates hosts sequentially over `ssh -o BatchMode=yes`. A host with an app
install runs its own `darius update`. A host without one runs `scripts/install.sh` over SSH.
Hosts running darius from the Nix store are rejected: remove the home-manager module there first.
Exit codes: 0 for success, 1 if a host failed, 3 when the only failures were unreachable hosts.

Hosts on different darius versions sync as long as they share the same sync compat, a number that
goes up only in a release whose bucket writes an older darius would misread. The first sync of such
a release raises the project's floor in the bucket. From then on an older host (0.126.0 or later)
refuses to sync that project: `darius sync` exits 1 with one line that names the release to update
to, and `run-due` skips its scheduled rituals as `darius-outdated`. Local verbs keep working. Hosts
from before 0.126.0 do not know the floor. `darius doctor` lists the version each host last synced
with, warns when the versions differ, and marks a problem when the compat differs. A host that has
not synced for 30 days is left out.

A host from before 0.17.0 has a full clone at `~/.local/opt/darius`. Run `install.sh` there once:
it moves the old clone to `~/.local/opt/darius.legacy-<time>`, deletes nothing, and installs the
app in place.

## Link a repo

Run `darius init` once in each repo, on each host. It prints what it did and what to run next.

- In a new repo it writes `.darius.toml` with `kinds = ["ritual", "vigil", "milestone"]`, links the
  checkout on this host, and creates the tracker tree in the darius store. Commit `.darius.toml`.
  Nothing else is written in the checkout: no `.tracker` path, no `.gitignore` line.
- In a repo that still has a `.tracker/` folder it works as before: it imports the rituals, runs and
  verification log into the darius store, writes `.darius.toml` and links the checkout.
  `.tracker/` stays as it is, in git, and init prints a hint to run `darius onboard`. It refuses the
  import when the store already holds rituals for the project; `darius init --no-import` then links
  without it.
- In a repo with a committed `.darius.toml` (a clone on another host) it links the checkout. When
  `kinds` lists `milestone`, it also brings the tree up to date in the store. A second run says
  `already linked`.

A checkout from before 0.78.0 has a `.tracker` link into the store. The next darius verb removes it
and prints one line on stderr. It removes only a link into this project's own store tree, never a
real folder and never a link that points elsewhere. darius does not edit `.gitignore`; `darius
doctor` notes a `/.tracker` line you can remove.

`--project <name>` names the project; the default is the directory name.

A repo defines its project in one committed file at its root. The bucket holds all other state.

```toml
# .darius.toml
v = 3                               # format version; darius init writes 3
project = "acme-web"                 # the project this repo belongs to
tz = "Europe/Berlin"                # required in v3; init writes this host's zone
max_mode = "report"                 # optional: the highest ritual mode the timer may run here
kinds = ["ritual", "vigil", "milestone"]   # optional: what the store owns; see the marker reference
```

### Marker v3: rituals in git

A marker with `v = 3` can also define rituals and policies. The procedure of a ritual is a skill in
`.claude/skills/<skill>/SKILL.md`. Git holds the definition, so you review it like code.

```toml
# .darius.toml
v = 3
project = "acme-web"
tz = "Europe/Berlin"
max_mode = "report"

[rituals.daily-report]
title = "Daily site report"
cadence = "1d"
at = "07:00"
skill = "daily-report"
mode = "report"
may = ["Bash(date *)"]
hold = ['\bdeploy\b']
```

```bash
darius marker check    # check the marker before you commit it
```

The full reference covers every key, policies, how the timer runs a v3 marker, skip reasons, and
how to move a v2 project: [`docs/marker.md`](docs/marker.md).

`darius init` links through `darius link`, which you can also run by hand:

```bash
darius link          # writes <project> = "<checkout>" to ~/.config/darius/links.toml
darius link --list   # every link on this host, and whether its dir still exists
```

When a checkout moves and the old path becomes a symlink, the link keeps the old path.
`darius doctor` warns about that, and `darius link --force` run in the real checkout path fixes it.
A `--force` that changes the path also deletes the project's `behind.json`, so no record of the old path stays.

To take a checkout away from this host, run `darius unlink` inside it (or pass `--project <name>`).
It removes the entry from `links.toml` and records `project.unlinked`. The host then treats the
project as a copy: its work skips as `no-workdir`, and no other host sees it as the place a ritual
runs. `darius link` inside a checkout brings it back. `unlink` refuses while a run of the project
is open or held on this host, and when the project is not linked here.

Vigil Commands and unattended claude sessions run in the linked checkout, allowing commands
like `cd app && ...`. A host without a checkout of a linked project skips that work
(`no-workdir`) rather than running it in the wrong directory.

`max_mode` is a review gate, not a lock: anyone with a bucket key can write Commands
that darius executes. Raising a ritual to `act` takes a reviewed commit. `ritual add|set --mode`
rejects modes above it, and run-due skips those rituals as `policy-capped` and reports them.

`scripts/acceptance.sh` validates the complete install on the bucket host, end to end. It runs one real
`claude -p` session.

### Move a repo's tracker into the store

A repo with a real `.tracker/` folder in git moves to the store with `darius onboard`. Every host
must run 0.67.0 or later first, because an older darius refuses the `kinds` key.

```bash
darius onboard scan             # read-only: what would move, and what blocks it
darius onboard --dry-run        # show the plan
darius onboard                  # do it
darius onboard --only vigil     # move the vigils only, leave the rest in git
```

`darius onboard` refuses a `.tracker/` with uncommitted changes. It imports `.tracker/vigils` into
the store, copies the rest of `.tracker/` into the store and checks every file by sha256, writes a
`project.cutover` ledger line, adds the `kinds` line to `.darius.toml`, runs `git rm -r .tracker`,
removes the folder, and writes the store vigils under `vigils/` in the tree. It makes no link and
does not touch `.gitignore`. It never commits. Review the change and commit `.darius.toml` and the
staged removal yourself.

An imported open vigil is heavy: the daily sweep skips it. `darius onboard` says how many there
are. To let the sweep run one, use `darius vigil set <slug> --no-heavy`.

On every other host: update darius, `git pull`, then run `darius sync`. darius captures tracker
changes after each tracker verb and at each sync, and applies other hosts' changes before each
tracker verb and after a pull. The last writer wins per file. When two hosts edit one file, darius
reports the blob id of the version that lost. A `.jsonl` file is append-only, so there darius
merges: it writes the lines of both versions and records the result, and no line is lost.
Host-local files (`00-INDEX.md`, `.pending-sync` and similar) do not sync. darius rebuilds a missing
`00-INDEX.md` before a tracker verb and after a sync.

To go back, revert the cut-over commit (git still has every file) and copy newer files back from
the store's working copy, `~/.local/share/darius/<project>/tracker/`.

## NixOS and Nix

These steps also work on NixOS: `setup --systemd` derives the unit PATH from your login PATH and
the NixOS profile directories. The repo is also a flake for declarative setups.
Pick one method per host. `darius update` will not update a Nix store install: the flake input and
`nixos-rebuild switch` manage that version. To convert a host to the app install, remove the
module, rebuild, then push to it with `darius update --hosts`.

```bash
nix run github:AltanS/darius -- --version
nix develop            # Bun and Node for work on darius
nix flake check        # the suite in the sandbox, and a NixOS VM test of every timer unit
```

With home-manager, add the input and enable the module. It installs darius, writes
`~/.config/darius/config.toml`, configures the four timers (sync, vigil sweep, run-due, snapshot) with the same schedules as above, and runs `darius skill install` on each activation:

```nix
# flake.nix
inputs.darius = {
  url = "github:AltanS/darius";
  inputs.nixpkgs.follows = "nixpkgs";
  inputs.home-manager.follows = "home-manager";
};

# a home-manager module
{ inputs, ... }: {
  imports = [ inputs.darius.homeManagerModules.default ];
  services.darius = {
    enable = true;
    settings.remote = {
      endpoint = "http://100.64.1.10:9910";
      allow_http = true;
      credentials = "~/.config/darius/credentials";
    };
  };
}
```

- Keep key files out of the Nix store. Copy the key (step 1 above), or point `credentials` to a
  sops-nix or agenix secret. darius accepts any owner-only permissions, including 0400.
- The sync timer runs only when `settings.remote` is set. `settings = null` leaves
  `config.toml` unmanaged. `package = darius.packages.${system}.darius-node` selects Node instead
  of Bun. `settings.runner.claude` sets a Claude Code wrapper for run-due, and `runDue.slice`
  assigns the process to a systemd slice.
- `settings.run.sandbox` writes `[run] sandbox` (0.132.0). The default `null` writes no key, so runs
  start in the box: add `pkgs.bubblewrap` to the system packages and run `darius box check`. Set
  `"off"` to run without the box. The module writes `config.toml` into the Nix store, so this option
  is the only way to set the key there.
- The run-due timer fires every 15 minutes by default (`runDue.onCalendar = "*:05/15"`: :05, :20, :35, :50),
  offset from the sync timer. Set `runDue.onCalendar` to change it.
- `services.darius.skills.enable` (default true) installs and refreshes the Claude Code skills and
  agent under `~/.claude` on each activation. A failure, such as an unstamped file in the way,
  prints a warning and never fails the activation. It never writes `settings.json`. Set it to
  `false` to manage the skills yourself.
- Timers require systemd lingering to fire without an active login: `users.users.<name>.linger = true`.
- Vigil `Command:` lines run in a login shell, where `/etc/profile` resets PATH on NixOS.
  Checks search your login PATH first, matching interactive shells, then the unit directories; `darius`
  remains directly callable. Because nixpkgs combines coreutils into a single multicall binary,
  `exec -a name sleep` fails within NixOS checks.
- Every host can run every timer. The sweep timer runs `vigil sweep --daily`, acquiring a daily
  per-project lease in the bucket: the first host sweeps the project, and other hosts skip it
  (`swept-today`). run-due acquires leases per ritual. A host lacking a project checkout skips
  the job (`no-workdir`), so run `darius link` in each checkout first.

## Milestones, specs and tasks

The tracker verbs plan work. They act on the tracker tree: in the store when `kinds` lists
`milestone`, else in `.tracker/` in git.

```bash
darius add milestone --name "Checkout" --slug checkout --owner dev@example.com
darius add spec --milestone checkout --name "Cart totals" --template generic
darius next                               # the first open task
darius mark M1-checkout/01-cart-totals.md 0 --verified --evidence "ran the suite"
darius verify-item M1-checkout/01-cart-totals.md 1
```

A spec is a markdown file with a `## Verification Checklist`. Each item is a `- [ ]` line. It can
carry one check under it:

```markdown
- [ ] The totals add up
  - Command: `bun test cart`
  - Expected: `exit 0`
- [ ] The page looks right
  - Manual: a person looks at it on a phone
```

`Command:` is a shell command. `Expected:` says what a pass is (`exit 0`, `stdout contains ...`).
A `Manual:` item has no command. A new spec holds placeholder Commands that fail on purpose. Replace
each one with a real check.

Item indexes are 0-based: the first item is `0`.
`mark <spec> <index> --verified|--in-progress|--blocked|--skipped|--pending` sets a state by hand,
and a tick on a no-op Command needs `--evidence`. `--skipped` takes `--evidence "<why>"` too: the reason goes
into `.verification-log.jsonl` with outcome `skipped`, and it counts as no pass. `verify-item <spec> <index>` runs the item's
Command and ticks the item when it passes. `verify <spec>` does this for every item.
`darius spec check <spec>` checks the spec itself, with no model.

## Vigils

A vigil is a one-shot check that waits for a date or an event.

```bash
darius vigil add cache-soak --due 2026-11-01 --stdin < body.md
darius vigil add first-batch --until "the first real batch ran"
darius vigil set-body cache-soak --stdin < body.md
darius vigil close cache-soak --verdict held
```

`--due` waits for a date. `--in 7d` (or `2w`, `1m`) is a due date counted from today. darius stores the
date, not the phrase. `--due` and `--in` exclude each other. `--until` waits for an event that you name. The body has a
`## Verification Checklist` with items that carry a `Command:`. `set-body --stdin` replaces the body
and keeps the header.

The daily sweep runs the Commands of every vigil that is due. What it reports:

- `held`: every check passed. The sweep closes the vigil.
- `failed`: a check failed. The vigil stays open and is flagged. A person must look, because a
  machine cannot tell a broken guard from a closed precondition.
- `finding`: an event-gated vigil passed before the event was confirmed. Nothing closes.
- `pending`: not every check passed yet. This is not a failure.
- `awaiting-manual`: the checks passed but a manual item is still open.
- `skipped`: nothing ran. The vigil is heavy, has no Command, or is not due.

### A vigil that lights a candle

"Check this in 7 days. If it holds, close it. If it fails, tell me."

```bash
darius vigil add xyz --in 7d --candle high --stdin < body.md
darius vigil add xyz --in 7d --candle high --candle-deliver push,email --stdin < body.md
darius vigil set xyz --candle medium        # change it; --candle-deliver none means the app only
darius vigil set xyz --no-candle            # remove both keys
```

- A sweep that reads `failed` lights the candle `vigil:<slug>` with the vigil title, your severity, and
  a target that names the kind of failure and the failing step. The vigil stays armed, so the next
  daily sweep checks again. A repeat at the same severity is one more report and sends no notice.
- A sweep that closes the vigil as `held` blows out the candle. So does `vigil close --verdict held`.
  `vigil close --verdict failed` leaves the candle open.
- `candle accept` on that candle also closes the vigil as `failed`: nothing is left to wait for. If the
  close fails, the accept stays on record and darius says so on stderr. `candle answer` leaves the
  vigil armed. It keeps watching, and a passing check closes it and blows out the candle.
- A sweep that reports `skipped`, `pending`, `finding` or `awaiting-manual`, a dry run, and a classify
  run light nothing. The sweep sends the notice of a candle it lit before it exits, for its own project
  only. A failed send never fails the sweep.
- `--candle` needs a date (`--due` or `--in`) or a `--gate-command`. A vigil with only `--until` never
  reads as failed, so darius refuses the flag and says why.
- The check must be a Command. A check that needs judgment stays a ritual.
- Two edges. `candle blow-out` on a vigil that is still armed lights the candle again at the next sweep.
  `candle relight` after an accept leaves a candle that only a person can end, because the vigil is closed.
- **Update every host before a vigil uses `candle`.** An older host refuses a vigil item that holds an
  unknown key. Only vigils that the store owns take these flags; the legacy route refuses them.

## Runs

`darius run start <ritual>` and `darius run-due --unattended` start a headless `claude -p` session,
so `claude` must be on `PATH`. Before the first unattended run on a host, prove that the harness
blocks what the policy says it blocks with `darius harness check` (exit 0 passed, 1 failed, 3
inconclusive).

## Candles

A candle is a problem that needs you. The ritual does the check, and the candle is only the result.
A candle has no schedule and does no work. It is kept by project and key, so a problem that is reported
again stays one candle.

A script or a CI job lights one with the CLI:

```bash
darius candle light dep/cve-2026-0001 --title "Vulnerable dependency" --severity high \
  --target web/package.json --source ci:nightly --deliver push,email
darius candle list                 # the lit candles; --all or --status answered|accepted|out for more
darius candle show dep/cve-2026-0001
darius candle answer dep/cve-2026-0001 --note "Update it this week"
darius candle accept dep/cve-2026-0001 --note "Not reachable from outside"
darius candle blow-out dep/cve-2026-0001  # the problem is gone
darius candle relight dep/cve-2026-0001    # take back an answer or an accept
```

- `light` on a lit key at the same or a lower severity exits `0` and says "already lit, seen again".
  A higher severity raises the candle, and a report after it is out lights it again. `--stdin` stores
  a body. The key is one line of at most 120 characters. A longer key is refused, not cut.
- A ritual that lights candles can set `candle_deliver = ["push", "email"]` in `.darius.toml`: `[]` means the
  app only, and no key means `push`. A run cannot choose its channel. `darius email set` must have run on a host
  that sends email.
- A run lights a candle only through its result: an item with `"candle": true`, a `key` and the state
  `needs-decision`. The state `fixed` puts it out. A confused run cannot run the write verbs: the CLI refuses
  them inside a run, and the gate denies them. It can run `candle list` and `candle show`.
- An answer or an accept closes the candle at the severity it has. A later report at the same or a lower
  severity leaves it closed. A higher severity lights it again.
- A candle from a run goes out after two complete runs of that ritual that do not report it. A candle
  from a script waits for `candle blow-out`. `candle blow-out` also ends a candle from a deleted ritual.
- A vigil can light a candle when its check fails; see [A vigil that lights a candle](#a-vigil-that-lights-a-candle).
  Accepting such a candle closes the vigil.
- `answer --follow-up` starts a follow-up of the run that made the newest report, and carries out that
  item's proposal. It writes the answer only when the run started. It waits for the run, and it exits
  with the run's code. A candle from outside has no run, so it refuses that with exit `1`. On another
  host's ritual it prints the ssh command; `--on <host>` runs the verb there.

### Candles over HTTP

`darius serve` has the same actions for the app and for a caller on your tailnet:

```bash
curl -s "http://host-a:4747/api/candles?project=acme&status=lit"
curl -s "http://host-a:4747/api/candle?project=acme&key=dep/cve-2026-0001"
curl -s http://host-a:4747/api/candle/light -H 'content-type: application/json' -d '{
  "project": "acme", "key": "dep/cve-2026-0001", "title": "Vulnerable dependency",
  "severity": "high", "target": "web/package.json", "source": "ci:nightly", "deliver": "push,email"
}'
```

- Both reads answer JSON for any viewer that passes the access check. A candle's text is untrusted.
- `POST /api/candle/light` needs a tailnet identity. A browser page of another site cannot call it. It also
  takes `body`, which goes to the CLI on stdin. `deliver` is `push`, `email`, `push,email` or `none`. The whole
  request is at most 4096 bytes. A local script uses the CLI: the loopback caller is refused.
- `POST /api/candle/answer` `{project, key, note, followUp?}` and `POST /api/candle/accept` `{project, key, note?}`
  come from the page only: they need its `Origin`. With `followUp` a follow-up that cannot start is a `409`
  with a sentence, and the candle stays as it was.

### Candles by email

A host can email its candle notices and its ritual reports through an HTTP mail API. There is no SMTP. Write the settings to a
file that only you can read (run `umask 077` first):

```json
{
  "url": "https://mail.example.com/v1/send",
  "token": "your-token-here",
  "from": "darius@example.com",
  "to": ["you@example.com"],
  "web_url": "https://darius.example.com"
}
```

Then feed the file to darius on stdin, and delete it:

```bash
darius email set --stdin < email-settings.json && rm email-settings.json
darius email status               # set up or not, the host of the url, the recipient counts
darius email test                 # sends one sample candle mail to the host's to list
darius email test --report        # sends one sample ritual report, with text and HTML
darius email test --project acme-web   # sends to that project's recipients (with or without --report)
```

- Each host has its own `<config>/email.json`. darius writes it with mode 0600, and refuses a file that
  its group or others can read. It is never synced and never in a snapshot.
- `url` must be https, or http on loopback or the tailnet. It may not hold a user, a password or a
  query. `web_url` is optional, and adds a link to each message.
- darius sends `POST <url>` with `Authorization: Bearer <token>`, an `Idempotency-Key`, and the JSON
  `{from, to, subject, text, html}`. Any 2xx is success. A request stops after 15 seconds, and darius tries one
  notice at most three times. Each try sends the same bytes.
- One ledger line that lights or raises candles gives one mail. A run that reports 12 candles sends one mail
  with all 12.
- Every subject darius sends starts with `[darius]`. A candle mail's subject then says the project, the source
  and the weight: `[darius] acme-web, cve-scan: 12 candles, 3 critical`. For one candle it is
  `[darius] acme-web, high: <title>`, with `, raised` after the severity when the line raised it.
- The mail lists every candle, up to 50, grouped by severity, worst first. Each group has a heading with its
  count, such as `Critical (3)`. Inside a group the candles are sorted by key. A line "and N more in darius"
  stands for the rest. Each candle is its title, with its target on a second, quieter line. A raised candle
  says "raised".
- A mail has a text body and an HTML body with the same content. In the HTML each title links to its candle
  page, and the footer links to the project's candle list, when `web_url` is set. The text has only the list
  link. `"html": false` sends the text only.
- The HTML looks like the web app: a dark card in the app's colours, with the darius logo, the DARIUS wordmark
  and the project in the header. Candle mails and report mails share this frame.
- **The logo is an image on GitHub.** It is the app's emblem as a PNG in this repo, at
  `https://raw.githubusercontent.com/AltanS/darius/v<version>/assets/email/gem-96.png`, pinned to the release
  tag. When you open a mail, your mail client (or its image proxy, as in Gmail) fetches that one PNG from
  GitHub. Add `"logo": false` to the settings to send no image at all: the wordmark stays as text, and opening
  a mail makes no request. `email status` then says "no logo".
- The footer says why you get the mail and how to turn it off (`candle_deliver` on the ritual, or the
  `--deliver` of `candle light`). It prints no address.
- A message holds titles, severities, the project, the source, targets and links. It never holds a candle
  body or a detail. darius takes the token, the `from` and `to` addresses, the project's recipients and the
  provider's url out of every line, and cuts a line at 300 characters.
- A push notice stays short: three candles and a count.
- `darius email test` sends a sample candle mail with generic candles in three severities, so you can see the
  layout in your mail client.
- Candles from before `set` send no mail. Add `since` to the JSON to choose another start.
- The token and the addresses stay in that file: not in the store, the ledger, a log or an error.
- A run cannot use `email set` or `email test`. It can use `email status`.
- `to` is the host's default list. It may be empty or absent: then only a project whose `.darius.toml`
  names recipients gets mail (see below). Before a host's file gets an empty or absent `to`, that host must
  run darius 0.128.0: an older one refuses the file.

To use the channel, name it: `candle light --deliver email`, or `candle_deliver = ["email"]` on a ritual.

### Mail recipients per project

The channel belongs to the host: `url`, `token`, `from`, `web_url`, `since`, `html` and `logo` stay in its
`email.json`. Who gets a project's mail belongs to the project. Name the recipients in its `.darius.toml`, and
commit it:

```toml
[email]
to = ["ops@example.com", "Web Team <web@example.com>"]
```

- That list replaces the host's `to` for this project's candle mails and report mails. It does not add to it.
- `to = []` means no mail for this project, also when the host has a `to` list.
- Without the key, or on a host with no checkout of the project, the project gets the host's `to` list.
- The sending host reads the marker of its own checkout (`darius link`) when it sends, not when the run
  starts. A change goes with the next mail after the commit. A marker with uncommitted changes, a marker that
  does not parse, or one that names another project sends nothing, because it may be the one that says
  `to = []`.
- A mail with no recipients is not sent. A candle notice leaves one `alert.failed` line with the reason "not set
  up on host for this project: ..." and no address. That line is not a try, and darius does not send it again.
  A report leaves no line. When the list is fixed, a notice whose candle is still lit, and a report under a day
  old, go out with the next flush.
- `darius email status` inside a project folder adds how many recipients the project's marker names, as a
  number. `darius marker check` prints the same count. Neither prints an address.
- `_global` and a plain `darius email test` use the host's `to` list. A plain test with an empty `to` exits 1.
  `darius email test --project <name>` exits 1 with "no recipients for <name>" when that project's list is empty.
- The addresses in the marker are in git. **An address in the marker of a public repo is public.** Keep it in
  the host's `email.json` instead, or use a list address.
- darius does not write these addresses to the store, the ledger, a log or an error. It takes the host's `from`
  and `to` out of report text as before; the marker's addresses are not secret and are not taken out.
- The recipient list is part of the request body. If you change the recipients while darius retries one mail,
  a strict provider may answer 409 for that mail, because the same `Idempotency-Key` now comes with another body.
- An older darius refuses the `[email]` section. Every host that reads the marker must run 0.128.0 first.

### Ritual reports by email

A ritual can mail its findings after each complete run. Turn it on for that ritual in `.darius.toml`, and
commit it:

```toml
[rituals.daily-report]
title = "Daily report"
skill = "daily-report"
report_deliver = ["email"]
```

- The host that ran the ritual sends one mail per complete run. It sends after the run, from outside the
  run and the box, with the same timing as candle mail. A held, failed, abandoned or dry run sends nothing. A run
  by hand of such a ritual sends too.
- It uses the email channel above: `darius email set` must have run on that host. Without it the run completes
  as usual and sends nothing, and `darius doctor` says so. The recipients are the project's `[email] to`, else
  the host's `to` list (see [Mail recipients per project](#mail-recipients-per-project)). A run cannot choose
  the channel or the recipients.
- A run that completed before `since`, or more than a day before the send, sends nothing. So adding the key
  does not mail old runs.
- The subject is `[darius] <project>, <ritual title>: <summary>`. The summary comes from the run's result
  block, or is `complete`. The subject is one line of at most 200 characters.
- The text is the findings as the run wrote them, then a footer: project, ritual, run id, finished time, and a
  link to the run page when `web_url` is set. A run with no findings text says so in one line.
- The HTML is the same content, rendered from the markdown: headings, lists, tables, code, bold and italic.
  It sits in the same dark frame as a candle mail, with the logo (unless `"logo": false`) and a button that
  opens the run. Every text is escaped. The logo is the only image, and there are no scripts. A
  `[label](url)` link stays a link only for an http or https url.

The provider receives:

```json
{
  "from": "darius@example.com",
  "to": ["you@example.com"],
  "subject": "[darius] acme-web, Daily report: 37 pages checked; 1 critical fixed.",
  "text": "# Daily report\n\n37 pages checked.\n\n-- \nProject: acme-web\nRitual: Daily report (daily-report)\nRun: 01JZ8Q4V6T3M2K9X7B5N1R0WCE\nFinished: 2026-11-09T05:04:12.000Z\nLink: https://darius.example.com/w/acme-web/runs/01JZ8Q4V6T3M2K9X7B5N1R0WCE\n",
  "html": "<!doctype html><html>...</html>"
}
```

- The `Idempotency-Key` is the SHA-256 hex of `report:<run id>`. Each try sends the same bytes, so a provider
  that refuses the same key with another body sees no change. darius tries a report at most three times.
- Add `"html": false` to the settings to send the text only, with no `html` field, for a provider that refuses
  a field it does not know. Candle mails follow the same setting. `email status` then says "mail as text only".
- darius takes these out of the subject, the text and the HTML: the token (also URL-encoded), the `from` and `to`
  addresses (in any case), the provider's url (cut to its host name), and obvious key shapes such as `sk-...`,
  `ghp_...`, `AKIA...`, a `Bearer` value or `token=...`. It does not take out other addresses or a secret in
  another shape. Do not turn reports on for a ritual whose findings may hold secrets.
- No ledger line holds the mail's text. `alert.sent` and `alert.failed` hold the key, the channel, and a
  recipient count or an error.
- Update every host to 0.127.0 before you add the key: an older host refuses it.

## Inbox and digest

Two read-only programs with no model call (0.153.0). Both work from any folder, cover every workspace of this
host's store, and refuse inside a run.

`darius inbox [--project P] [--json]` lists everything that waits for you. It is the "Needs you" list of the web
app, built on the server: held runs, runs that ask questions, failed runs nobody acknowledged, stuck runs (two
hours or more), lit candles, flagged vigils, blocked API keys and workspaces darius cannot read. Findings are not
in it. Critical first, then the oldest first. Each item has one command to run for it, for example
`darius run show <run> --project <project>`. The same list is `GET /api/inbox.json` (`?project=` narrows it).

`darius digest [--since 24h|7d|ISO] [--json]` gives the facts of a window: the runs that started in it by state,
the failures by reason, the cost split into billed (key runs) and notional (plan runs), each key's month spend
against its budget, and the first five items of the inbox. The default window is 24 hours.

The daily send is off by default. `darius digest daily on [--at HH:MM] [--email] [--all-hosts]` turns it on (default
07:30 local time, latest 23:30, by push). `--email` also mails the full text to the `to` list of `email.json`. One host sends it,
the watcher host that also watches for stale backups, from its 15-minute run-due run, once a day. A send is tried at
most three times a day, 60 minutes apart, and only the timer batch sends it. `darius digest daily status` shows the switch, the watcher, the last day sent and
the next time. `darius doctor` warns when the digest is on and the watcher host has no push (or no email, when you
chose it). Turn it off with `darius digest daily off`.

## Cadence and the first due date

`cadence` takes `Nd`, `Nw` or `Nm`: `1d` is every day, `1w` every week, `2w` every two weeks, `1m`
every month. A new ritual is due at once: its first due date is today. Set `from` to start later.
With the default `anchor = "due"` the schedule is a grid, so a late run does not move the next one.
With `anchor = "completion"` the next due date counts from the day the run finished.

## Worktrees

All worktrees of one checkout use the same tracker tree. With `milestone` in `kinds` there is one
tree per project in the store, so a spec added on a branch shows on main and in every other
worktree at once. `darius root --json` prints `{ mode, trackerRoot, project, linked }` and changes
nothing: `mode` is `store`, `git` or `none`, and `trackerRoot` is the absolute path of the tree. In
`git` mode each branch has its own copy of `.tracker/`, as git says.

## Exit codes

- `0`: it worked.
- `1`: refused or failed. A named item that is not there (`ritual show nope`) is also `1`.
- `2`: usage. A missing argument, an unknown option, a bad value, an unknown verb.
- `3`: the environment gave no answer (no bucket, no `bash`, no harness).

`--help` or `-h` anywhere in a command prints its usage and exits `0`; nothing else runs. `-h` right after a flag that takes a value (`--note -h`) is ambiguous: it exits `2` and runs nothing. Write `--note=-h` for the value. With
`--json`, stdout holds JSON only, also on an error: `{"ok":false,"error":"...","code":2}`.

## Commands

Every command accepts `--json` (writes one JSON object to stdout) and `--project P`. Run `darius help` for
the full reference.

- `darius console [status | --exec <slash-command>]`: interactive v2 console TUI for Control Plane status, auth, vaulted keys, live model selection and overrides, workers, Candles, DuckDB memory, and Master Djinn chat. `--exec` prints ANSI-free output for scripts and agents.
- `darius setup [--systemd] [--remote]`: link the CLI, write the config, install the timers, create the bucket.
- `darius update [vX.Y.Z] [--check] [--major] [--hosts h1,h2]`: move this host, or other hosts, to a release.
- `darius ritual add|list|show|set|pause|resume|retire|unblock|reconcile|export`: recurring work with a cadence and a policy. After three equal failures in a row the runner blocks a ritual on that host, and `unblock` (a person only) ends the block. In a v3 project the marker defines it, and `reconcile` mirrors it into the store (`--force` reconciles a checkout older than the store's marker, after a rebase). `export [--write]` builds a v3 marker from a v2 project's rituals.
- `darius run start|hold|answer|complete|list`: one pass through a ritual. `answer` and `resume` are for a person: since 0.152.0 they refuse inside a run, and the run gate denies them.
- `darius run watch <run> [--project <name>]`: the viewer of a headless run. The runner starts it in an hc terminal when the run is watched (see "Surfaces" in `docs/concept.md`), and you may run it by hand in any terminal. It follows the run, prints the sign-off at the end and exits 0. It takes no input.
- `darius collie status|on|off|unset [--all-hosts] [--json]`: show each unattended run in the Collie phone app as one conversation, read only (0.149.0). The web service serves a private socket when it is on for this host; `status` prints the one command you run to attach it to Collie. See `docs/collie.md`.
- `darius collie cards on --unit <name> [--unit <name>...] [--no-own-push] [--all-hosts]`, `darius collie cards off|unset [--all-hosts]`: question cards (0.152.0, off by default). A held run shows one card in Collie, and only a process in a named systemd unit (your Collie service) may answer it. The answer is saved as the web app saves one, and the run starts again. `--no-own-push` drops darius's own push for a held run while the cards are active. See `docs/collie.md`.
- `darius watch show|set|unset [--workspace <project>] [--json]`: the watch default, whether runs get a viewer in an hc terminal when their profile sets no `watch`. See "Surfaces" in `docs/concept.md`.
- `darius run ack <run> [--answer N=TEXT ...] [--note TEXT]`: answer a run's questions, one `--answer` per question, or dismiss a run with no answer. The answers reach the next run of the ritual and stay until a run that read them completes.
- `darius run ack-earlier <run>`: dismiss every older open ask of the same ritual in one call.
- `darius candle light|list|show|answer|accept|blow-out|relight`: problems that need you, kept by key. See [Candles](#candles).
- `darius email status|set|test [--report] [--project <name>]`: the email channel of candle notices and ritual
  reports. See [Candles by email](#candles-by-email) and [Mail recipients per project](#mail-recipients-per-project).
- `darius box check [--json] | status [--json] | clear <work dir>`: prove the run sandbox on this host with a fake harness and no paid call, say whether the box is on here by default or by `[run] sandbox` and list the newest box check per host and darius version and this host's tainted work dirs, or remove a work dir's taint. A work dir is tainted when the box could not settle what a run left there; every run there skips as `box-broken` until you clear it. See [Unattended runs: the box](#unattended-runs-the-box).
- `darius due [--all-projects] [--brief]`: what is due now: rituals, and the vigils of a project with `vigil` in `kinds`. `--brief` prints one line or nothing, for a session start hook.
- `darius inbox [--project P] [--json]`: everything that waits for you, across all workspaces (0.153.0), for a person. Read only, no model call. See [Inbox and digest](#inbox-and-digest).
- `darius digest [--since 24h|7d|ISO] [--json]`, `darius digest daily on|off|unset|status`: the facts of the last day across all workspaces, and the daily send (off by default). See [Inbox and digest](#inbox-and-digest).
- `darius skill [install|uninstall|status|hook]`: print, install or remove the Claude Code skill for darius, say where sessions learn it, check whether the three hooks are in `settings.json`, or print the hooks to paste. darius only reads `settings.json`; it never writes it. When the skill is installed and stamped, `darius setup` refreshes its files and also installs any file a new release adds. With no skill installed, setup installs nothing. Setup also says which hooks are missing.
- `darius vigil add|set-body|set|list|show|close|pause|resume|sweep`: one-shot checks that wait for a date or an event. With `vigil` in `kinds` they are store items, and the daily sweep runs the Commands of one whose date is due. It skips a heavy vigil; an imported open vigil is heavy until `vigil set <slug> --no-heavy`.
- `darius run-due --unattended`: start each due ritual in a headless `claude -p` session.
- `darius sync [--all-projects]`: pull from and push to the bucket. It exits 1 and writes nothing when the bucket needs a newer darius (see [Update](#update)).
- `darius snapshot create|list|status|check|fetch|delete|config|credentials`: dated archives of this host's store, local and in an S3 bucket, and their settings and key pair. `fetch <name>` copies one from the bucket.
- `darius root [--json]`: print the tracker tree path; `--json` reports the mode (`store`, `git`, `none`).
- `darius restore <name> [--runs-only] [--from-host <host>] [--dry-run] [--yes]`: bring this host's store back from a snapshot. It checks the SHA-256, refuses while a darius unit runs, and moves the old store aside. `--runs-only` adds only the missing run folders.
- `darius init [--project P] [--no-import]`: set up a repo: `.darius.toml`, the link, and the tracker tree in the store, or an import of its rituals when a `.tracker/` folder exists.
- `darius onboard [scan] [--dry-run] [--only vigil]`: move a repo's `.tracker/` into the store. Never commits.
- `darius milestone archive <milestone> [--dry-run] [--keep] [--incomplete "<reason>"]`: remove an archived milestone's folder. It refuses without the archive document, while an item is neither done nor skipped (`--incomplete "<reason>"` archives anyway and records the reason), or while a worklog thread is open before stage `reviewed`. It closes the `reviewed` threads as done. In the store it removes the folder and prints the line that undoes it; in a git tracker it removes nothing and prints the `git rm` command to run.
- `darius tree log|restore <path> [--at <sha|ledger-id>] [--dry-run] [--force]`: list the versions of a tracker file or folder in the store, and bring a past version back. Only when `kinds` lists `milestone`; git has the history otherwise.
- `darius tree resolve <path>`: keep the current version of a file with an open tree conflict, so `doctor` and `due` stop showing it. The lost version stays a blob.
- `darius link [--force] | --list`: record which checkout on this host holds a project.
- `darius unlink [--project <name>] [--json]`: the reverse of `link`. Take this host's checkout of a project away; the host then treats it as a copy.
- `darius key set|list|check|remove|budget|unblock`: the API keys darius stores on this host, their checks, monthly budgets and blocks. See [API keys for runs](#api-keys-for-runs).
- `darius login show|set|unset [--workspace <project>] [--json]`: the login order runs take when their profile sets none: the plan login, a key, or both in order. See [API keys for runs](#api-keys-for-runs).
- `darius marker check [dir] [--resolved <slug>]`: parse a repo's `.darius.toml` as the runner does. A missing skill file is an error; other findings are warnings. `--resolved` prints the effective policy of one ritual.
- `darius marker factor [dir] [--write]`: move the `may` and `hold` rules that inline rituals share into new `[policies.*]` tables. Prints a diff; `--write` writes the file and never runs git.
- `darius import <path/.tracker> --project P`: copy a legacy tracker's rituals and evidence, read-only.
- `darius selftest seed|fire|status`: the `darius-selftest` project the acceptance run uses.
- `darius policy-check`: the PreToolUse hook that unattended runs use. You do not call it.

## Develop

```bash
bun install          # dev tools only: oxlint, TypeScript
(cd web && bun install)
./bin/darius --version
bun run check        # lint, typecheck, tests under Node and Bun
bun run test:legacy  # frozen legacy tracker CLI tests
python3 scripts/build_docs_site.py --check-leaks --out site
```

### Two lanes on one machine

Run the installed release as **stable** and your checkout as **next**, side by side. Both read
the same store without modifying it.

| Lane | Runs | Port | Unit | Config |
| --- | --- | --- | --- | --- |
| stable | `~/.local/opt/darius/current` | 4747 | `darius-web.service` | `~/.config/darius/web.env` |
| next | this checkout | 4748 | `darius-next` (transient) | `~/.config/darius/next.env` |

The make targets that start and stop the lanes live in the private workspace repo, not in this
one. `bun run web:dev` runs the web dev server in the foreground (port 5747).

### Behind a reverse proxy

To expose a lane over HTTPS, place a reverse proxy in front that forwards the client
device identity in a header. Configure darius in the lane's env file:

```bash
DARIUS_WEB_URL=https://darius.example.com   # the address people open
DARIUS_WEB_PROXY=100.x.y.z                  # the proxy's own address(es)
DARIUS_WEB_PROXY_DEVICES=my-phone,my-laptop # devices the proxy may vouch for
# DARIUS_WEB_PROXY_HEADER=X-Tailnet-Device  # the default
```

darius trusts the header only when sent from the designated proxy address. Other callers are
verified via `tailscale whois`, preventing client spoofing. If the proxy runs on the same
host, set `DARIUS_WEB_PROXY=127.0.0.1`: loopback connections then require the header as well.

The proxy must send the host of `DARIUS_WEB_URL`, or this host's own name or address, as the
Host header. darius answers 421 to any other Host, which stops DNS rebinding. To allow one more
name, list it in `DARIUS_WEB_HOSTS` (comma separated, for example
`DARIUS_WEB_HOSTS=darius.example.com,darius-alt.example.com`) and restart `darius serve`. The
journal of `darius serve` names each refused Host.

## License

MIT. `tools/oxlint/anti-slop/` is a vendored copy of
[dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) under its own MIT license.
