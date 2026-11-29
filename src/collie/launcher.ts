/**
 * Starts the Collie agent's service only when it is on (0.149.0): `darius serve` calls `launchCollie()`.
 * The SDK is plain JavaScript that darius vendors; it must not load on every darius command, nor in a web
 * service whose host never turned the agent on. So the service module (which imports the SDK) is imported
 * dynamically, the first time the switch reads `on`, and this file imports only the switch (core code).
 *
 * The switch is read at start and every SWITCH_MS until the service is started. From then on the service
 * (src/collie/service.ts) watches the switch itself: it opens the socket when it is on and closes it when it
 * turns off. A failure to load or start the service is one journal line and a new try at the next read.
 */

import { hostId } from "../core/ledger.ts";
import { errorMessage } from "../runtime.ts";
import type { CollieService, ServiceOptions } from "./service.ts";
import { chooseCollie, readCollieAgent } from "./switch.ts";

/** How often the switch is read while the service is not started, in milliseconds. */
export const LAUNCH_MS = 60_000;

/** What `launchCollie` needs from the service module. */
export interface ServiceModule {
  startCollieService(options?: ServiceOptions): CollieService;
}

export interface LaunchOptions {
  host?: string;
  /** Whether the agent is on for this host; default: the switch in the `_global` ledger. */
  isOn?: () => boolean;
  /** Loads the service module; default: a dynamic import of src/collie/service.ts. A test counts the loads. */
  load?: () => Promise<ServiceModule>;
  log?: (line: string) => void;
  everyMs?: number;
  /** Passed on to the service. */
  service?: ServiceOptions;
}

export interface CollieLauncher {
  /** True once the service module was loaded and started. */
  isStarted(): boolean;
  stop(): Promise<void>;
}

export function launchCollie(options: LaunchOptions = {}): CollieLauncher {
  const host = options.host ?? hostId();
  const log = options.log ?? ((line: string): void => console.error(line));
  const isOn = options.isOn ?? ((): boolean => chooseCollie(readCollieAgent(), host).value === "on");
  const load = options.load ?? ((): Promise<ServiceModule> => import("./service.ts"));
  let service: CollieService | undefined;
  let isLoading = false;
  let isStopped = false;

  const evaluate = async (): Promise<void> => {
    if (service !== undefined || isLoading || isStopped) return;
    let isWanted = false;
    try {
      isWanted = isOn();
    } catch (cause) {
      log(`darius collie: cannot read the switch: ${errorMessage(cause)}`);
    }
    if (!isWanted) return;
    isLoading = true;
    try {
      const module = await load();
      if (isStopped) return;
      service = module.startCollieService({ host, ...options.service });
    } catch (cause) {
      log(`darius collie: the agent could not start: ${errorMessage(cause)}; the web app works as before`);
    } finally {
      isLoading = false;
    }
  };

  const run = (): void => {
    void evaluate();
  };
  run();
  const timer = setInterval(run, options.everyMs ?? LAUNCH_MS);
  timer.unref();

  return {
    isStarted: () => service !== undefined,
    async stop(): Promise<void> {
      isStopped = true;
      clearInterval(timer);
      await service?.stop();
    },
  };
}
