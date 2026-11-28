/**
 * The Acknowledge button (0.68.0; `darius run ack`). One click marks the run
 * as seen: a failed or abandoned run. There is no confirm step. An empty note
 * is a plain acknowledgement; a note behind the small "Add a note" fold says
 * why the failure is fine. A complete run that asks questions has its own
 * answer form since 0.80.0 (`ask-form.tsx`), not this button. The button
 * posts to `/api/run/ack`. The reply is the news: the form gives way to the
 * line "Acknowledged." at once, and one load in the background moves the card
 * to Done lately. A refusal of the server (the run is
 * held, already acknowledged, and so on) shows as its own sentence and the
 * card stays. The button does not draw for a viewer who cannot write: the
 * server would refuse it. A line says why, and the terminal command stays.
 */

import { useId, useState } from "react";
import { useRevalidator } from "react-router";

import { href } from "../lib/paths.ts";
import { postJson } from "../lib/post.ts";
import type { NextStep } from "../lib/view.ts";
import { Attention } from "./atoms/attention.tsx";
import { EntityLink } from "./atoms/entity-link.tsx";
import { BusyButton } from "./busy-button.tsx";
import { Command } from "./command.tsx";
import { Fold } from "./ui.tsx";

/** What the loopback viewer reads where the button would be: the cause and the two ways on. Avoids the word "Acknowledge", which only a live button carries. */
const NO_WRITE_HINT = "No button here: this page was opened from this machine. To dismiss the card, open the page by its tailnet name, or use the command above.";

interface AckButtonProps {
  project: string;
  run: string;
  /** False for the loopback viewer: a short line says why there is no button. */
  canWrite: boolean;
  /** What the run is called, for the button's accessible name. */
  subject: string;
}

export function AckButton({ project, run, canWrite, subject }: AckButtonProps): React.ReactNode {
  const { revalidate } = useRevalidator();
  const id = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!canWrite) return <p className="fu-off">{NO_WRITE_HINT}</p>;
  if (receipt !== null) {
    // The card goes away by itself when the load brings the run in its new state.
    return (
      <p className="bk-note tone-ok" role="status">
        {receipt}
      </p>
    );
  }

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const trimmed = note.trim();
    const result = await postJson("/api/run/ack", trimmed === "" ? { project, run } : { project, run, note: trimmed });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setReceipt("Acknowledged.");
    void revalidate();
  };

  return (
    <form className="ack" onSubmit={(event) => void submit(event)}>
      <div className="fu-acts">
        <BusyButton busy={busy} type="submit" className="st-btn st-btn-small" aria-label={`Acknowledge: ${subject}`} disabled={busy}>
          {busy ? "Acknowledging…" : "Acknowledge"}
        </BusyButton>
      </div>
      <Fold summary="Add a note">
        <label className="fu-label" htmlFor={id}>
          Note (optional)
        </label>
        <input id={id} className="st-input" type="text" maxLength={500} value={note} disabled={busy} onChange={(event) => setNote(event.currentTarget.value)} />
      </Fold>
      {error === null ? null : (
        <p className="bk-note tone-bad" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

interface NextStepActionsProps {
  /** A step that is still open: the two commands a person has. */
  step: Extract<NextStep, { kind: "open" }>;
  /** False for the loopback viewer: the Acknowledge button does not draw. */
  canWrite: boolean;
}

/** The foot of the "What happens next" item (0.145.0): run it now, and mark it seen with the button or its command. */
export function NextStepActions({ step, canWrite }: NextStepActionsProps): React.ReactNode {
  return (
    <>
      <div className="next-cmd">
        <p>Run it now:</p>
        <Command command={step.runNow} />
      </div>
      <div className="next-cmd">
        <p>Seen it:</p>
        <AckButton project={step.project} run={step.run} canWrite={canWrite} subject="this failed run" />
        <Command command={step.ack} />
      </div>
    </>
  );
}

interface NextStepBlockProps {
  step: NextStep;
  canWrite: boolean;
  /** The run page is about this run, so it does not name it; a ritual page does. */
  showRun: boolean;
}

/** "What happens next" after a failed run (0.145.0): an item that needs a look (the failed or abandoned state, one sentence, the two commands behind it), or, once someone saw it, one calm line. */
export function NextStepBlock({ step, canWrite, showRun }: NextStepBlockProps): React.ReactNode {
  if (step.kind === "seen") {
    return (
      <div className="card next">
        <p>{step.text}</p>
      </div>
    );
  }
  const failed = step.tone === "bad";
  return (
    <ul className="nl-list">
      <Attention
        state={failed ? "failed" : "quiet"}
        lead={failed ? "Failed" : "Abandoned"}
        rows={[
          {
            id: "next-step",
            subject: showRun ? <EntityLink kind="run" name={step.run} to={href({ to: "run", ws: step.project, run: step.run })} /> : undefined,
            children: step.text,
            foot: { label: "What you can do", open: true, children: <NextStepActions step={step} canWrite={canWrite} /> },
          },
        ]}
      />
    </ul>
  );
}
