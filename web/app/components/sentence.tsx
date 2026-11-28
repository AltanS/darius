/** A sentence built from variables (lib/sentence.ts): text, linked names, relative times. A sentence is running prose, so it draws no icons; `Parts` in a list or a table cell can. */

import { Link } from "react-router";

import { href } from "../lib/paths.ts";
import type { Part } from "../lib/sentence.ts";
import { StateMark } from "./atoms/state-mark.tsx";
import { Term } from "./atoms/term.tsx";
import { Time } from "./ui.tsx";

interface PartsProps {
  parts: readonly Part[];
  /** A class for every link: `lt-above` lifts it over a link that covers its row. */
  linkClass?: string;
  /** Draw the icons of terms and state marks. Off in running prose (a sentence); on in a list or a table cell. */
  icons?: boolean;
}

/** The parts of a sentence inline, with no paragraph around them. */
export function Parts({ parts, linkClass, icons = true }: PartsProps): React.ReactNode {
  return parts.map((part, index) => {
    const key = `${String(index)}`;
    if (part.kind === "link") {
      return (
        <Link key={key} to={href(part.to)} title={part.title} className={linkClass}>
          {part.text}
        </Link>
      );
    }
    if (part.kind === "time") return <Time key={key} iso={part.iso} age={part.age} />;
    if (part.kind === "term") return <Term key={key} kind={part.term} text={part.text} icon={icons ? undefined : false} href={part.to === undefined ? undefined : href(part.to)} title={part.title} className={linkClass} />;
    if (part.kind === "state") return icons ? <StateMark key={key} state={part.state} label={part.text} tint="icon" /> : <span key={key}>{part.text}</span>;
    return <span key={key}>{part.text}</span>;
  });
}

interface SentenceProps {
  parts: readonly Part[];
  className?: string;
}

export function Sentence({ parts, className }: SentenceProps): React.ReactNode {
  return (
    <p className={className}>
      <Parts parts={parts} icons={false} />
    </p>
  );
}
