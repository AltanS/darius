/**
 * Standalone Machine Worker daemon entrypoint (`bun src/v2/worker/main.ts`).
 * Probes host drivers (`podman`, `/dev/kvm`, `microvm-run`) fail-closed,
 * connects outbound to the Control Plane `/v2/ws/worker` with jittered
 * exponential backoff, and handles SIGTERM/SIGINT cleanly.
 */

import { hostname } from "node:os";

import { errorMessage } from "../../runtime.ts";
import type { IsolationDriver } from "../contracts/events.ts";
import { isString, parseJsonRecord } from "../contracts/json.ts";
import type { CapabilityProxyRule, SandboxDriver } from "../contracts/sandbox.ts";
import {
  computeReconnectDelayMs,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_APPROVAL_TTL_MS,
  MIN_APPROVAL_TTL_MS,
  WorkerDaemon,
  type ExecuteApprovedWriteInput,
  type ExecuteApprovedWriteResult,
  type LightCandleInput,
  type LightCandleResult,
  type WorkerJobPlan,
} from "./daemon.ts";
import { createHttpFetchExecutor } from "./http-fetch.ts";
import {
  createMicroVmSandboxDriver,
  detectAvailableDrivers,
  type DriverProbeResult,
} from "./microvm-driver.ts";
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
  readonly allowUnsafeLocalTestDriver: boolean;
  readonly httpAllowDomains: readonly string[];
  readonly approvalTtlMs: number;
}

export interface ResolveWorkerDriversOptions {
  readonly probed: DriverProbeResult;
  readonly ociImage: string;
  readonly allowUnsafeLocalTestDriver?: boolean;
}

export interface ResolvedWorkerDrivers {
  readonly drivers: readonly IsolationDriver[];
  readonly sandboxDrivers: ReadonlyMap<IsolationDriver, SandboxDriver>;
  readonly primaryDriver: SandboxDriver;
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
  const allowUnsafeLocalTestDriver = env.DARIUS_ALLOW_UNSAFE_LOCAL_TEST_DRIVER === "1";
  const rawAllowDomains = env.DARIUS_WORKER_HTTP_ALLOW_DOMAINS ?? "";
  const httpAllowDomains = rawAllowDomains
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d.length > 0);
  const rawApprovalTtl = env.DARIUS_WORKER_APPROVAL_TTL_MS?.trim() ?? "";
  let approvalTtlMs = DEFAULT_APPROVAL_TTL_MS;
  if (rawApprovalTtl.length > 0) {
    if (!/^\d+$/u.test(rawApprovalTtl)) {
      throw new Error(
        `DARIUS_WORKER_APPROVAL_TTL_MS must be an integer between ${String(MIN_APPROVAL_TTL_MS)} and ${String(MAX_APPROVAL_TTL_MS)} ms`,
      );
    }
    const parsedTtl = Number(rawApprovalTtl);
    if (!Number.isSafeInteger(parsedTtl) || parsedTtl < MIN_APPROVAL_TTL_MS || parsedTtl > MAX_APPROVAL_TTL_MS) {
      throw new Error(
        `DARIUS_WORKER_APPROVAL_TTL_MS must be an integer between ${String(MIN_APPROVAL_TTL_MS)} and ${String(MAX_APPROVAL_TTL_MS)} ms`,
      );
    }
    approvalTtlMs = parsedTtl;
  }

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
    allowUnsafeLocalTestDriver,
    httpAllowDomains,
    approvalTtlMs,
  };
}

/**
 * Build the fail-closed sandbox driver map from host probe results.
 * Never silently falls back to `createLocalTestSandboxDriver()` unless explicitly opted in.
 */
