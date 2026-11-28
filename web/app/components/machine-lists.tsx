/**
 * The lists of the machine pages (0.142.0, reworked in 0.143.0): what needs
 * a look, the workspaces a machine runs, the copies it keeps, the rituals
 * on schedule there, the words the page uses, and the projects of the store
 * with their sync. The Machines page and a machine page draw the same rows.
 */

import { Link } from "react-router";

import type { SystemProject } from "../../../src/web/api.ts";
import { useClock } from "../lib/clock.tsx";
import { byteSize, clockTime, dayName, zoneName } from "../lib/format.ts";
import { fullMoment, lastRunWord, nextText, type CopyRow, type PlacedRitual, type RunsHereRow } from "../lib/lists.ts";
import { glossedTerms, lookCards, needGlossed, needItems, reasonParts, type CountItem, type LookItem, type ReasonParts } from "../lib/look.ts";
import { href } from "../lib/paths.ts";
import { badgeMark } from "../lib/state-marks.ts";
import { LABELS, MACHINE_PAGE_TERMS, TERMS, type TermKey } from "../lib/terms.ts";
import type { Badge } from "../lib/tone.ts";
import { Attention, type AttentionRow } from "./atoms/attention.tsx";
import { BlockHead } from "./atoms/block-head.tsx";
import { CountStrip } from "./atoms/count-strip.tsx";
import { DefLine } from "./atoms/def-line.tsx";
import { EntityLink } from "./atoms/entity-link.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { Term } from "./atoms/term.tsx";
import { Cell, Count, Dash, ListRow, ListTable, NameCell, StateCell, When } from "./list-table.tsx";
import { Parts } from "./sentence.tsx";

// --- what needs a look --------------------------------------------------------------------------

/** One row of a card: the ritual and its workspace, the sentence with the cause and the command, the next step. */
function lookRow(item: LookItem): AttentionRow {
  const { subject } = item;
  return {
    id: item.id,
    subject:
      subject === null ? undefined : (
        <>
          <EntityLink kind="ritual" name={subject.title} to={href(subject.ritual)} className="att-above" />
          <span className="sr-only">, </span>
          <EntityLink kind="workspace" name={subject.workspace} to={href(subject.workspaceTarget)} className="att-above att-ws" />
        </>
      ),
    action: item.action === null ? undefined : { text: item.action.text, to: href(item.action.to) },
    children: (
      <>
        <Parts parts={item.parts} linkClass="att-above" icons={false} />
        {item.command === null ? null : (
          <>
            {" Run "}
            <code className="att-above">{item.command}</code>.
          </>
        )}
      </>
    ),
  };
}

/** The words the items use, explained once before them: "A sandbox check is ...". */
function Gloss({ terms }: { terms: readonly TermKey[] }): React.ReactNode {
  return <DefLine terms={terms} className="def-line nl-help" />;
}

function LookGroup({ icon, title, items }: { icon: "ritual" | "machine"; title: string; items: readonly LookItem[] }): React.ReactNode {
  if (items.length === 0) return null;
  return (
    <div className="nl-group">
      <BlockHead icon={icon} label={title} count={items.length} />
      <Gloss terms={glossedTerms(items)} />
      <ul className="nl-list">
        {lookCards(items).map((card) => (
          <Attention key={card.items[0]?.id} state={card.state} lead={card.lead} rows={card.items.map(lookRow)} />
        ))}
      </ul>
    </div>
  );
}

/**
 * What needs a look on a machine: "Rituals that need a look (n)" and, only
 * when there is something, "This machine (n)". Each count is the number of
 * rows right under it. With nothing, one muted line.
 */
export function LookList({ items }: { items: readonly LookItem[] }): React.ReactNode {
  if (items.length === 0) return <p className="nl-none">{LABELS.nothingHere}</p>;
  return (
    <div className="nl">
      <LookGroup icon="ritual" title={LABELS.ritualsLook} items={items.filter((item) => item.kind !== "machine")} />
      <LookGroup icon="machine" title={LABELS.thisMachine} items={items.filter((item) => item.kind === "machine")} />
    </div>
  );
}

// --- the workspaces a machine runs -------------------------------------------------------------

/** A last run: the word and the time, muted; with `colour`, a word other than complete keeps its state mark. */
function LastRun({ word, iso, colour }: { word: Badge; iso: string; colour: boolean }): React.ReactNode {
  const quiet = !colour || word.label === "complete";
  return (
    <>
      {quiet ? <span className="lt-word-muted">{word.label}</span> : <StateMark {...badgeMark(word)} className="lt-outcome" />} <When iso={iso} />
    </>
  );
}

/** What the Why cell of a row says: the parts of its need-you count, or its health reasons when nothing needs you. */
interface Why {
  /** The parts of the need-you count: they sum to the badge in Places. Empty when nothing needs you. */
  strip: CountItem[];
  /** The health reasons, used when the strip is empty. */
  reasons: ReasonParts;
  /** The words the cell uses that the table explains above its rows. */
  glossed: TermKey[];
}

