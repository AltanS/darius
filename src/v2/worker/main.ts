/**
 * Standalone Machine Worker daemon entrypoint (`bun src/v2/worker/main.ts`).
 * Probes host drivers (`podman`, `/dev/kvm`), connects outbound to the Control Plane
 * `/v2/ws/worker` with jittered exponential backoff, and handles SIGTERM/SIGINT cleanly.
 */

import { hostname } from "node:os";

import { errorMessage } from "../../runtime.ts";
import type { IsolationDriver } from "../contracts/events.ts";
import { computeReconnectDelayMs, WorkerDaemon, type WorkerJobPlan } from "./daemon.ts";
import { detectAvailableDrivers } from "./microvm-driver.ts";
import { createLocalTestSandboxDriver, createOciSandboxDriver } from "./oci-driver.ts";
import type { PiModelProvider, PiTurnOutput } from "./pi-runtime.ts";
import { createControlPlaneProxyProvider, wsUrlToHttpBase } from "./proxy-provider.ts";
import { discoverWorkerRepos } from "./repos.ts";

export interface WorkerEnvConfig {
  readonly workerId: string;
  readonly controlPlaneWsUrl: string;
  readonly authToken: string | null;
  readonly ociImage: string;
  readonly defaultRepoPath: string;
  readonly exitAfterWelcome: boolean;
}

/** Parse Worker Daemon environment variables with safe defaults. */
export function parseWorkerEnv(env: Readonly<Record<string, string | undefined>>): WorkerEnvConfig {
  const workerId = (env.DARIUS_WORKER_ID ?? hostname()).trim() || "worker-1";
  const controlPlaneWsUrl =
    (env.DARIUS_CONTROL_PLANE_WS_URL ?? "ws://127.0.0.1:4747/v2/ws/worker").trim();
  const rawToken = env.DARIUS_WORKER_TOKEN?.trim() ?? "";
  const authToken = rawToken.length > 0 ? rawToken : null;
  const ociImage = (env.DARIUS_OCI_IMAGE ?? "docker.io/oven/bun:1").trim();
  const defaultRepoPath = (env.DARIUS_WORKER_REPO_PATH ?? process.cwd()).trim();
  const exitAfterWelcome = env.DARIUS_WORKER_EXIT_AFTER_WELCOME === "1";

  const parsed = new URL(controlPlaneWsUrl);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`DARIUS_CONTROL_PLANE_WS_URL must use ws:// or wss://, got ${parsed.protocol}`);
  }

  return {
    workerId,
    controlPlaneWsUrl,
    authToken,
    ociImage,
    defaultRepoPath,
    exitAfterWelcome,
  };
}

