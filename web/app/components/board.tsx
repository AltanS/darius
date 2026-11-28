/** The pieces of the command board: the Next line, the status strip, the Now rows, the Needs you card and the Done lately rows. */

import { Link } from "react-router";

import type { MdBlock } from "../../../src/web/api.ts";
import type { NextLine } from "../lib/agenda.ts";
import type { Ask, Card, DoneRow, NowRun, NowStart, Piece, Segment } from "../lib/home.ts";
import { badgeMark } from "../lib/state-marks.ts";
import { RUNNING } from "../lib/state-words.ts";
import type { Excerpt } from "../lib/view.ts";
import { AckButton } from "./ack.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { KindWord } from "./chip.tsx";
import { CheckNow } from "./check-now.tsx";
import { Command } from "./command.tsx";
import { CandleActions, CandleIcon, SeverityTag } from "./candles.tsx";
import { KindIcon } from "./kind.tsx";
import { Markdown } from "./markdown.tsx";
import { heldKey } from "../lib/ask.ts";
import { AskForm, EarlierAsks, HeldForm } from "./ask-form.tsx";
import { Elapsed, Pill } from "./pulse.tsx";
import { Receipt } from "./receipt.tsx";
import { Row, RowList } from "./row.tsx";
import { Fold } from "./ui.tsx";

interface PiecesProps {
  pieces: readonly Piece[];
}

/** Text in parts, each part in its own colour. */
export function Pieces({ pieces }: PiecesProps): React.ReactNode {
  return pieces.map((piece, index) => (
    <span key={`${index}`} className={piece.ink === "plain" ? undefined : `ink-${piece.ink}`}>
      {piece.text}
    </span>
  ));
}

interface ReportProps {
  report: Excerpt;
  /** How many lines of the paragraph show. */
  lines: 2 | 3 | 4;
  fades: boolean;
}

/** A paragraph as one flowing line: an excerpt drops the line breaks of its source. */
function flowing(block: MdBlock): MdBlock {
  if (block.kind !== "paragraph") return block;
  const line = block.lines.flatMap((spans, index) => (index === 0 ? spans : [{ kind: "text" as const, text: " " }, ...spans]));
  return { kind: "paragraph", lines: [line] };
}

/** The first heading of a report in bold, then the start of its first paragraph. */
export function Report({ report, lines, fades }: ReportProps): React.ReactNode {
  return (
    <div className="rep">
      {report.headline === null ? null : <p className="rep-h">{report.headline}</p>}
      {report.blocks.length === 0 ? null : (
        <div className={`rep-p clamp-${lines}${fades ? " fades" : ""}`}>
          <Markdown blocks={report.blocks.map((block) => flowing(block))} />
        </div>
      )}
    </div>
  );
}

interface StatusStripProps {
  segments: readonly Segment[];
}

/** The status strip: one wrapping line of `Pill` items with no borders, the same on a phone and a desktop. Each item is a link to what it counts. */
export function StatusStrip({ segments }: StatusStripProps): React.ReactNode {
  if (segments.length === 0) return null;
  return (
    <nav className="pulse-line" aria-label="Summary">
      {segments.map((segment) => (
        <Pill key={segment.key} label={segment.label} value={segment.count} tone={segment.tone} href={segment.href} kind={segment.kind} />
      ))}
    </nav>
  );
}

interface NowListProps {
  runs: readonly NowRun[];
  /** Starts that wait for their run. */
  starts?: readonly NowStart[];
}

