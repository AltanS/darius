/**
 * DefLine (0.144.0): the definition of the words a page uses, one line each,
 * with the icon of its noun at the line start and its word in semibold:
 * "[ritual] A **ritual** is recurring work ...". The words and definitions are in `lib/terms.ts`. Put
 * only the words used below it.
 */

import { Icon } from "../icon.tsx";
import { definitionPieces, TERMS, type TermKey } from "../../lib/terms.ts";

interface DefLineProps {
  terms: readonly TermKey[];
  className?: string;
}

export function DefLine({ terms, className = "def-line" }: DefLineProps): React.ReactNode {
  if (terms.length === 0) return null;
  return (
    <p className={className}>
      {terms.map((key) => {
        const { lead, word, rest } = definitionPieces(key);
        return (
          <span key={key} className="def-item">
            <Icon name={TERMS[key].icon} size={14} className="def-ico" />
            {lead}
            <strong className="def-word">{word}</strong>
            {rest}
          </span>
        );
      })}
    </p>
  );
}
