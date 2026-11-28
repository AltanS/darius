/**
 * EmptyState (0.145.0): what a list or a page says when there is nothing to
 * show: the icon of its noun, one plain sentence, and the next step when
 * there is one: a command to run (in code style) or a button. Every empty case
 * and the error page use it, so "nothing here" always looks the same.
 */

import { Icon } from "../icon.tsx";
import { TERMS, type TermKey } from "../../lib/terms.ts";
import { ActionButton } from "./action-button.tsx";

export interface EmptyAction {
  text: string;
  /** A link; without it the button runs `onClick`. */
  to?: string;
  onClick?: () => void;
}

interface EmptyStateProps {
  /** What is missing: its icon leads the sentence. */
  noun: TermKey;
  /** The sentence: what is empty and why, in plain words. */
  text: string;
  /** The command that fills it. */
  command?: string;
  /** The next step as a button. */
  action?: EmptyAction;
}

export function EmptyState({ noun, text, command, action }: EmptyStateProps): React.ReactNode {
  return (
    <div className="empty-state">
      <p className="empty-state-text">
        <Icon name={TERMS[noun].icon} size={16} className="empty-state-ico" />
        <span>{text}</span>
      </p>
      {command === undefined ? null : (
        <p className="empty-state-command">
          <code>{command}</code>
        </p>
      )}
      {action === undefined ? null : action.to === undefined ? (
        <button type="button" className="act-btn" onClick={action.onClick}>
          {action.text}
        </button>
      ) : (
        <ActionButton to={action.to}>{action.text}</ActionButton>
      )}
    </div>
  );
}
