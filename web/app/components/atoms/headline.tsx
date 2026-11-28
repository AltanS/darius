/**
 * Headline (0.145.0): the one sentence under a page title that counts what
 * needs a look, problems first: "3 lit candles, 2 flagged vigils and 1 run
 * to answer need you. Everything else is quiet." Each count is a link to the
 * block that lists those items, in the body colour with an underline (gold is
 * for titles and buttons). A sentence is running prose, so it draws no icons.
 * A part of zero is not said. With `total`, the parts must add up to it (the
 * badge of Places, the count of the Needs you block): a sum that differs
 * throws in development and in the tests, and never in a production render.
 * `calm` is the part of the sentence that says what is fine; it stands alone
 * when no part counts anything.
 */

import { Fragment } from "react";
import { Link } from "react-router";

import { assertPartsTotal, activeParts, type HeadlinePart } from "../../lib/headline.ts";
import type { HeadlineLink } from "../../lib/detail-marks.ts";
import { href, type Target } from "../../lib/paths.ts";
import { Term } from "./term.tsx";

interface HeadlineProps {
  parts: readonly HeadlinePart[];
  /** The count the parts must sum to. */
  total?: number;
  /** The words after the counted parts: "need you", "need a look". */
  verb?: string;
  /** The calm part: "Everything else is quiet." */
  calm?: React.ReactNode;
  className?: string;
}

export function Headline({ parts, total, verb, calm, className = "fl-headline headline" }: HeadlineProps): React.ReactNode {
  if (total !== undefined && import.meta.env.PROD !== true) assertPartsTotal(parts, total);
  const active = activeParts(parts);
  return (
    <p className={className}>
      {active.map((part, index) => (
        <Fragment key={`${part.term}-${part.state ?? ""}-${String(index)}`}>
          {index === 0 ? null : index === active.length - 1 ? " and " : ", "}
          <Term kind={part.term} count={part.count} state={part.state} after={part.after} href={href(part.to)} icon={false} />
        </Fragment>
      ))}
      {active.length === 0 ? null : `${verb === undefined ? "" : ` ${verb}`}.`}
      {calm === undefined || calm === null ? null : <>{active.length === 0 ? "" : " "}{calm}</>}
    </p>
  );
}

interface LinkedHeadlineProps {
  /** The sentence, as the pure functions of `detail-marks.ts` say it. */
  text: string;
  /** The phrases that link to a block of this page. A phrase that is not in the text is not linked. */
  links: readonly HeadlineLink[];
  /** The page itself: the link is this page with the hash of the block. */
  page: Extract<Target, { to: "run" | "ritual" | "vigil" | "candle" }>;
  className?: string;
}

/** The headline of a detail page (0.145.0): one sentence that says what needs a look; the phrase that names a block of the page links to it, in the body colour with an underline. */
export function LinkedHeadline({ text, links, page, className = "fl-headline headline" }: LinkedHeadlineProps): React.ReactNode {
  // The sentence may start with the phrase ("A run waits for your answer."): the match ignores case, the link keeps the words of the sentence.
  const lower = text.toLowerCase();
  const found = links.flatMap((link) => (lower.includes(link.phrase.toLowerCase()) ? [{ ...link, at: lower.indexOf(link.phrase.toLowerCase()) }] : [])).toSorted((left, right) => left.at - right.at);
  const pieces: React.ReactNode[] = [];
  let from = 0;
  for (const link of found) {
    if (link.at < from) continue;
    pieces.push(text.slice(from, link.at));
    pieces.push(
      <Link key={link.hash} to={href({ ...page, hash: link.hash })}>
        {text.slice(link.at, link.at + link.phrase.length)}
      </Link>,
    );
    from = link.at + link.phrase.length;
  }
  pieces.push(text.slice(from));
  return <p className={className}>{pieces}</p>;
}
