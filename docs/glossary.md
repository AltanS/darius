# Glossary

Canonical vocabulary for Darius. One term means one thing across the Control Plane, CLI, console, MCP, and web UI.

## Core v2 platform terms

- **Control Plane:** Central server backed by PostgreSQL 17 (`bun src/v2/main.ts`) that owns workspaces, Djinns, scheduled jobs, Candles, approvals, vaulted keys, and `/v2/ui`.
- **Workspace:** A tracked project or repository registered on the Control Plane with its own Master Djinn, milestones, specs, jobs, and spend cap.
- **Machine Worker:** Stateless outbound daemon (`bun src/v2/worker/main.ts`) connected to `/v2/ws/worker` that executes Task Djinns inside rootless `podman` containers (`--network=none`) with zero raw LLM keys.
- **Master Djinn:** One persistent coordinator agent per workspace on the Control Plane. Holds conversation history, receives scheduled triggers, lights Candles, and spawns Task Djinns.
- **Task Djinn:** Ephemeral worker run executing a concrete task inside an isolated sandbox on a `darius/<slug>` git branch.
- **Job:** Scheduled, event-triggered, or manual work definition stored in Postgres (`scheduleCron`, optional `skillPath`, `instructions`, and `fixedAllowedUrls`). Replaces local v1 rituals.
- **Run:** One execution attempt of a Job or Task Djinn, tracked in Postgres `runs` with checkpoints in `run_journal`.
- **Candle:** A keyed problem requiring human judgment (`lit`, `answered`, `accepted`, `out`) with severity (`critical`, `high`, `medium`, `low`, `info`). Repeated alerts on the same key update one Candle.
- **Approval:** A paused capability request (such as `propose_external_write` or workspace adoption) awaiting human confirmation at `approve` scope, denial at `order` scope, or TTL expiry.
- **Approver Device:** A trusted device listed in `APPROVER_DEVICES` (typically a paired phone) permitted to execute `approve`-scope actions under device-split mode (`REQUIRE_PASSKEY_APPROVE=0`).
- **Passkey Step-Up:** WebAuthn user-verification flow (`REQUIRE_PASSKEY_APPROVE=1`) gating human-only `approve` mutations.
- **QR Handoff:** Single-use confirmation flow (`darius pair`, `darius vault push`, `/v2/ui/approve?handoff=...`) allowing a workstation to request confirmation from an approver phone without putting secrets in URLs or QR codes.
- **Token Scope:** Authorization level (`read`, `order`, or strictly human-only `approve`). MCP servers never hold `approve`.
- **Trust Zone & Trust Label:** Immutable event provenance tagging (`trusted` for human rulings, `untrusted` / `untrusted_internal` / `untrusted_external` for agent and external inputs).
- **Finding:** A structured issue recorded by a run (`finding.recorded`) and queried through DuckDB views.
- **Milestone:** A tracked unit of work in a workspace (`not_started`, `in_progress`, `blocked`, `complete`, `archived`, `deferred`, `closed`) containing specs and a summary.
- **Spec:** A concrete work specification inside a milestone with dependencies (`depends_on`) and a verification checklist (`spec_checks`).
- **Worklog:** A persistent thread of engineering notes, decisions, artifacts, and reviews linked to a workspace, milestone, or spec.
- **Pinned Fast Path:** A read-only Bun script pinned in Git for a recurring job that prints `{ "summary", "writes" }` and exits `75` on drift to fall back to the LLM path.
- **Console (`darius console`):** Interactive terminal TUI and `--exec` client talking to the Control Plane over HTTPS.

## Legacy v1 UI vocabulary

These lowercase terms remain defined here for compatibility with the legacy v1 `web/` UI (`web/app/lib/terms.ts`):

- **machine**: a computer running the legacy local CLI or worker daemon.
- **workspace**: a tracked project in the dashboard.
- **ritual**: legacy local scheduled work definition (superseded by Control Plane Jobs in v2).
- **djinn**: unattended agent session executing work (persistent Master Djinn or ephemeral Task Djinn in v2).
- **run**: one execution of a ritual or job.
- **vigil**: a one-time or recurring deterministic check that flags problems when its condition fails.
- **candle**: a keyed problem requiring human decision.
- **finding**: an issue reported by a run until fixed or closed.
- **milestone**: a tracked project plan containing specs and verification progress.
- **copy**: a workspace mirror displayed on a host that does not execute its runs.
- **sandbox check**: verification that the local sandbox runtime is functional.
- **question**: a prompt paused for human input before work continues.
- **spec**: one piece of planned work inside a milestone with checklist items.
- **profile**: a named agent-launch preset in legacy v1 `.darius.toml`.
- **harness**: the agent runner binary executing turns (for example Pi runtime in v2 or Claude Code in legacy v1).
- **key**: a provider API secret stored in the Control Plane vault (v2) or legacy local sealed store (v1).
- **follow-up**: a continuation run started after human answers or rulings.
- **late**: a scheduled run whose due window passed without starting.
