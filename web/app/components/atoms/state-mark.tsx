/**
 * StateMark (0.144.0): a state as an icon and a word, in the colour of its
 * tone. The shape carries the meaning too: a bubble, a clock, a triangle, a
 * check, a calendar, a play mark, a ring with a dot or a slash. In grayscale
 * no two states look alike. One atom for every state of the app: runs,
 * rituals, machines, the health of a workspace. The words and shapes are in
 * `lib/state-marks.ts`.
 *
 * `size="dot"` is the small form of a dense list (Places): the 12 px glyph
 * with `icon`, else a square pip, and the word for screen readers only.
 */

import { Icon } from "../icon.tsx";
import { STATE_MARKS, stateLabel, type StateKey } from "../../lib/state-marks.ts";
import type { Tone } from "../../lib/tone.ts";

interface StateMarkProps {
  state: StateKey;
  /** The words, when the page says it another way: "Failing", "2 days late". The word of the state by default. */
  label?: string;
  /** Another tone than the state's own: an unreachable machine is late, not failed. */
  tone?: Tone;
  /** `md` is the icon and the word; `dot` is the small pip, the word for screen readers only. */
  size?: "md" | "dot";
  /** Draw the icon: the default for `md`, off for `dot`. */
  icon?: boolean;
  /** Tint the icon only and leave the words in the text colour: a state mark inside a sentence. */
  tint?: "all" | "icon";
  /** The word is said somewhere else on the page: the mark hides it from screen readers. */
  said?: boolean;
  className?: string;
}

export function StateMark({ state, label, tone, size = "md", icon, tint = "all", said = false, className }: StateMarkProps): React.ReactNode {
  const mark = STATE_MARKS[state];
  const words = label ?? stateLabel(state);
  const classes = ["state-mark", `tone-${tone ?? mark.tone}`, size === "dot" ? "state-mark-dot" : "", tint === "icon" ? "state-mark-ink" : "", className ?? ""].filter((part) => part !== "").join(" ");
  if (size === "dot") {
    return (
      <span className={classes} aria-hidden={said ? true : undefined}>
        {icon === true ? <Icon name={mark.icon} size={12} className="state-mark-ico" /> : <span className="state-mark-pip" aria-hidden="true" />}
        <span className="sr-only">{words}</span>
      </span>
    );
  }
  return (
    <span className={classes}>
      {icon === false ? null : <Icon name={mark.icon} size={14} className="state-mark-ico" />}
      <span className="state-mark-word">{words}</span>
    </span>
  );
}
