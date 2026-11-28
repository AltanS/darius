/**
 * The parts of the workspace pages (0.140.0, 0.141.0): a health word with
 * its dot, the facts line of a workspace Overview and the table
 * of the rituals darius starts for it (0.143.0: the row is a ritual; a djinn
 * is the session that performs one). 0.145.0: the head is the `PageHead` of
 * the Overview, the rituals are a table with a state mark and entity links.
 * Colour is never the only signal: every dot comes with its word.
 */

import { Link } from "react-router";

import type { FleetDjinn, FleetWorkspace, WorkspaceHealth } from "../../../src/web/api.ts";
import { useClock } from "../lib/clock.tsx";
import { healthWord, workspaceFacts } from "../lib/fleet.ts";
import { lastRunWord, nextText } from "../lib/lists.ts";
import { badgeMark, healthState, type StateKey } from "../lib/state-marks.ts";
import { href } from "../lib/paths.ts";
import { LABELS } from "../lib/terms.ts";
import type { Badge } from "../lib/tone.ts";
import { EntityLink } from "./atoms/entity-link.tsx";
import { MoreLink } from "./atoms/more-link.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { Cell, Dash, ListRow, ListTable, NameCell, When } from "./list-table.tsx";
import { Parts } from "./sentence.tsx";

interface HealthProps {
  health: WorkspaceHealth;
}

/** The health word with its state mark: the shape and the colour say the same thing as the word. */
export function HealthWord({ health }: HealthProps): React.ReactNode {
  const word = healthWord(health);
  return <StateMark state={healthState(health)} label={word.label} tone={word.tone} />;
}

/** The rituals the Overview lists before "and n more". */
export const HEADER_DJINNS = 5;

/** The mark of a ritual's state: its own key, and the words when they are not the word of the key. */
interface DjinnMark {
  state: StateKey;
  label: string | undefined;
}

/** The state of a ritual darius starts, as a mark. */
function djinnMark(djinn: FleetDjinn, clock: { now: number; today: string; offset: number }): DjinnMark {
  if (djinn.state === "running") return { state: "running", label: undefined };
  if (djinn.state === "held") return { state: "waits", label: undefined };
  if (djinn.state === "late") return { state: "late", label: undefined };
  if (djinn.state === "due") return { state: "due-today", label: undefined };
  const next = nextText(djinn, clock);
  // "due tomorrow", "due Fri 2 Oct 07:00", "due now": the icon says "next due", the words say when.
  return next === null ? { state: "quiet", label: "no schedule" } : { state: "next-due", label: next.text.startsWith("due") ? next.text : `due ${next.text}` };
}

/** A last run: the word and the time; a run that completed is muted, any other word keeps its state mark. */
function LastRunCell({ djinn }: { djinn: FleetDjinn }): React.ReactNode {
  if (djinn.lastOutcome === null || djinn.lastAt === null) return <Dash title={LABELS.noRunYet} />;
  const word: Badge = lastRunWord(djinn.lastOutcome === "running" || djinn.lastOutcome === "held" ? null : djinn.lastOutcome, djinn.lastOutcome === "running" ? "running" : djinn.lastOutcome === "held" ? "held" : null);
  const quiet = word.label === "complete";
  return (
    <>
      {quiet ? <span className="lt-word-muted">{word.label}</span> : <StateMark {...badgeMark(word)} className="lt-outcome" />} <When iso={djinn.lastAt} />
    </>
  );
}

interface RunsOnProps {
  djinn: FleetDjinn;
  self: string;
}

/** The machine that runs a ritual: an entity link ("only on" before it when the ritual is pinned there), with a muted note when it is this machine. */
function RunsOn({ djinn, self }: RunsOnProps): React.ReactNode {
  if (djinn.host === null) return <span className="text-muted">any machine</span>;
  return (
    <>
      {djinn.why === "pinned" ? "only on " : null}
      <EntityLink kind="machine" name={djinn.host} to={href({ to: "machine", host: djinn.host })} className="lt-above" />
      {djinn.host === self ? <span className="text-muted"> (this machine)</span> : null}
    </>
  );
}

interface RitualsTableProps {
  workspace: FleetWorkspace;
  self: string;
}

/** The rituals darius starts for a workspace: Ritual, State, Runs on, Last run; at most five, with "and n more" to the Rituals page. */
export function WorkspaceRituals({ workspace, self }: RitualsTableProps): React.ReactNode {
  const clock = useClock();
  const ws = workspace.name;
  const shown = workspace.djinns.slice(0, HEADER_DJINNS);
  return (
    <>
      <ListTable
        caption={`${LABELS.ritualsDarius} for ${ws}`}
        className="lt-rituals lt-capped"
        columns={[
          { label: LABELS.columnRitual, kind: "name" },
          { label: "State", kind: "state" },
          { label: "Runs on", kind: "text" },
          { label: LABELS.columnLastRun, kind: "time" },
        ]}
      >
        <tbody>
          {shown.map((djinn) => {
            const mark = djinnMark(djinn, clock);
            return (
              <ListRow key={djinn.slug}>
                <NameCell title={djinn.title} to={href({ to: "ritual", ws, slug: djinn.slug })} entity="ritual" wrap />
                <Cell label="State" kind="state">
                  <StateMark state={mark.state} label={mark.label} className="lt-word" />
                </Cell>
                <Cell label="Runs on">
                  <RunsOn djinn={djinn} self={self} />
                </Cell>
                <Cell label={LABELS.columnLastRun} kind="time">
                  {djinn.lastRun === null ? (
                    <LastRunCell djinn={djinn} />
                  ) : (
                    <Link to={href({ to: "run", ws, run: djinn.lastRun })} className="lt-above">
                      <LastRunCell djinn={djinn} />
                    </Link>
                  )}
                </Cell>
              </ListRow>
            );
          })}
        </tbody>
      </ListTable>
      <MoreLink shown={shown.length} total={workspace.djinns.length} to={href({ to: "section", ws, section: "rituals" })} noun="ritual" />
    </>
  );
}

interface FactsProps {
  workspace: FleetWorkspace;
  self: string;
}

/** The facts line under the headline: the machines that run the workspace and its copies (its health is the mark after the title). Machine names are entity-style terms with their icons. */
export function WorkspaceFacts({ workspace, self }: FactsProps): React.ReactNode {
  return (
    <p className="page-meta ws-facts">
      <Parts parts={workspaceFacts(workspace, self)} />
    </p>
  );
}
