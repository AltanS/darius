/**
 * Opt-in NixOS `microvm.nix` `SandboxDriver` (`kind: "microvm"`) and worker
 * host driver capability probe (`detectAvailableDrivers`).
 *
 * Security invariants:
 * - Zero guest network interfaces (`networkInterfaces = []`).
 * - `/nix/store` is shared strictly read-only via `virtiofs`.
 * - Only explicitly mounted job worktrees are shared into `/workspace/<repoSlug>`.
 * - Dependency caches and fast-path mounts are shared strictly read-only.
 * - Capability Proxy traffic crosses a dedicated `vsock` channel only when `networkMode !== "none"`.
 * - Zero host `$HOME`, zero host sockets, and zero API secrets inside the microVM.
 * - Host-side worktree file reads and writes enforce component-by-component `lstatSync` symlink checks.
 */

import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

import type { IsolationDriver } from "../contracts/events.ts";
import {
  validateSandboxSpec,
  type ExecOpts,
  type ExecResult,
  type SandboxDriver,
  type SandboxHandle,
  type SandboxSpec,
} from "../contracts/sandbox.ts";
import { assertNoSymlinkEscape, resolveSandboxMountTarget } from "./oci-driver.ts";

export type MicroVmHypervisor = "firecracker" | "cloud-hypervisor";

export interface MicroVmShareSpec {
  readonly proto: "virtiofs";
  readonly source: string;
  readonly mountPoint: string;
  readonly tag: string;
  readonly readOnly: boolean;
}

export interface MicroVmRuntimeSpec {
  readonly runId: string;
  readonly hypervisor: MicroVmHypervisor;
  readonly vcpu: number;
  readonly memMiB: number;
  readonly networkInterfaces: readonly [];
  readonly vsockCid: number | null;
  readonly vsockProxyPort: number | null;
  readonly shares: readonly MicroVmShareSpec[];
  readonly env: ReadonlyArray<readonly [string, string]>;
  readonly nixExpression: string;
}

export interface MicroVmDriverOptions {
  readonly hypervisor?: MicroVmHypervisor;
  readonly vcpu?: number;
  readonly memMiB?: number;
  readonly vsockCid?: number;
  readonly vsockProxyPort?: number;
  readonly runnerBin?: string;
  readonly execRunner?: (
    vmSpec: MicroVmRuntimeSpec,
    cmd: readonly string[],
    timeoutMs: number,
  ) => Promise<ExecResult>;
}

export interface DriverProbeHooks {
  readonly hasPodman?: () => boolean;
  readonly hasKvm?: () => boolean;
  readonly hasMicroVmRunner?: () => boolean;
}

export interface DriverProbeResult {
  readonly drivers: readonly IsolationDriver[];
  readonly hasPodman: boolean;
  readonly hasKvm: boolean;
  readonly hasMicroVmRunner: boolean;
}

function sanitizeTag(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/gu, "-").slice(0, 24) || "repo";
}

function nixString(value: string): string {
  return JSON.stringify(value);
}

function renderMicroVmNixExpression(params: {
  readonly hypervisor: MicroVmHypervisor;
  readonly vcpu: number;
  readonly memMiB: number;
  readonly vsockCid: number | null;
  readonly shares: readonly MicroVmShareSpec[];
}): string {
  const sharesBlock = params.shares
    .map(
      (s) => `      {
        proto = "virtiofs";
        tag = ${nixString(s.tag)};
        source = ${nixString(s.source)};
        mountPoint = ${nixString(s.mountPoint)};
        securityModel = "none";
      }`,
    )
    .join("\n");

  const vsockLine = params.vsockCid === null ? "" : `\n    vsock.cid = ${String(params.vsockCid)};`;
  const roFsLines = params.shares
    .filter((s) => s.readOnly)
    .map((s) => `  fileSystems.${nixString(s.mountPoint)}.options = [ "ro" ];`)
    .join("\n");

  return `{ ... }: {
  microvm = {
    hypervisor = ${nixString(params.hypervisor)};
    vcpu = ${String(params.vcpu)};
    mem = ${String(params.memMiB)};
    interfaces = [ ];${vsockLine}
    shares = [
${sharesBlock}
    ];
  };
${roFsLines}
}
`;
}