function whyOf(row: RunsHereRow): Why {
  const strip = needItems(row.needParts, row.name);
  const reasons = strip.length > 0 ? { parts: [], glossed: [], more: 0 } : reasonParts(row.reasons, row.name);
  return { strip, reasons, glossed: strip.length > 0 ? needGlossed(strip) : reasons.glossed };
}

/**
 * The Why of a workspace. When something needs you: the parts of the count
 * of its badge in Places, a strip of nouns with their icons, each a link to
 * its section; the parts sum to the badge. Else its three worst health
 * reasons, then "and n more", a link to the workspace with every reason in
 * its title.
 */
function WhyText({ row }: { row: RunsHereRow }): React.ReactNode {
  const { strip, reasons } = whyOf(row);
  if (strip.length > 0) return <CountStrip items={strip} linkClass="lt-above lt-why-link" />;
  return (
    <>
      <Parts parts={reasons.parts} linkClass="lt-above lt-why-link" />
      {reasons.more === 0 ? null : (
        <>
          {" and "}
          <Link to={href({ to: "overview", ws: row.name })} className="lt-above lt-why-link" title={row.reasons.join(", ")}>{`${String(reasons.more)} more`}</Link>
        </>
      )}
    </>
  );
}

/** The words the rows use, explained right under the heading of the table, before the rows: vigil, candle, finding. */
export function TableGloss({ rows }: { rows: readonly RunsHereRow[] }): React.ReactNode {
  const used = new Set(rows.flatMap((row) => whyOf(row).glossed));
  return <DefLine terms={MACHINE_PAGE_TERMS.filter((key) => used.has(key))} className="def-line lt-gloss" />;
}

interface RunsHereProps {
  rows: readonly RunsHereRow[];
  /** Show the Open runs column (a machine page). */
  openRuns?: boolean;
  caption: string;
}

/** The workspaces a machine runs: Health, Workspace, Why, Rituals, (Open runs,) Last run. The health word is the only colour in a row. */
export function RunsHereTable({ rows, openRuns = false, caption }: RunsHereProps): React.ReactNode {
  return (
    <ListTable
      caption={caption}
      className="lt-ws lt-capped"
      columns={[
        { label: LABELS.columnHealth, kind: "state" },
        { label: LABELS.columnWorkspace, kind: "name" },
        { label: LABELS.columnWhy, kind: "text" },
        { label: LABELS.columnRituals, kind: "num" },
        ...(openRuns ? [{ label: LABELS.columnOpenRuns, kind: "num" } as const] : []),
        { label: LABELS.columnLastRun, kind: "time" },
      ]}
    >
      <tbody>
        {rows.map((row) => (
          <ListRow key={row.name}>
            <StateCell state={row.health} mark={row.state} />
            <NameCell title={row.name} to={href({ to: "overview", ws: row.name })} entity="workspace" workspaceIcon={row.icon} />
            <Cell label={LABELS.columnWhy} wrap>
              {row.reasons.length === 0 && row.needs === 0 ? null : <WhyText row={row} />}
            </Cell>
            <Cell label={LABELS.columnRituals} kind="num">
              {row.rituals === 0 ? <span className="lt-muted">none</span> : <span className="lt-n">{row.rituals}</span>}
            </Cell>
            {openRuns ? (
              <Cell label={LABELS.columnOpenRuns} kind="num">
                <Count n={row.openRuns} />
              </Cell>
            ) : null}
            <Cell label={LABELS.columnLastRun} kind="time">
              {row.lastRun === null || row.lastWord === null ? <Dash title={LABELS.noRunYet} /> : <LastRun word={row.lastWord} iso={row.lastRun.at} colour={false} />}
            </Cell>
          </ListRow>
        ))}
      </tbody>
    </ListTable>
  );
}

/** The copies a machine keeps: one wrapping line, each the workspace as an entity link, and the health mark, small, only when it is not OK. */
export function CopiesLine({ copies }: { copies: readonly CopyRow[] }): React.ReactNode {
  if (copies.length === 0) return <p className="text-muted">{`It keeps no ${TERMS.copy.word}.`}</p>;
  return (
    <ul className="lt-copies">
      {copies.map((copy) => (
        <li key={copy.name} className={`tone-${copy.health.tone}`}>
          <EntityLink kind="workspace" name={copy.name} to={href({ to: "overview", ws: copy.name })} />
          {copy.health.label === "OK" ? <span className="sr-only">, OK</span> : <StateMark state={copy.state} label={copy.health.label} className="lt-copy-word" />}
        </li>
      ))}
    </ul>
  );
}

// --- the rituals on schedule -----------------------------------------------------------------------

interface OnScheduleProps {
  rituals: readonly PlacedRitual[];
  caption: string;
}

