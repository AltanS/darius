# darius

Darius is a self-hosted control plane and sandboxed runner for autonomous engineering tasks, scheduled checks, and milestone tracking across your repositories. Zero LLM API keys or external credentials ever enter agent containers.

A central PostgreSQL 17 server coordinates durable workspace agents (**Djinns**), scheduled jobs, a 4-layer memory engine (bi-temporal beliefs, secret scrubber, recursive causal quarantine, and hybrid Postgres + DuckDB Parquet archive), and an immutable event log. Human operators control spend, risky external writes, and open decisions (**Candles**) through Collie Hill and Tree screens, stateless `darius acp`, an MCP server, break-glass `darius admin` over SSH, or the legacy console (`darius console`) and web UI (`/v2/ui`).

**Website & Docs:** [https://darius.sprqvntrs.com](https://darius.sprqvntrs.com) · **Quickstart:** [docs/v2/quickstart.md](docs/v2/quickstart.md) · **Collie Hub Setup:** [docs/v2/collie-hub-setup.md](docs/v2/collie-hub-setup.md) · **Glossary:** [docs/glossary.md](docs/glossary.md)

## Install

Requires **Bun 1.1+** or **Node.js 22.6+**. Sandboxed worker runs use rootless **Podman** on Linux.

```bash
# Install the CLI from source
git clone https://github.com/AltanS/darius.git
cd darius
bun install
bun src/cli.ts --version
```

See [Install & Runtimes](docs/v2/install.md) for the installer script, Nix flake, and Control Plane Docker image.

## 5-Minute Quickstart (Local)

Start the Control Plane locally bound to loopback (the default `HOST` binds all interfaces, so pass `HOST=127.0.0.1` for local use):

```bash
HOST=127.0.0.1 PORT=4747 bun src/v2/main.ts
```

Without `DATABASE_URL`, the server starts with an ephemeral in-memory store for testing. Open `http://127.0.0.1:4747/v2/ui` in your browser, or connect a local worker in a second terminal:

```bash
DARIUS_CONTROL_PLANE_WS_URL=ws://127.0.0.1:4747/v2/ws/worker \
  DARIUS_WORKER_REPOS="my-app=/path/to/my-app" \
  bun src/v2/worker/main.ts
```

Check fleet status or open the interactive terminal console:

```bash
darius console --exec "/workers"
darius console
```

See [5-Minute Quickstart](docs/v2/quickstart.md) for PostgreSQL setup, adding vaulted provider keys, and running a first job.

## 3-Step Adoption Ladder (Collie -> Cron -> Darius Hub)

Adopt only the layer you need, verify each rung with one proof command, and step down offline in one command:

1. **Rung 1: Collie Standalone.** Run local sandboxed agents (`claude-agent-acp`, `agy acp`, `codex-acp`, `claude-danger`, `bwrap-check`) via `~/.config/collie/runners.toml` with zero central server.
   - Proof: `collie runner doctor && collie asks list`
   - Offline break-glass step-down: `collie session stop --all`
2. **Rung 2: Cron + Net-None Deterministic Checks.** Add recurring jobs (`executor = "collie"`) that run `$0` `bwrap-check` probes and optional pinned fast paths before dispatching a boxed runner with `on_offline` (`skip`, single-coalesced `queue`, or `fallback:<runner>`) and fleet bucket budgets.
   - Proof: `darius due --json && bun scripts/gen_collie_wire_client.ts --self-check`
   - Offline break-glass step-down: `darius admin pause-all-jobs --database-url "$DATABASE_URL"`
3. **Rung 3: Darius Hub (Bay Postgres + Memory + Djinn Harness + ACP).** Attach via two open plugs: stateless `darius acp --project <project_id>` over stdio and Collie Wire v2 RPC with split `dispatch` and narrow `post_candle` (`candle_push`) Warrants, or run completely headlessly over MCP (`darius mcp --remote-only`) and break-glass SSH (`darius admin`).
   - Proof: `bun run lint && bun x tsc --noEmit && bun test test/v2-djinn-harness-replay.test.ts test/v2-darius-acp.test.ts test/v2-admin-and-tree-screens.test.ts`
   - Offline break-glass step-down: `darius admin pause-all-jobs --database-url "$DATABASE_URL" && darius admin answer-candle --workspace <slug> --key <candle-key> --action out --database-url "$DATABASE_URL"`

See [Collie Hub Setup & `runners.toml`](docs/v2/collie-hub-setup.md) for copy-paste runner templates and [M118 Cutover Parity](docs/v2/m118-cutover-parity.md) for the live cutover gate before removing legacy worker/UI surfaces.

## Documentation

- **Website:** [https://darius.sprqvntrs.com](https://darius.sprqvntrs.com)
- **Start:** [5-Minute Quickstart](docs/v2/quickstart.md), [Install & Runtimes](docs/v2/install.md), [Collie Hub Setup & `runners.toml`](docs/v2/collie-hub-setup.md)
- **Learn:** [Architecture & Core Concepts](docs/v2/architecture.md), [MCP Server & Events](docs/v2/mcp.md), [Console & Web UI](docs/v2/console-and-ui.md), [Glossary](docs/glossary.md)
- **Operate:** [Self-Hosting Control Plane & Workers](docs/v2/self-hosting.md), [Security & Approvals](docs/v2/security.md), [Workspace Marker (.darius.toml)](docs/marker.md), [Vaulted Keys & Spend Caps](docs/keys.md), [M118 Cutover Parity](docs/v2/m118-cutover-parity.md)
- **Migrate:** [Migrating from v1](docs/v2/cutover.md)

## Generated References & CLI Help

Do not look for hand-maintained flag or tool lists here. Query live code directly:

- `darius help` and `darius help <command>`: registered CLI commands and usage.
- `darius console --exec "/help"`: interactive console slash commands.
- `bun scripts/export_docs_ref.ts --out ./site-ref`: exports machine-readable `schemaVersion: 1` JSON for CLI commands, console commands, MCP tools/resources/prompts/events, environment variables, and DuckDB views.

## Development

```bash
bun run check        # oxlint, strict tsc, and Node + Bun test suites
bun run test:legacy  # frozen legacy tracker tests
python3 scripts/build_docs_site.py --check-leaks --out /tmp/darius-site
```

See [AGENTS.md](AGENTS.md) for contributor rules and version-bump conventions.

## License

MIT. Third-party attributions:

- `vendor/collie-durable-sdk/` is MIT licensed (see `vendor/collie-durable-sdk/LICENSE`).
- `src/v2/web/assets/cinzel-{500,600}.woff2` are licensed under the SIL Open Font License 1.1 (see `src/v2/web/assets/OFL-Cinzel.txt`).