export function resolveWorkerDrivers(opts: ResolveWorkerDriversOptions): ResolvedWorkerDrivers {
  const sandboxDrivers = new Map<IsolationDriver, SandboxDriver>();
  const drivers: IsolationDriver[] = [];

  if (opts.probed.hasPodman) {
    sandboxDrivers.set("container", createOciSandboxDriver({ image: opts.ociImage }));
    drivers.push("container");
  }
  if (opts.probed.hasKvm && opts.probed.hasMicroVmRunner) {
    sandboxDrivers.set("microvm", createMicroVmSandboxDriver());
    drivers.push("microvm");
  }

  if (sandboxDrivers.size === 0) {
    if (opts.allowUnsafeLocalTestDriver === true) {
      sandboxDrivers.set("container", createLocalTestSandboxDriver());
      drivers.push("container");
    } else {
      throw new Error("no supported sandbox driver found (podman or KVM+microvm-run required)");
    }
  }

  const primaryDriver = sandboxDrivers.get("container") ?? sandboxDrivers.get("microvm");
  if (primaryDriver === undefined) {
    throw new Error("no supported sandbox driver found (podman or KVM+microvm-run required)");
  }

  return {
    drivers,
    sandboxDrivers,
    primaryDriver,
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

function buildReadOnlyProxyRules(configuredDomains: readonly string[]): readonly CapabilityProxyRule[] {
  const domains = new Set<string>();
  for (const domain of configuredDomains) {
    const clean = domain.trim().toLowerCase();
    if (clean.length > 0) domains.add(clean);
  }
  return [...domains].map((domain) => ({ domain, methods: ["GET", "HEAD"] }));
}

async function executeApprovedWriteViaControlPlane(
  httpBaseUrl: string,
  authToken: string | null,
  input: ExecuteApprovedWriteInput,
): Promise<ExecuteApprovedWriteResult> {
  const headers = new Headers({ "content-type": "application/json" });
  if (authToken !== null && authToken.length > 0) {
    headers.set("authorization", `Bearer ${authToken}`);
  }
  try {
    const res = await fetch(`${httpBaseUrl}/v2/approvals/${encodeURIComponent(input.approvalId)}/execute`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        method: input.method,
        url: input.url,
        credentialLabel: input.credentialLabel,
        contentType: input.contentType,
        body: input.body,
        attempt: input.attempt,
        expiresAt: input.expiresAt,
        sourceEventIds: [...input.sourceEventIds],
      }),
    });
    const text = await res.text();
    const parsed = parseJsonRecord(text);
    if (!res.ok) {
      const errMsg = parsed.ok && isString(parsed.value.error) ? parsed.value.error : text.slice(0, 300);
      return { ok: false, status: res.status, error: errMsg };
    }
    const preview = parsed.ok && isString(parsed.value.responsePreview) ? parsed.value.responsePreview : text.slice(0, 300);
    return { ok: true, status: res.status, responsePreview: preview };
  } catch (cause) {
    return { ok: false, status: 502, error: errorMessage(cause) };
  }
}

