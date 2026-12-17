/**
 * Two-driver SandboxDriver seam, simple untrusted-input isolation rule,
 * Capability Proxy rule types, and plain git branch handoff refs.
 */

import type { IsolationDriver } from "./events.ts";
import type { ParseResult } from "./json.ts";
import { err, ok } from "./json.ts";

export type SandboxNetworkMode = "none" | "proxy_ro" | "proxy_rw";

export interface IsolationPrecedence {
  readonly globalDefault?: IsolationDriver;
  readonly workspaceDefault?: IsolationDriver | null;
  readonly jobOverride?: IsolationDriver | null;
}

export interface GitBranchHandoff {
  readonly repoSlug: string;
  readonly branchRef: string;
  readonly baseCommitSha: string;
  readonly source: "operator_manual" | "djinn";
}

export interface CapabilityProxyRule {
  readonly domain: string;
  readonly methods: readonly ("GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE")[];
  readonly keyLabel?: string;
}

export interface SandboxMount {
  readonly repoSlug: string;
  readonly worktreePath: string;
  readonly readOnly: boolean;
}

export interface DepCacheMount {
  readonly hostPath: string;
  readonly containerPath: string;
  readonly lockfileHash: string;
}

export interface FastPathMount {
  readonly hostPath: string;
  readonly containerPath: string;
}

export interface FastPathPin {
  readonly blobSha: string;
  readonly imageDigest: string;
  readonly command: readonly string[];
  readonly policyJson: string;
  readonly trustedEventId: string;
}

export interface FastPathWriteIntent {
  readonly path: string;
  readonly content: string;
}

export interface FastPathOutput {
  readonly summary: string;
  readonly writes: readonly FastPathWriteIntent[];
}

export interface SandboxSpec {
  readonly runId: string;
  readonly workspaceId: string;
  readonly driver: IsolationDriver;
  readonly networkMode: SandboxNetworkMode;
  readonly readsUntrustedExternal: boolean;
  readonly allowMutatingCapabilities: boolean;
  readonly mounts: readonly SandboxMount[];
  readonly depCacheMounts?: readonly DepCacheMount[];
  readonly fastPathMount?: FastPathMount | null;
  readonly proxyRules: readonly CapabilityProxyRule[];
  readonly wallTimeoutMs: number;
}

export interface ExecOpts {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: ReadonlyArray<readonly [string, string]>;
  readonly stdin?: Uint8Array | string;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface SandboxHandle {
  exec(cmd: readonly string[], opts?: ExecOpts): Promise<ExecResult>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  destroy(): Promise<void>;
}

export interface SandboxDriver {
  readonly kind: IsolationDriver;
  create(spec: SandboxSpec): Promise<SandboxHandle>;
}

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/u;
const PROTECTED_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "HEAD"]);
const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Resolve sandbox driver: job override -> workspace default -> global default ("container"). */
export function resolveIsolationDriver(opts: IsolationPrecedence): IsolationDriver {
  if (opts.jobOverride === "container" || opts.jobOverride === "microvm") return opts.jobOverride;
  if (opts.workspaceDefault === "container" || opts.workspaceDefault === "microvm") return opts.workspaceDefault;
  return opts.globalDefault ?? "container";
}

/**
 * Enforce the simple untrusted-input isolation rule and basic sandbox bounds.
 * Jobs reading untrusted external text cannot use outbound writes or mutating capabilities.
 */
export function validateSandboxSpec(spec: SandboxSpec): ParseResult<SandboxSpec> {
  if (spec.runId.trim().length === 0) return err("runId must be non-empty");
  if (spec.workspaceId.trim().length === 0) return err("workspaceId must be non-empty");
  if (spec.wallTimeoutMs <= 0) return err("wallTimeoutMs must be positive");

  if (spec.readsUntrustedExternal) {
    if (spec.networkMode === "proxy_rw") {
      return err("untrusted external input jobs cannot use proxy_rw network mode");
    }
    if (spec.allowMutatingCapabilities) {
      return err("untrusted external input jobs cannot enable mutating capabilities");
    }
    for (const rule of spec.proxyRules) {
      if (rule.methods.some((method) => WRITE_METHODS.has(method))) {
        return err(`untrusted external input jobs cannot allow write HTTP method on ${rule.domain}`);
      }
    }
  }

  if (spec.depCacheMounts !== undefined) {
    for (const dep of spec.depCacheMounts) {
      if (dep.hostPath.trim().length === 0) return err("depCacheMount hostPath must be non-empty");
      if (!dep.containerPath.startsWith("/")) return err("depCacheMount containerPath must be absolute");
      if (dep.containerPath.split("/").includes("..")) {
        return err("depCacheMount containerPath must not contain '..'");
      }
      if (dep.lockfileHash.trim().length === 0) return err("depCacheMount lockfileHash must be non-empty");
    }
  }

  if (spec.fastPathMount !== undefined && spec.fastPathMount !== null) {
    if (spec.fastPathMount.hostPath.trim().length === 0) {
      return err("fastPathMount hostPath must be non-empty");
    }
    const containerPath = spec.fastPathMount.containerPath;
    if (!containerPath.startsWith("/")) {
      return err("fastPathMount containerPath must be absolute");
    }
    if (containerPath.split("/").includes("..")) {
      return err("fastPathMount containerPath must not contain '..'");
    }
    if (containerPath === "/workspace" || containerPath.startsWith("/workspace/")) {
      return err("fastPathMount containerPath must stay outside /workspace");
    }
  }

  return ok(spec);
}

/** Validate a plain git branch handoff between manual sessions and Task Djinns. */
export function validateBranchHandoff(handoff: GitBranchHandoff): ParseResult<GitBranchHandoff> {
  if (handoff.repoSlug.trim().length === 0) return err("repoSlug must be non-empty");
  const branch = handoff.branchRef.trim();
  if (branch.length === 0) return err("branchRef must be non-empty");
  if (PROTECTED_BRANCHES.has(branch)) return err(`branchRef cannot target protected branch ${branch}`);
  if (branch.includes("..") || /\s/u.test(branch)) return err("branchRef contains illegal git characters");
  if (handoff.source === "djinn" && !branch.startsWith("darius/")) {
    return err("djinn-owned branches must start with 'darius/'");
  }
  if (handoff.baseCommitSha !== "HEAD" && !COMMIT_SHA_RE.test(handoff.baseCommitSha)) {
    return err("baseCommitSha must be 'HEAD' or a 7 to 40 character lowercase hex commit SHA");
  }
  return ok(handoff);
}