/** The rituals on schedule: Ritual, Workspace, Last run, Next. No state column: the ones with a problem are under Needs a look. Titles wrap. */
export function OnScheduleTable({ rituals, caption }: OnScheduleProps): React.ReactNode {
  const clock = useClock();
  return (
    <ListTable
      caption={caption}
      className="lt-rituals lt-capped"
      columns={[
        { label: LABELS.columnRitual, kind: "name" },
        { label: LABELS.columnWorkspace, kind: "text" },
        { label: LABELS.columnLastRun, kind: "time" },
        { label: LABELS.columnNext, kind: "time" },
      ]}
    >
      <tbody>
        {rituals.map((placed) => {
          const { ritual, workspace } = placed;
          const next = nextText(ritual, clock);
          const word = ritual.lastAt === null ? null : lastRunWord(ritual.state === "running" ? null : ritual.lastOutcome, ritual.state === "running" ? "running" : null);
          return (
            <ListRow key={`${workspace}/${ritual.slug}`}>
              <NameCell title={ritual.title} to={href({ to: "ritual", ws: workspace, slug: ritual.slug })} entity="ritual" wrap />
              <Cell label={LABELS.columnWorkspace}>
                <EntityLink kind="workspace" name={workspace} to={href({ to: "overview", ws: workspace })} className="lt-ws-name lt-above" />
              </Cell>
              <Cell label={LABELS.columnLastRun} kind="time">
                {ritual.lastAt === null || word === null ? (
                  <Dash title={LABELS.noRunYet} />
                ) : ritual.lastRun === null ? (
                  <LastRun word={word} iso={ritual.lastAt} colour />
                ) : (
                  <Link to={href({ to: "run", ws: workspace, run: ritual.lastRun })} className="lt-above">
                    <LastRun word={word} iso={ritual.lastAt} colour />
                  </Link>
                )}
              </Cell>
              <Cell label={LABELS.columnNext} kind="time">
                {next === null ? (
                  <Dash title="no schedule" />
                ) : (
                  <span className={next.late ? "lt-late" : undefined} title={next.title ?? undefined}>
                    {next.text}
                  </span>
                )}
              </Cell>
            </ListRow>
          );
        })}
      </tbody>
    </ListTable>
  );
}

// --- the words and the clock of the page -------------------------------------------------------------

/** "What do these words mean?": the terms the page uses, closed by default. */
export function TermsHelp({ terms }: { terms: readonly TermKey[] }): React.ReactNode {
  return (
    <details className="terms">
      <summary>{LABELS.termsSummary}</summary>
      <dl className="terms-list">
        {terms.map((key) => (
          <div key={key}>
            <dt>
              <Term kind={key} text={TERMS[key].word} />
            </dt>
            <dd>{TERMS[key].definition}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The anchor of every time on the page: its zone and the time now. */
export function TimeNote(): React.ReactNode {
  const { now, offset } = useClock();
  const iso = new Date(now).toISOString();
  const day = dayName(iso, offset).split(" ")[0] ?? "";
  return (
    <p className="time-note">
      {`Times are in ${zoneName(offset)}, the zone of the machine that serves this page; now `}
      <time dateTime={iso} title={fullMoment(iso, offset)}>{`${day} ${clockTime(iso, offset)}`}</time>.
    </p>
  );
}

/** The projects of the store, the largest first: Workspace, Size, Rituals, Vigils, Runs, Synced. */
export function ProjectsTable({ projects }: { projects: readonly SystemProject[] }): React.ReactNode {
  const sorted = projects.toSorted((left, right) => right.bytes - left.bytes || left.project.localeCompare(right.project));
  return (
    <ListTable
      caption="Projects and syncs, the largest first"
      className="lt-projects lt-capped"
      columns={[
        { label: "Workspace", kind: "name" },
        { label: "Size", kind: "num" },
        { label: "Rituals", kind: "num" },
        { label: "Vigils", kind: "num" },
        { label: "Runs", kind: "num" },
        { label: "Synced", kind: "time" },
      ]}
    >
      <tbody>
        {sorted.map((project) => (
          <ListRow key={project.project}>
            <NameCell title={project.project} to={href({ to: "overview", ws: project.project })} />
            <Cell label="Size" kind="num">
              {byteSize(project.bytes)}
            </Cell>
            <Cell label="Rituals" kind="num">
              <Count n={project.rituals} />
            </Cell>
            <Cell label="Vigils" kind="num">
              <Count n={project.vigils} />
            </Cell>
            <Cell label="Runs" kind="num">
              <Count n={project.runs} />
            </Cell>
            <Cell label="Synced" kind="time">
              {project.lastSync === null ? <span className="lt-muted">never</span> : <When iso={project.lastSync} />}
            </Cell>
          </ListRow>
        ))}
      </tbody>
    </ListTable>
  );
}