async function lightCandleViaControlPlane(
  httpBaseUrl: string,
  authToken: string | null,
  input: LightCandleInput,
): Promise<LightCandleResult> {
  const headers = new Headers({ "content-type": "application/json" });
  if (authToken !== null && authToken.length > 0) {
    headers.set("authorization", `Bearer ${authToken}`);
  }
  try {
    const res = await fetch(`${httpBaseUrl}/v2/candles/light`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        workspaceId: input.workspaceId,
        key: input.key,
        title: input.title,
        body: input.body,
        severity: input.severity,
      }),
    });
    const text = await res.text();
    const parsed = parseJsonRecord(text);
    if (!res.ok) {
      const errMsg = parsed.ok && isString(parsed.value.error) ? parsed.value.error : text.slice(0, 300);
      return { ok: false, status: res.status, error: errMsg };
    }
    const candleId = parsed.ok && isString(parsed.value.candleId) ? parsed.value.candleId : undefined;
    const state = parsed.ok && isString(parsed.value.state) ? parsed.value.state : undefined;
    return { ok: true, status: res.status, candleId, state };
  } catch (cause) {
    return { ok: false, status: 502, error: errorMessage(cause) };
  }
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
  const resolvedDrivers = resolveWorkerDrivers({
    probed,
    ociImage: cfg.ociImage,
    allowUnsafeLocalTestDriver: cfg.allowUnsafeLocalTestDriver,
  });
  const discoveredRepos = discoverWorkerRepos(process.env);
  const httpBaseUrl = wsUrlToHttpBase(cfg.controlPlaneWsUrl);

  const lifecycle = { stopping: false };
  let reconnectAttempt = 0;
  let connectedOnce = false;
  let disconnected = Promise.withResolvers<void>();
  let welcomed = Promise.withResolvers<void>();

  const daemon = new WorkerDaemon({
    workerId: cfg.workerId,
    controlPlaneWsUrl: cfg.controlPlaneWsUrl,
    authToken: cfg.authToken,
    drivers: resolvedDrivers.drivers,
    repos: discoveredRepos.slugs,
    approvalTtlMs: cfg.approvalTtlMs,
    sandboxDriver: resolvedDrivers.primaryDriver,
    sandboxDrivers: resolvedDrivers.sandboxDrivers,
    provider: createNoopProvider(),
    providerFactory: ({ runId, workspaceId, attempt, requestedModel, getExternalTaintEventIds }) =>
      createControlPlaneProxyProvider({
        httpBaseUrl,
        authToken: cfg.authToken,
        runId,
        workspaceId,
        attempt,
        requestedModel: requestedModel ?? undefined,
        getExternalTaintEventIds,
      }),
    createHttpFetchClient: (fetchOpts) => {
      const proxyRules = buildReadOnlyProxyRules(cfg.httpAllowDomains);
      if (proxyRules.length === 0) return null;
      const sealClient = fetchOpts.fixedAllowedUrls.length > 0 || (fetchOpts.sealed && cfg.httpAllowDomains.length === 0);
      return createHttpFetchExecutor({
        mode: fetchOpts.mode,
        readsUntrustedExternal: true,
        proxyRules,
        initialCassette: fetchOpts.initialCassette,
        sealed: sealClient,
        fixedAllowedUrls: fetchOpts.fixedAllowedUrls,
      });
    },
    executeApprovedWrite: (input) => executeApprovedWriteViaControlPlane(httpBaseUrl, cfg.authToken, input),
    lightCandle: (input) => lightCandleViaControlPlane(httpBaseUrl, cfg.authToken, input),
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
      const hasHttpRead = cfg.httpAllowDomains.length > 0;
      const readsUntrustedExternal =
        hasHttpRead || opts.readsUntrustedExt === true || opts.trustLabel === "untrusted_external";
      const toolNotes = [
        "You have sandbox tools: sandbox_read_file, sandbox_write_file, and sandbox_exec.",
        ...(hasHttpRead
          ? [
              "You also have read-only http_fetch (GET/HEAD only, outside the sandbox, recorded to cassette, SSRF-protected) for allowed external URLs. Pass extractText: true to strip HTML boilerplate or contains: [...] to check substrings across the full fetched body before truncation.",
            ]
          : []),
        "Use light_candle to alert the human operator with a keyed Candle whenever a vigil check fails, drifts, or needs a ruling.",
        "If an external HTTP write is needed, use propose_external_write so the human operator approves the exact hashed payload and Bay executes it once using vaulted credentials.",
      ];
      return {
        systemPrompt: [
          `You are a sandboxed Task Djinn executing on repository '${repoSlug}' (mounted at /workspace/${repoSlug}) on branch '${branchNote}'.`,
          ...toolNotes,
          "The sandbox runs with zero network access and zero host secrets. Any files you write inside the repo worktree are committed automatically outside the sandbox onto your branch when you finish.",
          "Keep changes minimal, verify your work with sandbox_exec when useful, and return a concise plain summary of what you inspected or changed.",
        ].join("\n"),
        prompt: opts.prompt !== undefined && opts.prompt.trim().length > 0 ? opts.prompt : `Run ${opts.runId} for ${repoSlug}`,
        repoPath,
        repoSlug,
        checkCommand: opts.checkCommand,
        readsUntrustedExternal,
        capabilityPolicy: {
          http_fetch: hasHttpRead ? "allow" : "deny",
          light_candle: "allow",
          propose_external_write: "allow",
        },
      };
    },
    onWelcome: () => {
      reconnectAttempt = 0;
      console.log(
        JSON.stringify({
          event: "darius.worker.connected",
          workerId: cfg.workerId,
          drivers: resolvedDrivers.drivers,
          repos: discoveredRepos.slugs,
          hasPodman: probed.hasPodman,
          hasKvm: probed.hasKvm,
          hasMicroVmRunner: probed.hasMicroVmRunner,
        }),
      );
      welcomed.resolve();
    },
    onDisconnect: () => {
      disconnected.resolve();
    },
  });

  const stopAll = (signal: string): void => {
    if (lifecycle.stopping) return;
    lifecycle.stopping = true;
    console.log(JSON.stringify({ event: "darius.worker.shutdown", signal, workerId: cfg.workerId }));
    void (async () => {
      await daemon.stop();
      process.exit(0);
    })();
  };
  process.on("SIGTERM", () => stopAll("SIGTERM"));
  process.on("SIGINT", () => stopAll("SIGINT"));

  const shouldRun = (): boolean => !lifecycle.stopping;

  while (shouldRun()) {
    disconnected = Promise.withResolvers<void>();
    welcomed = Promise.withResolvers<void>();

    try {
      if (!connectedOnce) {
        await daemon.start();
        connectedOnce = true;
      } else {
        await daemon.reattachSocket();
      }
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
          attempt: reconnectAttempt,
          error: errorMessage(cause),
        }),
      );
    }

    if (!shouldRun()) break;
    const delayMs = computeReconnectDelayMs(reconnectAttempt);
    reconnectAttempt += 1;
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