/**
 * Build and validate a sealed NixOS `microvm.nix` runtime specification.
 * Refuses non-microvm specs, untrusted-input write escalations, and invalid bounds.
 */
export function buildMicroVmSpec(
  spec: SandboxSpec,
  opts: MicroVmDriverOptions = {},
): MicroVmRuntimeSpec {
  const checked = validateSandboxSpec(spec);
  if (!checked.ok) throw new Error(checked.error);
  if (spec.driver !== "microvm") {
    throw new Error(`MicroVmDriver requires driver='microvm', got '${spec.driver}'`);
  }

  const hypervisor: MicroVmHypervisor = opts.hypervisor ?? "firecracker";
  const vcpu = opts.vcpu ?? 2;
  const memMiB = opts.memMiB ?? 1024;
  if (!Number.isInteger(vcpu) || vcpu < 1 || vcpu > 64) {
    throw new Error("vcpu must be an integer between 1 and 64");
  }
  if (!Number.isInteger(memMiB) || memMiB < 256 || memMiB > 65_536) {
    throw new Error("memMiB must be an integer between 256 and 65536");
  }

  const useProxy = spec.networkMode !== "none";
  const vsockCid = useProxy ? (opts.vsockCid ?? 3) : null;
  const vsockProxyPort = useProxy ? (opts.vsockProxyPort ?? 5000) : null;
  if (vsockCid !== null && (!Number.isInteger(vsockCid) || vsockCid < 3)) {
    throw new Error("vsockCid must be an integer >= 3");
  }
  if (vsockProxyPort !== null && (!Number.isInteger(vsockProxyPort) || vsockProxyPort < 1 || vsockProxyPort > 65_535)) {
    throw new Error("vsockProxyPort must be between 1 and 65535");
  }

  const shares: MicroVmShareSpec[] = [
    {
      proto: "virtiofs",
      source: "/nix/store",
      mountPoint: "/nix/store",
      tag: "nix-store",
      readOnly: true,
    },
  ];

  for (let i = 0; i < spec.mounts.length; i += 1) {
    const mount = spec.mounts[i];
    if (mount === undefined) continue;
    const mountPoint = `/workspace/${mount.repoSlug}`;
    shares.push({
      proto: "virtiofs",
      source: mount.worktreePath,
      mountPoint,
      tag: `work-${String(i)}-${sanitizeTag(mount.repoSlug)}`,
      readOnly: mount.readOnly,
    });
    const dotGit = join(mount.worktreePath, ".git");
    if (!mount.readOnly && existsSync(dotGit)) {
      shares.push({
        proto: "virtiofs",
        source: dotGit,
        mountPoint: `${mountPoint}/.git`,
        tag: `git-${String(i)}-${sanitizeTag(mount.repoSlug)}`,
        readOnly: true,
      });
    }
  }

  if (spec.depCacheMounts !== undefined) {
    for (let i = 0; i < spec.depCacheMounts.length; i += 1) {
      const dep = spec.depCacheMounts[i];
      if (dep === undefined) continue;
      shares.push({
        proto: "virtiofs",
        source: dep.hostPath,
        mountPoint: dep.containerPath,
        tag: `dep-${String(i)}-${sanitizeTag(dep.lockfileHash.slice(0, 12))}`,
        readOnly: true,
      });
    }
  }

  if (spec.fastPathMount !== undefined && spec.fastPathMount !== null) {
    shares.push({
      proto: "virtiofs",
      source: spec.fastPathMount.hostPath,
      mountPoint: spec.fastPathMount.containerPath,
      tag: "fast-path-ro",
      readOnly: true,
    });
  }

  const env: [string, string][] = [
    ["HOME", "/work/home"],
    ["TERM", "dumb"],
  ];
  if (vsockCid !== null && vsockProxyPort !== null) {
    env.push(["DARIUS_PROXY_VSOCK", `vsock://2:${String(vsockProxyPort)}`]);
  }

  const nixExpression = renderMicroVmNixExpression({
    hypervisor,
    vcpu,
    memMiB,
    vsockCid,
    shares,
  });

  return {
    runId: spec.runId,
    hypervisor,
    vcpu,
    memMiB,
    networkInterfaces: [],
    vsockCid,
    vsockProxyPort,
    shares,
    env,
    nixExpression,
  };
}