/** One row per run that runs now, with its project, how long it has run and the sweeping light; then one row per start that has not begun yet, with the busy gem. */
export function NowList({ runs, starts = [] }: NowListProps): React.ReactNode {
  return (
    <RowList>
      {runs.map((run) => (
        <Row
          key={run.id}
          kind={run.kind}
          manual={run.manual}
          href={run.href}
          title={run.title}
          rail="run"
          live
          chips={<KindWord kind={run.kind} manual={run.manual} />}
          state={RUNNING}
          meta={[run.project, run.who === "timer" ? "by timer" : `by ${run.who}`]}
          note={run.note === null ? undefined : <Link to={run.note.href}>{run.note.text}</Link>}
          time={
            <>
              for <Elapsed since={run.startedAt} />
            </>
          }
        />
      ))}
      {starts.map((start) => (
        <Row key={start.id} id={start.id} kind={start.item} manual={start.manual} href={start.href} title={start.title} busy chips={<KindWord kind={start.item} manual={start.manual} />} state={start.word} meta={[start.project]} time={start.tail} />
      ))}
    </RowList>
  );
}

interface NextUpProps {
  next: NextLine;
}

/** "Next ⟳ Daily site report · tomorrow": one link under the verdict to the first item that is not late. */
export function NextUp({ next }: NextUpProps): React.ReactNode {
  return (
    <Link to={next.href} className="nextup">
      <span className="nextup-l">Next</span>
      <KindIcon kind={next.kind} className="nextup-icon" />
      <span className="nextup-t">{next.title}</span>
      <span className={next.isToday ? "nextup-w is-today" : "nextup-w"}>{next.when}</span>
    </Link>
  );
}

interface DoneRowsProps {
  rows: readonly DoneRow[];
}

/** The Done lately rows, one line each: the state word, the title of the item, its workspace and the time. The title opens the run. A refused start keeps its sentence and the way to try again. */
export function DoneRows({ rows }: DoneRowsProps): React.ReactNode {
  return (
    <RowList>
      {rows.map((entry) => {
        if (entry.kind !== "run") return <Receipt key={entry.id} row={entry} />;
        const card = entry.card;
        return (
          <Row
            key={card.id}
            id={card.id}
            kind={card.item ?? "ritual"}
            manual={card.manual}
            href={card.href}
            title={card.title}
            state={card.word.ink === "plain" || card.word.ink === "mute" ? null : { tone: card.word.ink, label: card.word.text }}
            meta={[card.meta[0] ?? ""].filter((part) => part !== "")}
            time={card.side === null ? undefined : card.side.text}
          />
        );
      })}
    </RowList>
  );
}

interface CommandsProps {
  card: Card;
}

/** The commands of a held card, closed under one line: a phone reads the question first and types the answer at a terminal. An "Asks you" card has the answer form instead (0.80.0). */
function Commands({ card }: CommandsProps): React.ReactNode {
  if (card.questions.length === 0) return null;
  return (
    <Fold summary="Answer from a terminal">
      {card.questions.map((question, index) => (
        <div key={`${index}`} className="hc-cmd">
          {card.questions.length === 1 ? null : <p className="hc-cmd-label">Question {index + 1}</p>}
          <Command command={question.command} />
        </div>
      ))}
    </Fold>
  );
}

interface AskBodyProps {
  ask: Ask;
  title: string;
  canWrite: boolean;
}

/** The body of an "Asks you" card: the answer form, the older open asks under it, and for a viewer who cannot write the command for a terminal. */
function AskBody({ ask, title, canWrite }: AskBodyProps): React.ReactNode {
  return (
    <>
      {ask.questions.length === 0 ? <p className="empty">Open the run to read its questions.</p> : null}
      <AskForm key={ask.run} project={ask.project} run={ask.run} questions={ask.questions} canWrite={canWrite} subject={title} nextRun={ask.nextRun} canRunNow={ask.canRunNow} />
      <EarlierAsks project={ask.project} run={ask.run} asks={ask.earlier} canWrite={canWrite} nextRun={ask.nextRun} />
      {canWrite ? null : (
        <Fold summary="Answer from a terminal">
          <p className="hc-cmd-label">Record your answer:</p>
          <Command command={ask.command} />
        </Fold>
      )}
    </>
  );
}

