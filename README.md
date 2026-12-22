# darius

> **Warning: darius is highly experimental. Use it at your own risk.**
>
> - Commands, config keys, file formats, and store layout can change between releases.
> - darius runs agents without a human present. Read what a ritual or job does before enabling it.
> - Back up your data. The software comes with no warranty. See [License](#license).

A workflow scheduler, speakable durable Djinn platform, and project tracker for agent-driven work.
It tracks milestones, specs, recurring rituals, one-shot vigils, and keyed Candles while keeping a
human operator in control of decisions and spend.

## Contents

- [Two coexisting generations](#two-coexisting-generations)
- [The words darius uses](#the-words-darius-uses)
- [Quick start](#quick-start-one-host-no-bucket)
- [Install and update](#install-and-update)
- [Link a repo and onboard](#link-a-repo-and-onboard)
- [Keys, sandbox, and backups](#keys-sandbox-and-backups)
- [Milestones, vigils, candles, and alerts](#milestones-vigils-candles-and-alerts)
- [NixOS and Nix](#nixos-and-nix)
- [Exit codes and commands](#exit-codes-and-commands)
- [Develop](#develop)
- [Reverse proxy](#reverse-proxy)
- [License](#license)

## Two coexisting generations

### darius v2 (Control Plane, Djinns, MCP, and `darius console`)

The central PostgreSQL 17 platform lives under `src/v2/` and `sql/v2/`:

- **Control Plane and scheduler:** one PostgreSQL 17 database owns shared workspaces, vaulted
  provider keys, paired API tokens (with expiry and revocation), trusted model overrides, Djinns,
  runs, encrypted Run Journals, WebAuthn passkeys, short-lived QR approval handoffs, operator audit
  logs, Candles, and tracker tables. A single central scheduler dispatches idempotent runs to
  connected Machine Workers and flushes immutable events to S3 as ZSTD Parquet.
- **Fail-closed model routing:** neutral tiers (`fast`, `balanced`, `deep`, `default`) route across
  configured keys. Concrete pins fail closed and light a `missing-key:<provider>` Candle until a
  key or human-approved override exists. Live model discovery reads directly from configured
  providers inside the Control Plane.
- **Zero-dependency MCP server (`POST /v2/mcp` and `darius mcp`):** one JSON-RPC 2.0 catalog
  serves remote Streamable HTTP and local stdio (`darius mcp [--project <name>] [--url <url>]
  [--cwd <dir>] [--remote-only]`). It exposes `read` and `order` tools (local and remote tracker,
  jobs, Djinns, read-only DuckDB memory, S3 event flushes, SEP-3415 events, and one-way
  `darius_v2_push_tracker`) plus the canonical skills from `skills/` as MCP resources and prompts.
  Human-only `approve` actions are never exposed over MCP.
- **`darius console`, QR handoffs, and `/v2/ui`:** `darius pair` and `darius vault push` use
  one-scan phone QR handoffs for device pairing and encrypted credential staging. `darius console`
  provides an interactive TUI, plain-text Master Djinn chat, and ANSI-free `--exec` mode. The
  self-hosted Lut Gholein dashboard at `/v2/ui` serves fleet status, phone-first approvals
  (`/v2/ui/approve`), Djinns, paired device tokens, passkeys, and milestone search.
- **Zero-secret Machine Workers:** workers connect over `/v2/ws/worker` with repo-affinity routing,
  fail-closed rootless OCI (`container`) or `microvm` sandboxes, Control Plane LLM proxy turns
  (zero raw keys on workers), AAD-encrypted Run Journals, `exit 75` pinned fast paths, causal taint
  tracking, and single-use human-approved write execution.

Deep guides: [v2 Architecture](docs/v2/architecture.md), [Bay Deployment](docs/v2/bay-deploy.md),
[Cutover Checklist](docs/v2/cutover.md), and [Bay Manifest Example](deploy/bay.toml.example).

### darius v1 (CLI, local store, and S3 sync)

The v1 CLI, S3-synced store, unattended Claude Code runner, bubblewrap box, and React Router web
app stay active and backwards compatible until operator-approved cutover. The v1 design record
lives in [`docs/concept.md`](docs/concept.md).

## The words darius uses

Full list (including web terms): [`docs/glossary.md`](docs/glossary.md).

- **Project** (web: **workspace**): one tracked repo named by `.darius.toml`.
- **Host** (web: **machine**): one machine running darius with its own copy of the store.
- **Ritual**: recurring scheduled work backed by a skill. One execution is a **run** performed by a
  **djinn**.
- **Vigil**: a one-time check waiting for a date or an event, closed with a verdict.
- **Held run**: a run paused on a ritual's `hold` list until a person answers.
- **Candle**: a keyed problem that needs a human decision, open until answered, accepted, or out.
- **Policy**: a ritual's limits (`mode`: `off` / `report` / `act`, `may`, and `hold`).
- **Store**: local state outside your repo at `~/.local/share/darius`, optionally synced through an
  S3-compatible **bucket**.

## Quick start (one host, no bucket)

Requirements: Node 22.6+ or [Bun](https://bun.sh), git, and bubblewrap (`bwrap`) with unprivileged
user namespaces for boxed unattended runs (or set `[run] sandbox = "off"` in
`~/.config/darius/config.toml`).

```bash
cd ~/projects/acme-web
darius init                            # writes .darius.toml, links checkout, creates store tree
mkdir -p .claude/skills/daily-report   # write the ritual steps in SKILL.md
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
darius marker check                    # validate .darius.toml and skill path
git add .darius.toml .claude && git commit -m "add the daily report ritual"
darius run now daily-report --dry-run  # preview the run
darius run now daily-report            # run once in a headless Claude Code session
darius due                             # list due rituals and vigils
```

### Layout on disk

```text
# In the repo
~/projects/acme-web/
├── .darius.toml                # committed: project name, tz, kinds, rituals, policies
├── .claude/skills/<name>/SKILL.md
└── src/ ...

# On the host (never in git)
~/.local/bin/darius             # symlink to ~/.local/opt/darius/current/bin/darius
~/.local/opt/darius/versions/   # one shallow clone per installed release
~/.local/share/darius/<project>/ # items/, tracker/ (store mode), runs/, ledger/, blobs/, sync.json
~/.local/share/darius-snapshots/ # daily tar.gz backups
~/.config/darius/               # config.toml, credentials (0600), keys/ (0700), links.toml
~/.claude/skills/               # generated `darius` skill + procedure skills (see skills/README.md)
```

In store mode (`kinds = ["ritual", "vigil", "milestone"]`), the tracker tree lives outside git and
the checkout has no `.tracker` path. `darius root` prints the tree location.

## Install and update

darius installs into `~/.local/opt/darius` as versioned shallow clones with a `current` symlink.

1. Install the newest release (writes config skeleton, store dir, and systemd user timers):

   ```bash
   bash <(curl -fsSL https://raw.githubusercontent.com/AltanS/darius/main/scripts/install.sh)
   ```

2. On a bucket host, optionally install rootless SeaweedFS (`127.0.0.1:9910` and tailnet IP, never
   `0.0.0.0`) and create one credential file per host:

   ```bash
   DARIUS_CLIENT_HOSTS="host-b host-c" ~/.local/opt/darius/current/scripts/seaweedfs-install.sh
   ```

3. Add `[remote]` to `~/.config/darius/config.toml` and run `darius setup --remote`:

   ```toml
   [remote]
   endpoint = "http://127.0.0.1:9910"   # other hosts: http://<tailnet-ip>:9910
   bucket = "darius"
   region = "us-east-1"
   path_style = true
   allow_http = true                    # loopback or 100.64.0.0/10 only
   sse = true
   credentials = "~/.config/darius/credentials"
   ```

Select units per host with `[setup] units = ["sync", "vigil-sweep", "run-due", "web", "snapshot"]`.
To mirror every bucket project onto a host, set `[sync] mirror = true` (and optional
`mirror_exclude`). Mirrored copies skip work until you run `darius link` inside a checkout.

Update this host or push to other hosts over SSH (rolls back automatically if health checks fail):

```bash
darius update --check
darius update [vX.Y.Z] [--major]
darius update --hosts host-b,host-c
```

## Link a repo and onboard

Run `darius init` once per repo on each host. It writes `.darius.toml` (format `v = 3`), links the
checkout in `~/.config/darius/links.toml`, and creates the tracker tree in the store (or imports an
existing `.tracker/`).

```toml
# .darius.toml
v = 3
project = "acme-web"
tz = "Europe/Berlin"
max_mode = "report"
kinds = ["ritual", "vigil", "milestone"]
```

Use `darius link [--force|--list]` and `darius unlink [--project <name>]` to manage checkouts. To
move a deprecated git-mode `.tracker/` folder into the store, run:

```bash
darius onboard scan
darius onboard --dry-run
darius onboard
```

`darius onboard` verifies every file by SHA-256, updates `.darius.toml`, stages `git rm -r .tracker`,
and never commits. All worktrees of a checkout share the store tree. See
[`docs/marker.md`](docs/marker.md) for marker keys, policies, and skip reasons.

## Keys, sandbox, and backups

- **API keys:** store per-provider keys (`anthropic`, `openai`, `openrouter`, `google`) encrypted in
  `~/.config/darius/keys` with optional monthly budgets and workspace scoping. Set login order with
  `darius login set plan,key [--workspace <project>]`. See [`docs/keys.md`](docs/keys.md).
- **Run sandbox:** unattended runs default to the bubblewrap **box** (read-only store, config,
  `.git`, `.claude`, `.darius.toml`; brokered network proxy; fails closed as `box-broken`). Run
  `darius box check` before the first boxed run of a release, or inspect with `darius box status`.
  Configure `[run] sandbox = "box" | "mask" | "off"`, `[box]`, and `[run] behind = "warn" | "refuse"`
  in `config.toml`. Optional `watch = "hc"` streams headless runs in a terminal viewer. Details:
  [`docs/concept.md`](docs/concept.md).
- **Backups:** daily local `tar.gz` snapshots (optional S3 copy) live under
  `~/.local/share/darius-snapshots/`. Manage with `darius snapshot status|create|list` and recover
  with `darius restore`. Full playbooks: [`docs/backups.md`](docs/backups.md).

## Milestones, vigils, candles, and alerts

- **Milestones and specs:** plan work with `darius add milestone|spec`, `darius next`,
  `darius mark`, `darius verify-item`, `darius verify`, and `darius spec check`. Spec checklists
  carry `Command:` + `Expected:` checks or `Manual:` items; indexes are 0-based.
- **Vigils:** add one-shot checks with `darius vigil add <slug> --due YYYY-MM-DD|--in 7d|--until "..."`
  and close with `darius vigil close <slug> --verdict held|failed`. Pass `--candle <severity>` (with
  `--due`/`--in` or `--gate-command`) to light `vigil:<slug>` on failure and blow it out on pass.
- **Candles:** light and settle keyed problems with `darius candle light|list|show|answer|accept|blow-out|relight`
  (or `POST /api/candle/light` over the tailnet). Runs report candles in their result block and
  cannot call write verbs directly.
- **Email alerts and reports:** configure an HTTP mail API (no SMTP) with
  `darius email set --stdin < email-settings.json` (mode `0600`), test with `darius email test`, and
  set per-project recipients under `[email] to` in `.darius.toml`. Enable per-ritual report mail
  with `report_deliver = ["email"]`. Full behavior: [`docs/concept.md`](docs/concept.md) and
  [`docs/marker.md`](docs/marker.md).
- **Inbox and digest:** `darius inbox` lists every open item needing a person across workspaces;
  `darius digest [--since 24h|7d|ISO]` summarizes activity and spend. Toggle scheduled delivery with
  `darius digest daily on|off|status`.
- **Collie integration:** see [`docs/collie.md`](docs/collie.md).

## NixOS and Nix

The flake packages the same source without a build step. Pick either the app install or the Nix
module per host (`darius update` refuses Nix store installs).

```bash
nix run github:AltanS/darius -- --version
nix develop
nix flake check
```

Import `inputs.darius.homeManagerModules.default` and enable `services.darius` to manage config,
timers, and stamped skills declaratively. Keep secret files outside the Nix store, enable
`users.users.<name>.linger = true`, and add `pkgs.bubblewrap` when using the default box sandbox.

## Exit codes and commands

Exit codes follow the probe contract: `0` ok, `1` refused or failed, `2` usage error, `3`
inconclusive environment. Pass `--json` for machine-readable output and `--help` on any command
for exact flags and usage.

Run `darius help` for the complete command reference. Main groups:

- **v2 platform:** `console`, `pair`, `vault`, `v2`, `mcp`.
- **Setup and hosts:** `setup`, `update`, `doctor`, `box`, `harness`, `key`, `login`, `email`,
  `snapshot`, `restore`, `sync`, `skill`, `serve`.
- **Projects and work:** `init`, `onboard`, `link`, `unlink`, `root`, `marker`, `ritual`, `run`,
  `run-due`, `vigil`, `candle`, `inbox`, `digest`, `due`, `watch`, `collie`.
- **Tracker:** `status`, `list`, `show`, `next`, `add`, `mark`, `verify`, `verify-item`, `spec`,
  `milestone`, `tree`, `worklog`, `index`, `import`.

## Develop

```bash
bun install
(cd web && bun install)
./bin/darius --version
bun run check        # lint, typecheck, tests under Node and Bun
bun run test:legacy  # frozen legacy tracker CLI tests
python3 scripts/build_docs_site.py --check-leaks --out site
```

`bun run web:dev` starts the v1 web dev server (port 5747). Run `bun run web:build` after editing
v1 web inputs. Stable and next v1 web lanes bind ports 4747 and 4748 using
`~/.config/darius/{web,next}.env`.

## Reverse proxy

Set these in the v1 web lane env file when terminating HTTPS behind a proxy that forwards device
identity:

```bash
DARIUS_WEB_URL=https://darius.example.com
DARIUS_WEB_PROXY=100.x.y.z
DARIUS_WEB_PROXY_DEVICES=my-phone,my-laptop
# DARIUS_WEB_PROXY_HEADER=X-Tailnet-Device
# DARIUS_WEB_HOSTS=darius.example.com,darius-alt.example.com
```

darius trusts the identity header only from `DARIUS_WEB_PROXY` and verifies other callers via
`tailscale whois`. Unknown `Host` headers return `421` to block DNS rebinding.

## License

MIT. `tools/oxlint/anti-slop/` is a vendored copy of
[dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) under its own MIT license.
