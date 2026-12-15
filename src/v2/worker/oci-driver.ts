/**
 * Rootless OCI `SandboxDriver` (`kind: "container"`) and deterministic local
 * temp-dir test driver implementing the `SandboxDriver` contract.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  validateSandboxSpec,
  type ExecOpts,
  type ExecResult,
  type SandboxDriver,
  type SandboxHandle,
  type SandboxSpec,
} from "../contracts/sandbox.ts";

export interface OciDriverOptions {
  readonly runtimeBin?: string;
  readonly image: string;
  readonly proxySocketPath?: string | null;
  readonly mountNixStore?: boolean;
  readonly execRunner?: (bin: string, args: readonly string[], timeoutMs: number) => Promise<ExecResult>;
}

/**
 * Build sealed rootless OCI run arguments:
 * - `--network=none`
 * - `--cap-drop=ALL`, `--security-opt=no-new-privileges`
 * - fresh tmpfs `/tmp` and `/work/home` (zero host `$HOME`, zero host sockets, zero API keys)
 * - read-only `/nix/store` when enabled
 * - worktree mounts at `/workspace/<repoSlug>` with `.git` kept read-only when present.
 */
export function buildOciRunArgs(spec: SandboxSpec, opts: OciDriverOptions): readonly string[] {
  const checked = validateSandboxSpec(spec);
  if (!checked.ok) throw new Error(checked.error);

  const primarySlug = spec.mounts[0]?.repoSlug;
  const workDir = primarySlug !== undefined && primarySlug.length > 0 ? `/workspace/${primarySlug}` : "/workspace";
  const args: string[] = [
    "run",
    "--rm",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=512m",
    "--tmpfs",
    "/work/home:rw,nosuid,nodev,size=256m",
    "-e",
    "HOME=/work/home",
    "-e",
    "TERM=dumb",
    "-w",
    workDir,
  ];

  const useNix = opts.mountNixStore ?? existsSync("/nix/store");
  if (useNix) {
    args.push("-v", "/nix/store:/nix/store:ro");
  }

  for (const mount of spec.mounts) {
    const mode = mount.readOnly ? "ro" : "rw";
    const target = `/workspace/${mount.repoSlug}`;
    args.push("-v", `${mount.worktreePath}:${target}:${mode}`);
    const dotGit = join(mount.worktreePath, ".git");
    if (!mount.readOnly && existsSync(dotGit)) {
      args.push("-v", `${dotGit}:${target}/.git:ro`);
    }
  }

  if (opts.proxySocketPath !== undefined && opts.proxySocketPath !== null && spec.networkMode !== "none") {
    args.push("-v", `${opts.proxySocketPath}:/run/darius/proxy.sock:rw`);
    args.push("-e", "DARIUS_PROXY_SOCK=/run/darius/proxy.sock");
  }

  args.push(opts.image);
  return args;
}

function buildHostRuntimeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    NO_COLOR: "1",
  };
  for (const key of ["HOME", "XDG_RUNTIME_DIR", "USER", "TMPDIR", "DBUS_SESSION_BUS_ADDRESS", "CONTAINER_HOST"] as const) {
    const val = process.env[key];
    if (val !== undefined && val.length > 0) env[key] = val;
  }
  return env;
}

