/**
 * Rootless OCI `SandboxDriver` (`kind: "container"`) and deterministic local
 * temp-dir test driver implementing the `SandboxDriver` contract.
 */

import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

import {
  validateSandboxSpec,
  type ExecOpts,
  type ExecResult,
  type SandboxDriver,
  type SandboxHandle,
  type SandboxMount,
  type SandboxSpec,
} from "../contracts/sandbox.ts";

export interface OciDriverOptions {
  readonly runtimeBin?: string;
  readonly image: string;
  readonly proxySocketPath?: string | null;
  readonly mountNixStore?: boolean;
  readonly execRunner?: (
    bin: string,
    args: readonly string[],
    timeoutMs: number,
    stdin?: Uint8Array | string,
  ) => Promise<ExecResult>;
}

export interface ResolvedSandboxMountTarget {
  readonly mount: SandboxMount;
  readonly rel: string;
  readonly cleanSegments: readonly string[];
  readonly absPath: string;
  readonly containerPath: string;
}

interface RawExecResult {
  readonly exitCode: number;
  readonly stdoutBytes: Uint8Array;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

const CONTAINER_READ_FILE_SCRIPT = [
  "set -euf",
  'root="$1"',
  'target="$2"',
  'cur="$root"',
  'rel="${target#"$root"/}"',
  'IFS="/"',
  "for seg in $rel; do",
  '  [ -z "$seg" ] && continue',
  '  cur="$cur/$seg"',
  '  if [ -L "$cur" ]; then',
  '    echo "sandbox symlink escape blocked" >&2',
  "    exit 77",
  "  fi",
  "done",
  'resolved="$(readlink -f "$target")"',
  'case "$resolved" in',
  '  "$root"/*) ;;',
  "  *)",
  '    echo "sandbox path escapes mount root" >&2',
  "    exit 78",
  "    ;;",
  "esac",
  'exec cat "$resolved"',
].join("\n");

const CONTAINER_WRITE_FILE_SCRIPT = [
  "set -euf",
  'root="$1"',
  'target="$2"',
  'cur="$root"',
  'rel="${target#"$root"/}"',
  'IFS="/"',
  "for seg in $rel; do",
  '  [ -z "$seg" ] && continue',
  '  cur="$cur/$seg"',
  '  if [ -L "$cur" ]; then',
  '    echo "sandbox symlink escape blocked" >&2',
  "    exit 77",
  "  fi",
  "done",
  'parent="$(dirname "$target")"',
  'mkdir -p "$parent"',
  'resolved_parent="$(readlink -f "$parent")"',
  'case "$resolved_parent" in',
  '  "$root"|"$root"/*) ;;',
  "  *)",
  '    echo "sandbox path escapes mount root" >&2',
  "    exit 78",
  "    ;;",
  "esac",
  'if [ -L "$target" ]; then',
  '  echo "sandbox symlink escape blocked" >&2',
  "  exit 77",
  "fi",
  'exec cat > "$target"',
].join("\n");

function parseRelativeSegments(relativePath: string): readonly string[] {
  if (relativePath.includes("\0")) {
    throw new Error(`sandbox path contains null byte: ${relativePath}`);
  }
  if (relativePath.startsWith("/") || relativePath.startsWith("\\")) {
    throw new Error(`sandbox path escapes mount root: ${relativePath}`);
  }

  const rawSegments = relativePath.split("/");
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      throw new Error(`sandbox path escapes mount root: ${relativePath}`);
    }
    if (seg === ".git") {
      throw new Error(
        `forbidden .git path: cannot write .git or read .git metadata inside sandbox: ${relativePath}`,
      );
    }
    cleanSegments.push(seg);
  }
  return cleanSegments;
}

/**
 * Resolve `relativePath` under `rootDir` and walk every path component with `lstatSync`.
 * Rejects `..` traversal, `.git` metadata access, and any symlink component along the path.
 */