function createNoopProvider(): PiModelProvider {
  return {
    providerName: "deterministic-only",
    model: "none",
    async step(): Promise<PiTurnOutput> {
      return {
        assistantText: "No model provider configured on this worker.",
        toolCalls: [],
        done: true,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      };
    },
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

async function runWorkerMain(): Promise<void> {
  const cfg = parseWorkerEnv(process.env);
  const probed = detectAvailableDrivers();
  const drivers: readonly IsolationDriver[] =
    probed.drivers.length > 0 ? probed.drivers : ["container"];
  const discoveredRepos = discoverWorkerRepos(process.env);
  const httpBaseUrl = wsUrlToHttpBase(cfg.controlPlaneWsUrl);
  const sandboxDriver = probed.hasPodman
    ? createOciSandboxDriver({ image: cfg.ociImage })
    : createLocalTestSandboxDriver();

  const lifecycle = { stopping: false };
  let activeDaemon: WorkerDaemon | null = null;
  let attempt = 0;

  const stopAll = (signal: string): void => {
    if (lifecycle.stopping) return;
    lifecycle.stopping = true;
    console.log(JSON.stringify({ event: "darius.worker.shutdown", signal, workerId: cfg.workerId }));
    void (async () => {
      await activeDaemon?.stop();
      process.exit(0);
    })();
  };
  process.on("SIGTERM", () => stopAll("SIGTERM"));
  process.on("SIGINT", () => stopAll("SIGINT"));

  const shouldRun = (): boolean => !lifecycle.stopping;

  while (shouldRun()) {
    const disconnected = Promise.withResolvers<void>();
    const welcomed = Promise.withResolvers<void>();

    const daemon = new WorkerDaemon({
      workerId: cfg.workerId,
      controlPlaneWsUrl: cfg.controlPlaneWsUrl,
      authToken: cfg.authToken,
      drivers,
      repos: discoveredRepos.slugs,
      sandboxDriver,
      provider: createNoopProvider(),
      providerFactory:
        cfg.authToken !== null
          ? ({ runId, workspaceId, requestedModel }) =>
              createControlPlaneProxyProvider({
                httpBaseUrl,
                authToken: cfg.authToken ?? "",
                runId,
                workspaceId,
                requestedModel: requestedModel ?? undefined,
              })
          : undefined,
      resolveJobPlan: (opts): WorkerJobPlan => {
        const slugCandidate = opts.repoSlug ?? opts.workspaceId;
        const directPath = discoveredRepos.bySlug.get(slugCandidate) ?? discoveredRepos.bySlug.get(opts.workspaceId);
        let matchedPath = directPath;
        if (matchedPath === undefined) {
          const norm = slugCandidate.trim().toLowerCase();
          for (const [k, v] of discoveredRepos.bySlug.entries()) {
            if (k.trim().toLowerCase() === norm) {
              matchedPath = v;
              break;
            }
          }
        }
        const repoPath = matchedPath ?? cfg.defaultRepoPath;
        const repoSlug = opts.repoSlug ?? opts.workspaceId;
        const branchNote = opts.branchRef ?? `darius/run-${opts.runId}`;
        return {
          systemPrompt: [
            `You are a sandboxed Task Djinn executing on repository '${repoSlug}' (mounted at /workspace/${repoSlug}) on branch '${branchNote}'.`,
            "You have three sandbox tools: sandbox_read_file, sandbox_write_file, and sandbox_exec.",
            "The sandbox runs with zero network access and zero host secrets. Any files you write inside the repo worktree are committed automatically outside the sandbox onto your branch when you finish.",
            "Keep changes minimal, verify your work with sandbox_exec when useful, and return a concise plain summary of what you inspected or changed.",
          ].join("\n"),
          prompt: opts.prompt !== undefined && opts.prompt.trim().length > 0 ? opts.prompt : `Run ${opts.runId} for ${repoSlug}`,
          repoPath,
          repoSlug,
          checkCommand: opts.checkCommand,
        };
      },
      onWelcome: () => {
        attempt = 0;
        console.log(
          JSON.stringify({
            event: "darius.worker.connected",
            workerId: cfg.workerId,
            drivers,
            repos: discoveredRepos.slugs,
            hasPodman: probed.hasPodman,
            hasKvm: probed.hasKvm,
          }),
        );
        welcomed.resolve();
      },
      onDisconnect: () => {
        disconnected.resolve();
      },
    });
    activeDaemon = daemon;

    try {
      await daemon.start();
      if (cfg.exitAfterWelcome) {
        await welcomed.promise;
        await daemon.stop();
        return;
      }
      await disconnected.promise;
    } catch (cause) {
      console.error(
        JSON.stringify({
          event: "darius.worker.connect_error",
          workerId: cfg.workerId,
          attempt,
          error: errorMessage(cause),
        }),
      );
    }

    if (!shouldRun()) break;
    const delayMs = computeReconnectDelayMs(attempt);
    attempt += 1;
    console.log(JSON.stringify({ event: "darius.worker.reconnecting", workerId: cfg.workerId, delayMs }));
    await sleep(delayMs);
  }
}

if (import.meta.main) {
  try {
    await runWorkerMain();
  } catch (cause) {
    console.error(`darius-worker failed: ${errorMessage(cause)}`);
    process.exit(1);
  }
}
