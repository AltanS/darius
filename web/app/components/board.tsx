/** The pieces of the command board: the Needs you cards, the Next line, the calm line, the Now rows and the Done lately rows. */

import { Link } from "react-router";

import type { MdBlock } from "../../../src/web/api.ts";
import type { NextLine } from "../lib/agenda.ts";
import { needGroups, NEEDS_ANCHOR, type Ask, type CalmPart, type Card, type DoneRow, type NowRun, type NowStart, type Piece } from "../lib/home.ts";
import { href } from "../lib/paths.ts";
import { badgeMark } from "../lib/state-marks.ts";
import type { Excerpt } from "../lib/view.ts";
import { AckButton } from "./ack.tsx";
import { Attention, type AttentionRow } from "./atoms/attention.tsx";
import { BlockHead } from "./atoms/block-head.tsx";
import { EntityLink } from "./atoms/entity-link.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { CheckNow } from "./check-now.tsx";
import { Command } from "./command.tsx";
import { CandleActions, SeverityTag } from "./candles.tsx";
import { Markdown } from "./markdown.tsx";
import { heldKey } from "../lib/ask.ts";
import { AskForm, EarlierAsks, HeldForm } from "./ask-form.tsx";
import { Elapsed } from "./pulse.tsx";
import { Receipt } from "./receipt.tsx";
import { Row, RowList } from "./row.tsx";
import { Fold } from "./ui.tsx";

interface PiecesProps {
  pieces: readonly Piece[];
}

/** Text in parts: plain text, and a part that is late or bad carries the state mark of its tone, so colour is never the only signal (0.145.0). */
export function Pieces({ pieces }: PiecesProps): React.ReactNode {
  return pieces.map((piece, index) => {
    if (piece.ink === "late" || piece.ink === "bad") {
      return (
        <span key={`${index}`}>
          {piece.text.startsWith(" ") ? " " : ""}
          <StateMark state={piece.ink === "bad" ? "failed" : "late"} label={piece.text.trim()} tint="icon" />
        </span>
      );
    }
    return <span key={`${index}`}>{piece.text}</span>;
  });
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

/** The same line under the name the workspace Overview uses. */
export const HealthLine = Pieces;

interface CalmLineProps {
  parts: readonly CalmPart[];
  /** The first item that is not late: the line ends with "Next: ...". */
  next?: NextLine | null;
  /** More after the counts and the next item: one link to Machines. */
  children?: React.ReactNode;
}

/** What is going on and needs nobody: "2 running, 1 late, 1 due today. Next: Daily report, tomorrow." One muted line under the headline; each count links to its list, in the body colour (0.145.0). */
export function CalmLine({ parts, next = null, children }: CalmLineProps): React.ReactNode {
  if (parts.length === 0 && next === null && children === undefined) return null;
  return (
    <p className="ov-calm text-muted">
      {parts.map((part, index) => (
        <span key={part.key}>
          {index === 0 ? "" : ", "}
          {part.href.startsWith("#") ? <a href={part.href}>{`${String(part.count)} ${part.label}`}</a> : <Link to={part.href}>{`${String(part.count)} ${part.label}`}</Link>}
        </span>
      ))}
      {parts.length === 0 ? "" : "."}
      {next === null ? null : (
        <>
          {parts.length === 0 ? "" : " "}
          <NextInline next={next} />
        </>
      )}
      {children === undefined ? null : <> {children}</>}
    </p>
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
          state="running"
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
        <Row key={start.id} id={start.id} kind={start.item} manual={start.manual} href={start.href} title={start.title} busy state={badgeMark(start.word).state} stateLabel={start.word.label} meta={[start.project]} time={start.tail} />
      ))}
    </RowList>
  );
}

interface NextInlineProps {
  next: NextLine;
}

