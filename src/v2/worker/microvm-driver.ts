/**
 * Opt-in NixOS `microvm.nix` `SandboxDriver` (`kind: "microvm"`) and worker
 * host driver capability probe (`detectAvailableDrivers`).
 *
 * Security invariants:
 * - Zero guest network interfaces (`networkInterfaces = []`).
 * - `/nix/store` is shared strictly read-only via `virtiofs`.
 * - Only explicitly mounted job worktrees are shared into `/workspace/<repoSlug>`.
 * - Capability Proxy traffic crosses a dedicated `vsock` channel only when `networkMode !== "none"`.
 * - Zero host `$HOME`, zero host sockets, and zero API secrets inside the microVM.
 */

import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";

import type { IsolationDriver } from "../contracts/events.ts";
import {
  validateSandboxSpec,
  type ExecOpts,
  type ExecResult,
  type SandboxDriver,
  type SandboxHandle,
  type SandboxSpec,
} from "../contracts/sandbox.ts";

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
}

export interface DriverProbeResult {
  readonly drivers: readonly IsolationDriver[];
  readonly hasPodman: boolean;
  readonly hasKvm: boolean;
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
  fileSystems."/nix/store".options = [ "ro" ];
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
    shares.push({
      proto: "virtiofs",
      source: mount.worktreePath,
      mountPoint: `/workspace/${mount.repoSlug}`,
      tag: `work-${String(i)}-${sanitizeTag(mount.repoSlug)}`,
      readOnly: mount.readOnly,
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

function resolveMicroVmMountPath(spec: SandboxSpec, sandboxPath: string): string {
  const normalized = sandboxPath.replace(/^\/workspace\//u, "");
  const slash = normalized.indexOf("/");
  const slug = slash === -1 ? normalized : normalized.slice(0, slash);
  const rel = slash === -1 ? "" : normalized.slice(slash + 1);
  const mount = spec.mounts.find((m) => m.repoSlug === slug) ?? spec.mounts[0];
  if (mount === undefined) throw new Error(`no mount matches sandbox path: ${sandboxPath}`);
  const target = resolve(mount.worktreePath, rel);
  const root = resolve(mount.worktreePath);
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
  }
  return target;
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
          return new Uint8Array(readFileSync(resolveMicroVmMountPath(spec, path)));
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("microVM sandbox already destroyed");
          const abs = resolveMicroVmMountPath(spec, path);
          if (abs.includes("/.git/") || abs.endsWith("/.git")) {
            throw new Error("cannot write .git metadata inside microVM sandbox");
          }
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, data);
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

/** Probe available sandbox drivers on this worker host (`podman` and `/dev/kvm`). */
export function detectAvailableDrivers(probe: DriverProbeHooks = {}): DriverProbeResult {
  const hasPodman = (probe.hasPodman ?? defaultHasPodman)();
  const hasKvm = (probe.hasKvm ?? defaultHasKvm)();
  const drivers: IsolationDriver[] = [];
  if (hasPodman) drivers.push("container");
  if (hasKvm) drivers.push("microvm");
  return { drivers, hasPodman, hasKvm };
}