interface CardViewProps {
  card: Card;
  /** False for the loopback viewer: the Acknowledge button and the answer form do not draw. */
  canWrite: boolean;
}

/**
 * A Needs you card, or a plain Done lately card when it has no edge. The head
 * (the status word, the age, the title and the meta line) is one tap target
 * to the run; the questions stay plain text and the commands wait in a
 * closed disclosure. A failed card carries the Acknowledge button (0.68.0). A
 * question card carries the answer form (0.80.0): one box per question, send,
 * send and run now, dismiss.
 */
export function CardView({ card, canWrite }: CardViewProps): React.ReactNode {
  const edge = card.edge === null ? "card-plain" : `card-accent edge-${card.edge}`;
  const hasBody = card.candle !== null || card.questions.length > 0 || card.ask !== null || card.report !== null || card.error !== null || card.kind === "held" || card.ack !== null || (card.check !== null && canWrite && card.check.blocked === null);
  return (
    <article id={card.id} className={`card hcard ${edge}`}>
      <div className="hc-head">
        <div className="hc-main">
          <h3 className={card.item === null && card.candle === null ? "card-title" : "card-title has-kind-flex"}>
            {card.item === null ? null : <KindIcon kind={card.item} titled />}
            {card.candle === null ? null : <CandleIcon />}
            <Link to={card.href}>{card.title}</Link>
          </h3>
          <p className="card-meta rw-line">
            {card.item === null ? null : (
              <span className="rw-seg rw-chips">
                <KindWord kind={card.item} manual={card.manual} />
              </span>
            )}
            {card.candle === null ? null : (
              <span className="rw-seg rw-chips">
                <SeverityTag row={card.candle} />
              </span>
            )}
            <span className="rw-seg rw-meta">{card.meta.join(", ")}</span>
          </p>
          {card.meta2 === null ? null : <p className="card-meta">{card.meta2}</p>}
        </div>
        <div className="hc-side">
          {card.word.ink === "plain" || card.word.ink === "mute" ? null : <StateMark {...badgeMark({ tone: card.word.ink, label: card.word.text })} />}
          {card.side === null ? null : <span className={`card-when${card.side.ink === "plain" ? "" : ` ink-${card.side.ink}`}`}>{card.side.text}</span>}
        </div>
      </div>
      {hasBody ? (
        <div className="hc-body">
          {card.candle === null ? null : <CandleActions row={card.candle} canWrite={canWrite} />}
          {card.kind === "held" && card.questions.length === 0 ? <p className="empty">The run waits for your answer, but it has no question. Resume or close it from the command line.</p> : null}
          {card.questions.length === 0 ? null : canWrite && card.held !== null ? (
            <HeldForm key={heldKey(card.held.row)} project={card.held.project} row={card.held.row} />
          ) : (
            <ol className="qs">
              {card.questions.map((question, index) => (
                <li key={`${index}`}>
                  <p>{question.text}</p>
                </li>
              ))}
            </ol>
          )}
          {card.ask === null ? null : <AskBody ask={card.ask} title={card.title} canWrite={canWrite} />}
          <Commands card={card} />
          {card.report === null ? null : <Report report={card.report} lines={card.edge === null ? 3 : 4} fades={card.fades} />}
          {card.error === null ? null : <pre className="code-block">{card.error}</pre>}
          {card.check === null || !canWrite || card.check.blocked !== null ? null : <CheckNow project={card.check.project} slug={card.check.slug} subject={card.title} canWrite blocked={card.check.blocked} explain={false} pending={card.check.pending} latest={card.check.latest} />}
          {card.ack === null ? null : <AckButton project={card.ack.project} run={card.ack.run} canWrite={canWrite} subject={card.title} />}
        </div>
      ) : null}
      <div className="hc-acts">
        {card.actions.map((action) => (
          <Link key={action.text} to={action.href}>
            {action.text}
          </Link>
        ))}
      </div>
    </article>
  );
}
