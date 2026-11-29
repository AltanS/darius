/**
 * One write from the Keys page (0.146.0), shared by the key controls and the Login section
 * (0.147.0): busy while it waits, the answer's sentence as a note, and a reload of the page
 * data after it. A failure is a note in red, never a thrown error.
 */

import { useState } from "react";
import { useRevalidator } from "react-router";

import { postJson, type PostBody } from "../lib/post.ts";

export interface Note {
  tone: "ok" | "bad";
  text: string;
}

export function Notice({ note }: { note: Note | null }): React.ReactNode {
  if (note === null) return null;
  return (
    <p className={`bk-note tone-${note.tone}`} role={note.tone === "bad" ? "alert" : "status"}>
      {note.text}
    </p>
  );
}

/** The words a check that found a bad key says in red: the key is stored, and the provider does not take it. */
function isBadState(state: string | null): boolean {
  return state === "rejected" || state === "no-credit";
}

export interface Call {
  busy: boolean;
  note: Note | null;
  send: (path: string, body: PostBody, after?: () => void) => Promise<void>;
  /** Runs any write that answers like `postJson`, such as `setLoginDefault`. */
  run: (write: () => ReturnType<typeof postJson>, after?: () => void) => Promise<void>;
  clear: () => void;
}

/** One write to the key or login endpoints: busy while it waits, the answer's sentence as the note, and a reload of the page data after it. */
export function useCall(): Call {
  const { revalidate } = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const run = async (write: () => ReturnType<typeof postJson>, after?: () => void): Promise<void> => {
    setBusy(true);
    setNote(null);
    const result = await write();
    setBusy(false);
    if (!result.ok) {
      setNote({ tone: "bad", text: result.error });
      return;
    }
    setNote({ tone: isBadState(result.state) ? "bad" : "ok", text: result.message ?? "Done." });
    after?.();
    void revalidate();
  };
  const send = (path: string, body: PostBody, after?: () => void): Promise<void> => run(() => postJson(path, body), after);
  return { busy, note, send, run, clear: () => setNote(null) };
}
