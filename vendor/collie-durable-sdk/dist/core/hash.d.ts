/** SHA-256 of the UTF-8 bytes of `text`, as 64 lowercase hex characters. */
export declare function sha256Hex(text: string): string;
/** `n` random bytes as hex, from the Web Crypto API every supported runtime has. */
export declare function randomHex(n: number): string;