export function assertNoSymlinkEscape(rootDir: string, relativePath: string): string {
  const cleanSegments = parseRelativeSegments(relativePath);
  const root = resolve(rootDir);

  let current = root;
  let missingReached = false;
  for (const seg of cleanSegments) {
    current = join(current, seg);
    if (!missingReached) {
      const st = lstatSync(current, { throwIfNoEntry: false });
      if (st === undefined) {
        missingReached = true;
      } else if (st.isSymbolicLink()) {
        throw new Error(`sandbox symlink escape blocked: ${relativePath}`);
      }
    }
  }

  const target = resolve(root, ...cleanSegments);
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new Error(`sandbox path escapes mount root: ${relativePath}`);
  }

  if (!missingReached && existsSync(root)) {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}/`)) {
      throw new Error(`sandbox symlink escape blocked: ${relativePath}`);
    }
  }

  return target;
}

/** Resolve a sandbox path (absolute `/workspace/<slug>/...` or relative) against spec mounts. */
export function resolveSandboxMountTarget(
  spec: SandboxSpec,
  sandboxPath: string,
): ResolvedSandboxMountTarget {
  const trimmed = sandboxPath.trim();
  if (trimmed.length === 0) {
    throw new Error("sandbox path must be non-empty");
  }

  let mount: SandboxMount | undefined = spec.mounts[0];
  let rel = trimmed;

  if (trimmed === "/workspace") {
    throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
  }

  if (trimmed.startsWith("/workspace/")) {
    const normalized = trimmed.slice("/workspace/".length);
    const slash = normalized.indexOf("/");
    const slug = slash === -1 ? normalized : normalized.slice(0, slash);
    const matched = spec.mounts.find((m) => m.repoSlug === slug);
    if (matched === undefined) {
      throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
    }
    mount = matched;
    rel = slash === -1 ? "" : normalized.slice(slash + 1);
  } else if (trimmed.startsWith("/")) {
    throw new Error(`sandbox path escapes mount root: ${sandboxPath}`);
  }

  if (mount === undefined) {
    throw new Error(`no mount matches sandbox path: ${sandboxPath}`);
  }

  const cleanSegments = parseRelativeSegments(rel);
  const absPath = assertNoSymlinkEscape(mount.worktreePath, rel);
  const containerPath =
    cleanSegments.length === 0
      ? `/workspace/${mount.repoSlug}`
      : `/workspace/${mount.repoSlug}/${cleanSegments.join("/")}`;

  return { mount, rel, cleanSegments, absPath, containerPath };
}

/**
 * Build sealed rootless OCI run arguments:
 * - fails closed if `spec.driver !== "container"`
 * - `--network=none`
 * - `--cap-drop=ALL`, `--security-opt=no-new-privileges`
 * - fresh tmpfs `/tmp` and `/work/home` (zero host `$HOME`, zero host sockets, zero API keys)
 * - read-only `/nix/store` when enabled
 * - worktree mounts at `/workspace/<repoSlug>` with `.git` kept read-only when present
 * - read-only dependency cache mounts (`depCacheMounts`) and fast-path mounts (`fastPathMount`).
 */
export function buildOciRunArgs(spec: SandboxSpec, opts: OciDriverOptions): readonly string[] {
  const checked = validateSandboxSpec(spec);
  if (!checked.ok) throw new Error(checked.error);
  if (spec.driver !== "container") {
    throw new Error(`OciSandboxDriver requires driver='container', got '${spec.driver}'`);
  }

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

  if (spec.depCacheMounts !== undefined) {
    for (const dep of spec.depCacheMounts) {
      args.push("-v", `${dep.hostPath}:${dep.containerPath}:ro`);
    }
  }

  if (spec.fastPathMount !== undefined && spec.fastPathMount !== null) {
    args.push("-v", `${spec.fastPathMount.hostPath}:${spec.fastPathMount.containerPath}:ro`);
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

function defaultExecRunnerRaw(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
  cwd?: string,
  envOverride?: NodeJS.ProcessEnv,
  stdin?: Uint8Array | string,
): Promise<RawExecResult> {
  const started = Date.now();
  const { promise, resolve: resolvePromise } = Promise.withResolvers<RawExecResult>();

  const child = spawn(bin, [...args], {
    cwd,
    stdio: stdin !== undefined ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
    env: envOverride ?? { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/work/home", NO_COLOR: "1" },
  });
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let timedOut = false;
  let settled = false;

  const finish = (result: RawExecResult): void => {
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

  if (stdin !== undefined && child.stdin !== null) {
    child.stdin.on("error", () => {
      // Child may exit before consuming all of stdin.
    });
    child.stdin.end(stdin);
  }

  child.stdout?.on("data", (chunk: Buffer) => outChunks.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
  child.on("close", (code) => {
    finish({
      exitCode: timedOut ? 124 : (code ?? 1),
      stdoutBytes: new Uint8Array(Buffer.concat(outChunks)),
      stderr: Buffer.concat(errChunks).toString("utf8"),
      durationMs: Date.now() - started,
      timedOut,
    });
  });
  child.on("error", (cause) => {
    finish({
      exitCode: 127,
      stdoutBytes: new Uint8Array(0),
      stderr: cause.message,
      durationMs: Date.now() - started,
      timedOut: false,
    });
  });

  return promise;
}

async function defaultExecRunner(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
  cwd?: string,
  envOverride?: NodeJS.ProcessEnv,
  stdin?: Uint8Array | string,
): Promise<ExecResult> {
  const raw = await defaultExecRunnerRaw(bin, args, timeoutMs, cwd, envOverride, stdin);
  return {
    exitCode: raw.exitCode,
    stdout: Buffer.from(raw.stdoutBytes).toString("utf8"),
    stderr: raw.stderr,
    durationMs: raw.durationMs,
    timedOut: raw.timedOut,
  };
}

function buildOciExecArgs(
  baseArgs: readonly string[],
  fallbackImage: string,
  cmd: readonly string[],
  execOpts?: ExecOpts,
): readonly string[] {
  const image = baseArgs[baseArgs.length - 1] ?? fallbackImage;
  const prefix = baseArgs.slice(0, -1);
  const extra: string[] = [];
  if (execOpts?.stdin !== undefined) {
    extra.push("-i");
  }
  if (execOpts?.cwd !== undefined && execOpts.cwd.length > 0) {
    extra.push("-w", execOpts.cwd);
  }
  if (execOpts?.env !== undefined) {
    for (const [key, value] of execOpts.env) {
      extra.push("-e", `${key}=${value}`);
    }
  }
  return [...prefix, ...extra, image, ...cmd];
}

function readHostMountFile(spec: SandboxSpec, sandboxPath: string): Uint8Array {
  const resolved = resolveSandboxMountTarget(spec, sandboxPath);
  if (resolved.cleanSegments.length === 0) {
    throw new Error(`cannot read mount root directory: ${sandboxPath}`);
  }
  const st = lstatSync(resolved.absPath);
  if (st.isSymbolicLink()) {
    throw new Error(`sandbox symlink escape blocked: ${sandboxPath}`);
  }
  return new Uint8Array(readFileSync(resolved.absPath));
}

function writeHostMountFile(spec: SandboxSpec, sandboxPath: string, data: Uint8Array): void {
  const resolved = resolveSandboxMountTarget(spec, sandboxPath);
  if (resolved.cleanSegments.length === 0) {
    throw new Error(`cannot write mount root directory: ${sandboxPath}`);
  }
  if (resolved.mount.readOnly) {
    throw new Error(`cannot write to read-only mount: ${sandboxPath}`);
  }
  mkdirSync(dirname(resolved.absPath), { recursive: true });
  const verifiedPath = assertNoSymlinkEscape(resolved.mount.worktreePath, resolved.rel);
  const existing = lstatSync(verifiedPath, { throwIfNoEntry: false });
  if (existing !== undefined && existing.isSymbolicLink()) {
    throw new Error(`sandbox symlink escape blocked: ${sandboxPath}`);
  }
  writeFileSync(verifiedPath, data);
}

/** Rootless OCI (`podman`) implementation of `SandboxDriver` (`kind: "container"`). */
export function createOciSandboxDriver(opts: OciDriverOptions): SandboxDriver {
  const runtimeBin = opts.runtimeBin ?? "podman";
  const runner =
    opts.execRunner ??
    ((bin, args, ms, stdin) =>
      defaultExecRunner(bin, args, ms, undefined, buildHostRuntimeEnv(), stdin));

  return {
    kind: "container",
    async create(spec: SandboxSpec): Promise<SandboxHandle> {
      const baseArgs = buildOciRunArgs(spec, opts);
      let destroyed = false;

      return {
        async exec(cmd: readonly string[], execOpts?: ExecOpts): Promise<ExecResult> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const timeoutMs = execOpts?.timeoutMs ?? spec.wallTimeoutMs;
          const runArgs = buildOciExecArgs(baseArgs, opts.image, cmd, execOpts);
          return runner(runtimeBin, runArgs, timeoutMs, execOpts?.stdin);
        },
        async readFile(path: string): Promise<Uint8Array> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const resolved = resolveSandboxMountTarget(spec, path);
          if (resolved.cleanSegments.length === 0) {
            throw new Error(`cannot read mount root directory: ${path}`);
          }
          if (opts.execRunner !== undefined) {
            return readHostMountFile(spec, path);
          }
          const mountRoot = `/workspace/${resolved.mount.repoSlug}`;
          const runArgs = buildOciExecArgs(baseArgs, opts.image, [
            "sh",
            "-c",
            CONTAINER_READ_FILE_SCRIPT,
            "darius-sandbox-read",
            mountRoot,
            resolved.containerPath,
          ]);
          const res = await defaultExecRunnerRaw(
            runtimeBin,
            runArgs,
            spec.wallTimeoutMs,
            undefined,
            buildHostRuntimeEnv(),
          );
          if (res.exitCode !== 0) {
            throw new Error(res.stderr.trim() || `sandbox readFile failed (${String(res.exitCode)}): ${path}`);
          }
          return res.stdoutBytes;
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const resolved = resolveSandboxMountTarget(spec, path);
          if (resolved.cleanSegments.length === 0) {
            throw new Error(`cannot write mount root directory: ${path}`);
          }
          if (resolved.mount.readOnly) {
            throw new Error(`cannot write to read-only mount: ${path}`);
          }
          if (opts.execRunner !== undefined) {
            writeHostMountFile(spec, path, data);
            return;
          }
          const mountRoot = `/workspace/${resolved.mount.repoSlug}`;
          const runArgs = buildOciExecArgs(
            baseArgs,
            opts.image,
            [
              "sh",
              "-c",
              CONTAINER_WRITE_FILE_SCRIPT,
              "darius-sandbox-write",
              mountRoot,
              resolved.containerPath,
            ],
            { stdin: data },
          );
          const res = await defaultExecRunnerRaw(
            runtimeBin,
            runArgs,
            spec.wallTimeoutMs,
            undefined,
            buildHostRuntimeEnv(),
            data,
          );
          if (res.exitCode !== 0) {
            throw new Error(res.stderr.trim() || `sandbox writeFile failed (${String(res.exitCode)}): ${path}`);
          }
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
      if (spec.driver !== "container") {
        throw new Error(`OciSandboxDriver requires driver='container', got '${spec.driver}'`);
      }
      let destroyed = false;
      const primary = spec.mounts[0]?.worktreePath;

      return {
        async exec(cmd: readonly string[], execOpts?: ExecOpts): Promise<ExecResult> {
          if (destroyed) throw new Error("sandbox already destroyed");
          const bin = cmd[0];
          if (bin === undefined) throw new Error("empty command");
          const cwd = execOpts?.cwd ?? primary;
          const env: NodeJS.ProcessEnv = {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: "/work/home",
            NO_COLOR: "1",
          };
          if (spec.depCacheMounts !== undefined && spec.depCacheMounts.length > 0) {
            env.NODE_PATH = spec.depCacheMounts.map((dep) => dep.hostPath).join(delimiter);
          }
          if (execOpts?.env !== undefined) {
            for (const [key, value] of execOpts.env) {
              env[key] = value;
            }
          }
          return defaultExecRunner(
            bin,
            cmd.slice(1),
            execOpts?.timeoutMs ?? spec.wallTimeoutMs,
            cwd,
            env,
            execOpts?.stdin,
          );
        },
        async readFile(path: string): Promise<Uint8Array> {
          if (destroyed) throw new Error("sandbox already destroyed");
          return readHostMountFile(spec, path);
        },
        async writeFile(path: string, data: Uint8Array): Promise<void> {
          if (destroyed) throw new Error("sandbox already destroyed");
          writeHostMountFile(spec, path, data);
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
