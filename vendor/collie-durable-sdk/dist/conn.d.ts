import { Duplex } from "node:stream";
import { type PeerCred, type Relation } from "./peer.ts";
type BunSocket = import("bun").Socket<Conn>;
export declare class Conn extends Duplex {
    private readonly sock;
    /** The peer's pid, uid and gid, read once when the connection opens. The pid reaches a program's own caller rule. */
    readonly peer?: PeerCred;
    /** The peer against the program's own pid, read once when the connection opens. */
    readonly relation: Relation;
    private out?;
    private at;
    private done?;
    constructor(sock: BunSocket);
    feed(chunk: Uint8Array): void;
    _read(): void;
    finish(): void;
    _write(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null) => void): void;
    drain(): void;
    _final(cb: (e?: Error | null) => void): void;
    _destroy(err: Error | null, cb: (e?: Error | null) => void): void;
    setTimeout(): this;
    setNoDelay(): this;
    setKeepAlive(): this;
    ref(): this;
    unref(): this;
}
export {};
