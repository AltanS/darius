/**
 * The Collie agent inside the web service (0.149.0, docs/collie.md): `darius serve` starts it through
 * src/collie/launcher.ts, which loads this module (and so the SDK) only when the switch is on, and stops it when
 * it shuts down.
 *
 * The service reads the switch (src/collie/switch.ts) at start and every SWITCH_MS, so `darius collie on`
 * takes effect without a restart. When it is on for this host the service opens the SDK on the private socket,
 * shows the runs (src/collie/agent.ts) and calls `ready()` once every pane is there. When it turns off, it
 * closes the socket. A failure to open (a folder with the wrong mode, a path that is too long, an SDK error) is
 * caught: one journal line per new message, a note in the runtime dir for `darius collie status` and
 * `darius doctor`, and a new try at the next switch read. The web service works as before.
 *
 * The agent must never slow the service: runs are discovered at most every DISCOVER_MS and the files of open
 * panes read at most every POLL_MS, from the ledger cache the web service already keeps (`readLedgerShared`),
 * and a tick that throws is caught. The timers do not keep the process alive.
 */

import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import { CollieAgent } from "./agent.ts";
import { historyProvider } from "./history.ts";
import { openAgentSdk, WORKSPACE_ID, type AgentSdk } from "./sdk.ts";
import { collieSocketPath, collieStatusPath } from "./socket-path.ts";
import { writeNote, type StatusNote } from "./status-note.ts";
import { chooseCollie, readCollieAgent } from "./switch.ts";

/** How often the switch is read again, in milliseconds. */
export const SWITCH_MS = 60_000;
/** How often new runs are looked for. */
export const DISCOVER_MS = 10_000;
/** How often the files of open panes are read. */
export const POLL_MS = 2_000;

/** What the service is doing now: the note it leaves in the runtime dir. */
export type ServiceStatus = StatusNote;

export interface CollieService {
  stop(): Promise<void>;
  /** What the service is doing now. */
  status(): ServiceStatus;
}

export interface ServiceOptions {
  host?: string;
  socket?: string | undefined;
  now?: () => number;
  /** Whether the agent is on for this host; default: the switch in the `_global` ledger. */
  isOn?: () => boolean;
  /** Opens the SDK; default: the vendored SDK on the socket. A test passes a core without a socket. */
  open?: (socket: string, warn: (line: string) => void) => Promise<AgentSdk>;
  log?: (line: string) => void;
  /** Where the status note goes; default: the runtime dir. `null`: nowhere. */
  statusFile?: string | null;
  intervals?: { switchMs?: number; discoverMs?: number; pollMs?: number };
}

interface Running {
  sdk: AgentSdk;
  agent: CollieAgent;
  timers: ReturnType<typeof setInterval>[];
}

export function startCollieService(options: ServiceOptions = {}): CollieService {
  const host = options.host ?? hostId();
  const now = options.now ?? ((): number => Date.now());
  const log = options.log ?? ((line: string): void => console.error(line));
  const isOn = options.isOn ?? ((): boolean => chooseCollie(readCollieAgent(), host).value === "on");
  const open = options.open ?? openAgentSdk;
  const statusFile = options.statusFile === undefined ? collieStatusPath() : options.statusFile;
  let status: ServiceStatus = { state: "off", at: new Date(now()).toISOString(), pid: process.pid };
  let running: Running | undefined;
  let isOpening = false;
  let isStopped = false;
  const logged = new Set<string>();

  const note = (next: Omit<ServiceStatus, "at" | "pid">): void => {
    status = { ...next, at: new Date(now()).toISOString(), pid: process.pid };
    if (statusFile === null || statusFile === undefined) return;
    // Another web service that serves keeps its note (src/collie/status-note.ts).
    writeNote(statusFile, status);
  };

  /** One journal line per new message: a tick that fails every 2 s must not fill the journal. */
  const logOnce = (line: string): void => {
    if (logged.has(line)) return;
    logged.add(line);
    if (logged.size > 50) logged.clear();
    log(line);
  };

  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      logOnce(`darius collie: ${what}: ${errorMessage(cause)}`);
    }
  };

  const close = async (): Promise<void> => {
    const current = running;
    running = undefined;
    if (current === undefined) return;
    for (const timer of current.timers) clearInterval(timer);
    try {
      await current.sdk.close();
    } catch (cause) {
      logOnce(`darius collie: closing the socket: ${errorMessage(cause)}`);
    }
  };

  const start = async (): Promise<void> => {
    const socket = options.socket ?? collieSocketPath();
    if (socket === undefined) {
      note({ state: "error", error: "XDG_RUNTIME_DIR is not set to an absolute path, so there is no place for the socket" });
      logOnce(`darius collie: ${status.error ?? ""}`);
      return;
    }
    isOpening = true;
    let sdk: AgentSdk | undefined;
    try {
      sdk = await open(socket, (line) => logOnce(line));
      sdk.history(historyProvider({ host, now }));
      const agent = new CollieAgent({ workspace: sdk.workspace(WORKSPACE_ID, { title: "darius" }), host, now, log: logOnce });
      guard("showing the runs", () => agent.rebuild());
      sdk.ready();
      const intervals = options.intervals ?? {};
      const timers = [
        setInterval(() => guard("looking for runs", () => agent.discover()), intervals.discoverMs ?? DISCOVER_MS),
        setInterval(() => guard("reading the runs", () => agent.poll()), intervals.pollMs ?? POLL_MS),
      ];
      for (const timer of timers) timer.unref();
      running = { sdk, agent, timers };
      note({ state: "serving", socket });
      if (isStopped) await close();
    } catch (cause) {
      // The socket was opened and something after it failed: close it, or the next try cannot listen.
      if (sdk !== undefined) {
        try {
          await sdk.close();
        } catch (closing) {
          logOnce(`darius collie: closing the socket: ${errorMessage(closing)}`);
        }
      }
      note({ state: "error", error: errorMessage(cause), socket });
      logOnce(`darius collie: the agent did not open at ${socket}: ${errorMessage(cause)}; the web app works as before`);
    } finally {
      isOpening = false;
    }
  };

  const evaluate = async (): Promise<void> => {
    if (isStopped || isOpening) return;
    let isWanted = false;
    try {
      isWanted = isOn();
    } catch (cause) {
      logOnce(`darius collie: cannot read the switch: ${errorMessage(cause)}`);
    }
    if (isWanted && running === undefined) await start();
    if (!isWanted && running !== undefined) {
      await close();
      note({ state: "off" });
    }
    if (!isWanted && running === undefined && status.state === "error") note({ state: "off" });
  };

  void evaluate().catch((cause: unknown) => logOnce(`darius collie: ${errorMessage(cause)}`));
  const switchTimer = setInterval(() => void evaluate().catch((cause: unknown) => logOnce(`darius collie: ${errorMessage(cause)}`)), options.intervals?.switchMs ?? SWITCH_MS);
  switchTimer.unref();

  return {
    status: () => status,
    async stop(): Promise<void> {
      isStopped = true;
      clearInterval(switchTimer);
      await close();
      note({ state: "off" });
    },
  };
}
