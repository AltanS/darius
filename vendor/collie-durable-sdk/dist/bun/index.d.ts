import { type Collie, type OpenOptions } from "../open.ts";
export * from "../core/index.ts";
export { SOCKET_ENV, type Collie, type OpenOptions } from "../open.ts";
export { wireListener, type WireListener } from "../http.ts";
export declare function openCollie(o: OpenOptions): Promise<Collie>;