/** "Next: Daily site report, tomorrow." The calm end of a headline: one link in the body colour to the first item that is not late (0.145.0). */
export function NextInline({ next }: NextInlineProps): React.ReactNode {
  return (
    <>
      {"Next: "}
      <Link to={next.href}>{`${next.title}, ${next.when}`}</Link>.
    </>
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
            state={card.word.ink === "plain" || card.word.ink === "mute" ? null : badgeMark({ tone: card.word.ink, label: card.word.text }).state}
            stateLabel={card.word.text}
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

interface NeedsYouProps {
  cards: readonly Card[];
  /** False for the loopback viewer: the Acknowledge button and the answer form do not draw. */
  canWrite: boolean;
  /** The workspace the page covers; its cards leave the workspace link out. Null on a page of all workspaces. */
  workspace?: string | null;
}

/** The body folded under a card of a run that asks: the summary of its result, then the answer form. */
function AskFoot({ card, ask, canWrite }: { card: Card; ask: Ask; canWrite: boolean }): React.ReactNode {
  return (
    <div className="hc-body">
      {card.meta2 === null ? null : <p className="card-meta">{card.meta2}</p>}
      <AskBody ask={ask} title={card.title} canWrite={canWrite} />
    </div>
  );
}

/** The questions of a held card, with the form for a viewer who can write, else as text and the commands. */
function HeldFoot({ card, canWrite }: { card: Card; canWrite: boolean }): React.ReactNode {
  return (
    <div className="hc-body">
      {canWrite && card.held !== null ? (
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
      <Commands card={card} />
    </div>
  );
}

/** The report and the error of a failed card, then the Acknowledge button. */
function FailedFoot({ card, canWrite }: { card: Card; canWrite: boolean }): React.ReactNode {
  return (
    <div className="hc-body">
      {card.report === null ? null : <Report report={card.report} lines={4} fades={card.fades} />}
      {card.error === null ? null : <pre className="code-block">{card.error}</pre>}
      {card.ack === null ? null : <AckButton project={card.ack.project} run={card.ack.run} canWrite={canWrite} subject={card.title} />}
    </div>
  );
}

/** Who a card is about: the ritual or vigil (or the candle, or the workspace itself) and its workspace, as entity links. On the page of a workspace the card's own workspace is left out: the page says it already. */
function NeedSubject({ card, workspace }: { card: Card; workspace: string | null }): React.ReactNode {
  const place = card.project === workspace ? null : <EntityLink kind="workspace" name={card.project} to={href({ to: "overview", ws: card.project })} className="att-above att-ws" />;
  if (card.kind === "key") {
    return (
      <>
        <span className="att-above">{card.title}</span>
        {card.project === "" ? <span className="att-above att-ws">all workspaces</span> : <EntityLink kind="workspace" name={card.project} to={href({ to: "overview", ws: card.project })} className="att-above att-ws" />}
      </>
    );
  }
  if (card.candle !== null) {
    return (
      <>
        <EntityLink kind="candle" name={card.title} to={card.href} className="att-above" />
        {place}
      </>
    );
  }
  if (card.item === null) return <EntityLink kind="workspace" name={card.title} to={card.href} className="att-above" />;
  return (
    <>
      <EntityLink kind={card.item} name={card.title} to={card.href} className="att-above" />
      {place}
    </>
  );
}

/**
 * One item of Needs you as a row of an `Attention` card (0.145.0): who, one
 * sentence with the cause, and the next step. The step is a button; where the
 * answer is a form (a question, a candle, an acknowledge), the form is folded
 * under the row and its label is the button. A lit candle carries its
 * severity before the sentence. An item that has waited more than 14 days
 * carries its age, "60 d", in the muted colour after the sentence (0.154.0).
 */
function needRow(card: Card, canWrite: boolean, workspace: string | null): AttentionRow {
  const sentence = card.candle === null ? card.sentence : (<><SeverityTag row={card.candle} /> {card.sentence}</>);
  // An item that has waited more than 14 days says so, quietly, after its sentence (0.154.0).
  const row: AttentionRow = { id: card.id, subject: <NeedSubject card={card} workspace={workspace} />, children: card.age === null ? sentence : (<>{sentence} <span className="text-muted need-age" title="How long it has waited">{card.age}</span></>) };
  const open = { text: "Open run", to: card.href };
  switch (card.kind) {
    case "candle":
      if (card.candle === null) row.action = { text: "Open candle", to: card.href };
      if (card.candle !== null) row.foot = { label: "Decide", children: <div className="hc-body"><CandleActions row={card.candle} canWrite={canWrite} /></div> };
      return row;
    case "held":
      if (canWrite && card.held !== null) {
        row.foot = { label: "Answer", children: <HeldFoot card={card} canWrite={canWrite} /> };
        return row;
      }
      row.action = open;
      if (card.questions.length > 0) row.foot = { label: "Read the questions", children: <HeldFoot card={card} canWrite={canWrite} /> };
      return row;
    case "asks":
      if (card.ask === null) row.action = open;
      if (card.ask !== null) row.foot = { label: "Answer", children: <AskFoot card={card} ask={card.ask} canWrite={canWrite} /> };
      return row;
    case "failed":
      row.action = open;
      if (card.report !== null || card.error !== null || card.ack !== null) row.foot = { label: card.ack !== null && canWrite ? "Acknowledge" : "Details", children: <FailedFoot card={card} canWrite={canWrite} /> };
      return row;
    case "stuck":
    case "done":
      row.action = open;
      return row;
    case "flagged":
      if (card.check === null || !canWrite || card.check.blocked !== null) row.action = { text: "Open vigil", to: card.href };
      if (card.check !== null && canWrite && card.check.blocked === null) row.action = <CheckNow project={card.check.project} slug={card.check.slug} subject={card.title} canWrite blocked={card.check.blocked} explain={false} pending={card.check.pending} latest={card.check.latest} />;
      return row;
    case "key":
      row.action = { text: "Open the keys", to: card.href };
      return row;
    case "unreadable":
      row.action = { text: "Open workspace", to: card.href };
      if (card.error !== null) row.foot = { label: "Show the error", children: <pre className="code-block">{card.error}</pre> };
      return row;
  }
}

/**
 * Needs you (0.145.0): one `Attention` card for each state, a row in it for
 * each item that needs a person. A lit candle, a run that waits or asks, a
 * failure nobody saw, a stuck run, a flagged vigil and an unreadable
 * workspace each lead their own card. The anchor is the one the headline
 * links to.
 */
export function NeedsYou({ cards, canWrite, workspace = null }: NeedsYouProps): React.ReactNode {
  return (
    <section className="section sec-needs" id={NEEDS_ANCHOR}>
      <BlockHead icon="waits" label="Needs you" count={cards.length} />
      <ul className="nl-list">
        {needGroups(cards).map((group) => (
          <Attention key={group.lead} state={group.state} lead={group.lead} rows={group.cards.map((card) => needRow(card, canWrite, workspace))} />
        ))}
      </ul>
    </section>
  );
}
