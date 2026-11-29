/**
 * Following a growing file by whole lines (0.149.0, moved from src/surface/watch-view.ts): the viewer of
 * a run (0.148.0) and the Collie agent (src/collie/) both read a Claude transcript, a run log and a gate
 * log this way. Only whole lines count; an unfinished last line waits for its newline.
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";

/** The most bytes of a growing file one poll reads, unless the caller passes less. A line longer than this is skipped. */
export const READ_CAP = 8 * 1024 * 1024;

/** How far into a file a reader has read. */
export interface Tail {
  file: string;
  offset: number;
}

/**
 * The whole lines appended to `tail.file` since its offset; moves the offset past them. A file
 * that does not exist yet gives none, and a file cut shorter starts again from its start. An
 * unfinished last line stays unread until its newline arrives. At most `cap` bytes are read.
 */
export function readNewLines(tail: Tail, cap: number = READ_CAP): string[] {
  if (!existsSync(tail.file)) return [];
  const size = statSync(tail.file).size;
  if (size < tail.offset) tail.offset = 0;
  const length = Math.min(size - tail.offset, cap);
  if (length <= 0) return [];
  const buffer = Buffer.alloc(length);
  const fd = openSync(tail.file, "r");
  try {
    readSync(fd, buffer, 0, length, tail.offset);
  } finally {
    closeSync(fd);
  }
  const end = buffer.lastIndexOf(0x0a);
  if (end === -1) {
    // A line longer than the cap can never complete in one read: skip it.
    if (length === cap) tail.offset += length;
    return [];
  }
  tail.offset += end + 1;
  return buffer.subarray(0, end).toString("utf8").split("\n").filter((line) => line.trim() !== "");
}

/** True when the reader has read to the end of the file as it is now, or the file does not exist (nothing to read). */
export function isAtEnd(tail: Tail): boolean {
  return !existsSync(tail.file) || statSync(tail.file).size <= tail.offset;
}

/** The size of a file now, or 0 when it does not exist: where a viewer of a resumed run starts. */
export function fileSize(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}