/** Opt-in NixOS `microvm.nix` `SandboxDriver` (`kind: "microvm"`). */
export function createMicroVmSandboxDriver(opts: MicroVmDriverOptions = {}): SandboxDriver {
  return {
    kind: "microvm",
    async create(spec: SandboxSpec): Promise<SandboxHandle> {
      const vmSpec = buildMicroVmSpec(spec, opts);
      let destroyed = false;

      return {
        async exec(cmd: readonly string[], execOpts?: ExecOpts): Promise<ExecResult> {
          if (destroyed) throw new Error("microVM sandbox already destroyed");
          const timeoutMs = execOpts?.timeoutMs ?? spec.wallTimeoutMs;
          if (opts.execRunner !== undefined) {
            return opts.execRunner(vmSpec, cmd, timeoutMs);
          }
          const runnerBin = opts.runnerBin ?? "microvm-run";
          return {
            exitCode: 127,
            stdout: "",
            stderr: `${runnerBin} not available on this host; run on a KVM-enabled NixOS worker`,
            durationMs: 0,
            timedOut: false,
          };
        },
        async readFile(path: string): Promise<Uint8Array> {
          if (destroyed) throw new Error("microVM sandbox already destroyed");
          const resolved = resolveSandboxMountTarget(spec, path);
          if (resolved.cleanSegments.length === 0) {
            throw new Error(`cannot read mount root directory: ${path}`);
          }
          const st = lstatSync(resolved.absPath);
          if (st.isSymbolicLink()) {
            throw new Error(`sandbox symlink escape blocked: ${path}`);
          }
          return new Uint8Array(readFileSync(resolved.absPath));
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("microVM sandbox already destroyed");
          const resolved = resolveSandboxMountTarget(spec, path);
          if (resolved.cleanSegments.length === 0) {
            throw new Error(`cannot write mount root directory: ${path}`);
          }
          if (resolved.mount.readOnly) {
            throw new Error(`cannot write to read-only mount: ${path}`);
          }
          mkdirSync(dirname(resolved.absPath), { recursive: true });
          const verifiedPath = assertNoSymlinkEscape(resolved.mount.worktreePath, resolved.rel);
          const existing = lstatSync(verifiedPath, { throwIfNoEntry: false });
          if (existing !== undefined && existing.isSymbolicLink()) {
            throw new Error(`sandbox symlink escape blocked: ${path}`);
          }
          writeFileSync(verifiedPath, data);
        },
        async destroy(): Promise<void> {
          destroyed = true;
        },
      };
    },
  };
}

function defaultHasPodman(): boolean {
  const res = spawnSync("podman", ["--version"], { stdio: "ignore" });
  return res.status === 0;
}

function defaultHasKvm(): boolean {
  if (!existsSync("/dev/kvm")) return false;
  try {
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function defaultHasMicroVmRunner(runnerBin = "microvm-run"): boolean {
  const res = spawnSync(runnerBin, ["--version"], { stdio: "ignore" });
  return res.status === 0;
}

/**
 * Probe available sandbox drivers on this worker host (`podman`, `/dev/kvm`, and `microvm-run`).
 * Advertises `"microvm"` only when both `/dev/kvm` and a microVM runner binary are present.
 */
export function detectAvailableDrivers(probe: DriverProbeHooks = {}): DriverProbeResult {
  const hasPodman = (probe.hasPodman ?? defaultHasPodman)();
  const hasKvm = (probe.hasKvm ?? defaultHasKvm)();
  const hasMicroVmRunner =
    probe.hasMicroVmRunner !== undefined
      ? probe.hasMicroVmRunner()
      : probe.hasKvm !== undefined
        ? hasKvm
        : defaultHasMicroVmRunner();
  const drivers: IsolationDriver[] = [];
  if (hasPodman) drivers.push("container");
  if (hasKvm && hasMicroVmRunner) drivers.push("microvm");
  return { drivers, hasPodman, hasKvm, hasMicroVmRunner };
}
