# Console & Web UI

Darius provides two human operator surfaces backed by the same Control Plane API: the terminal console (`darius console`) and the server-rendered web dashboard (`/v2/ui`).

## Terminal console (`darius console`)

Run `darius console` in a TTY for an interactive session to inspect fleet status, switch workspaces, chat with a Master Djinn, check workers, and run read-only SQL memory queries.

For scripts and quick one-off checks, use non-interactive `--exec`:

```bash
darius console status
darius console --exec "/workers"
darius console --exec "/candles list"
darius console --exec "/djinn list"
```

Run `/help` inside the console (or export `console.json` via `scripts/export_docs_ref.ts`) for every slash command and subcommand.

Client settings live in `~/.config/darius/v2-console.json`, and paired bearer tokens live in `0600 ~/.config/darius/v2-secrets.json` (override the folder with `DARIUS_CONFIG_DIR`).

## Web dashboard (`/v2/ui`)

The Control Plane serves a zero-CDN, mobile-friendly web UI at `/v2/ui` with light and dark themes:

- **Overview (`/v2/ui`):** Lit Candles, pending approvals, online workers, recent runs, and instant cross-workspace Milestone Finder.
- **Workspace views:** Master and Task Djinn chat threads, milestones/specs/worklogs, scheduled jobs, and read-only SQL event memory queries.
- **Phone-first approvals (`/v2/ui/approve`):** Dedicated confirmation screen for pending approvals, lit Candles, QR pairing handoffs, and vaulted key staging. Supports GET query pre-fill (`handoff=<id>`) with hold-to-confirm; GET requests never mutate state.
- **Models & Keys (`/v2/ui/settings/models`):** Live provider model discovery, default tier selection, vaulted key status, token revocation, and WebAuthn passkey management.

## One-scan QR workflows

When running on a non-approver workstation (under device-split approvals), interactive CLI commands print a terminal QR code linking straight to `/v2/ui/approve` on your approver phone:

- **Pair a workstation:** `darius pair --url https://darius.example.internal --scope order` mints a `read` or `order` token locally (never `approve`), displays a QR confirmation link, and saves the paired token once approved.
- **Stage a vaulted key:** `darius vault push --provider anthropic --from-stdin` encrypts and stages a provider secret without putting secrets in CLI flags, URLs, QR codes, or terminal output.
