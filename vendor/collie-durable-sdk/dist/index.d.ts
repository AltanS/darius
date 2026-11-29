import type { Collie, OpenOptions } from "./open.ts";
export * from "./core/index.ts";
export { SOCKET_ENV, type Collie, type OpenOptions } from "./open.ts";
export { wireListener, type WireListener } from "./http.ts";
/** Open the socket on the runtime this program runs on: the Bun server on Bun, the node:http server elsewhere. */
export declare function openCollie(o: OpenOptions): Promise<Collie>;