function defaultExecRunner(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
  cwd?: string,
  envOverride?: NodeJS.ProcessEnv,
): Promise<ExecResult> {
  const started = Date.now();
  const { promise, resolve: resolvePromise } = Promise.withResolvers<ExecResult>();

  const child = spawn(bin, [...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: envOverride ?? { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/work/home", NO_COLOR: "1" },
  });
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let timedOut = false;
  let settled = false;

  const finish = (result: ExecResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolvePromise(result);
  };

  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  timer.unref();

  child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
  child.on("close", (code) => {
    finish({
      exitCode: timedOut ? 124 : (code ?? 1),
      stdout: Buffer.concat(outChunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8"),
      durationMs: Date.now() - started,
      timedOut,
    });
  });
  child.on("error", (cause) => {
    finish({
      exitCode: 127,
      stdout: "",
      stderr: cause.message,
      durationMs: Date.now() - started,
      timedOut: false,
    });
  });

  return promise;
}

function resolveMountPath(spec: SandboxSpec, sandboxPath: string): string {
  const trimmed = sandboxPath.trim();
  let mount = spec.mounts[0];
  let rel = trimmed;
  if (trimmed.startsWith("/workspace/")) {
    const normalized = trimmed.slice("/workspace/".length);
    const slash = normalized.indexOf("/");
    const slug = slash === -1 ? normalized : normalized.slice(0, slash);
    const matched = spec.mounts.find((m) => m.repoSlug === slug);
    if (matched !== undefined) {
      mount = matched;
      rel = slash === -1 ? "" : normalized.slice(slash + 1);
    } else {
      rel = normalized;
    }
  } else if (trimmed.startsWith("/")) {
    throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
  }
  if (mount === undefined) throw new Error(`no mount matches sandbox path: ${sandboxPath}`);
  const root = resolve(mount.worktreePath);
  const target = resolve(root, rel);
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
  }
  return target;
}

/** Rootless OCI (`podman`) implementation of `SandboxDriver` (`kind: "container"`). */
export function createOciSandboxDriver(opts: OciDriverOptions): SandboxDriver {
  const runtimeBin = opts.runtimeBin ?? "podman";
  const runner =
    opts.execRunner ??
    ((bin, args, ms) => defaultExecRunner(bin, args, ms, undefined, buildHostRuntimeEnv()));

  return {
    kind: "container",
    async create(spec: SandboxSpec): Promise<SandboxHandle> {
      const baseArgs = buildOciRunArgs(spec, opts);
      let destroyed = false;

      return {
        async exec(cmd: readonly string[], execOpts?: ExecOpts): Promise<ExecResult> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const timeoutMs = execOpts?.timeoutMs ?? spec.wallTimeoutMs;
          const runArgs =
            execOpts?.cwd !== undefined && execOpts.cwd.length > 0
              ? [...baseArgs.slice(0, -1), "-w", execOpts.cwd, baseArgs[baseArgs.length - 1] ?? opts.image, ...cmd]
              : [...baseArgs, ...cmd];
          return runner(runtimeBin, runArgs, timeoutMs);
        },
        async readFile(path: string): Promise<Uint8Array> {
          if (destroyed) throw new Error("sandbox already destroyed");
          return new Uint8Array(readFileSync(resolveMountPath(spec, path)));
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const abs = resolveMountPath(spec, path);
          if (abs.includes("/.git/") || abs.endsWith("/.git")) {
            throw new Error("cannot write .git metadata inside sandbox");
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

/**
 * Deterministic in-process worktree driver (`kind: "container"`) for tests on hosts
 * without rootless Podman. Executes commands directly inside the isolated worktree
 * with stripped environment and zero host secrets.
 */
export function createLocalTestSandboxDriver(): SandboxDriver {
  return {
    kind: "container",
    async create(spec: SandboxSpec): Promise<SandboxHandle> {
      const checked = validateSandboxSpec(spec);
      if (!checked.ok) throw new Error(checked.error);
      let destroyed = false;
      const primary = spec.mounts[0]?.worktreePath;

      return {
        async exec(cmd: readonly string[], execOpts?: ExecOpts): Promise<ExecResult> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const bin = cmd[0];
          if (bin === undefined) throw new Error("empty command");
          const cwd = execOpts?.cwd ?? primary;
          return defaultExecRunner(bin, cmd.slice(1), execOpts?.timeoutMs ?? spec.wallTimeoutMs, cwd);
        },
        async readFile(path: string): Promise<Uint8Array> {
          if (destroyed) throw new Error("sandbox already destroyed");
          return new Uint8Array(readFileSync(resolveMountPath(spec, path)));
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const abs = resolveMountPath(spec, path);
          if (abs.includes("/.git/") || abs.endsWith("/.git")) {
            throw new Error("cannot write .git metadata inside sandbox");
          }
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, data);
        },
        async destroy(): Promise<void> {
          destroyed = true;
          if (primary !== undefined && primary.includes("darius-temp-only-")) {
            rmSync(primary, { recursive: true, force: true });
          }
        },
      };
    },
  };
}
