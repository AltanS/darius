/**
 * The Milestones page, read-only. A milestone is one compact row: its number
 * in mono, its title, a thin bar and "103 of 143 checks done". It opens in
 * place (a details element) and lists its specs: a tick or an open circle, the
 * label, the title, the checks, what it waits for, and Blocked, Waiting or
 * Skipped in words, and a link to the milestone's own page (README, spec
 * texts, worklogs). The data is in `lib/milestones.ts`.
 */

import { Link } from "react-router";

import { rowState } from "../lib/agenda-state.ts";
import { href } from "../lib/paths.ts";
import { milestoneState } from "../lib/state-marks.ts";
import { type MilestoneGroup, type MilestoneView, type SpecView, type WorkspaceMilestones } from "../lib/milestones.ts";
import { EmptyState } from "./atoms/empty-state.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { TitleText } from "./ui.tsx";

/** The state of a spec or a milestone that has a word of its own (Blocked, Waiting, Skipped, Deferred), as a mark. */
function WordMark({ word }: { word: NonNullable<SpecView["word"]> }): React.ReactNode {
  const { state, label } = rowState(word);
  return <StateMark state={state} label={label} />;
}

interface MarkProps {
  ticked: boolean;
}

/** The checks of a spec or a milestone as a state mark: done (a tick in a box) or open (an empty box). The shape says it; the word is for a screen reader. */
export function Mark({ ticked }: MarkProps): React.ReactNode {
  return <StateMark state={ticked ? "checks-done" : "checks-open"} size="dot" icon className="ms-mark" />;
}

interface SpecItemProps {
  spec: SpecView;
}

/** The line under a spec title: Blocked, Waiting or Skipped, the checks, what it waits for. */
export function SpecMeta({ spec }: SpecItemProps): React.ReactNode {
  return (
    <>
      {spec.word === null ? null : <WordMark word={spec.word} />}
      <span>{spec.checks}</span>
      {spec.dependsOn.length === 0 ? null : <span>{`depends on ${spec.dependsOn.join(", ")}`}</span>}
    </>
  );
}

function SpecItem({ spec }: SpecItemProps): React.ReactNode {
  return (
    <li className="ms-spec">
      <Mark ticked={spec.ticked} />
      <div className="ms-spec-main">
        <p className="ms-spec-title">
          <span className="ms-id">{spec.label}</span>
          <TitleText text={spec.title} />
        </p>
        <p className="ms-spec-meta">
          <SpecMeta spec={spec} />
        </p>
      </div>
    </li>
  );
}

interface MilestoneItemProps {
  milestone: MilestoneView;
  workspace: string;
}

function MilestoneItem({ milestone, workspace }: MilestoneItemProps): React.ReactNode {
  const { target } = milestone;
  return (
    <li className="ms-item">
      <details className="ms-row" id={milestone.id}>
        <summary className="ms-sum">
          <span className="ms-top">
            <span className="ms-id">{milestone.id}</span>
            <span className="ms-title">
              <TitleText text={milestone.title} />
            </span>
            <span className="ms-chev" aria-hidden="true" />
          </span>
          <span className="ms-prog">
            <progress className={`ms-bar${milestone.ticked ? " ms-bar-done" : ""}`} value={milestone.done} max={Math.max(milestone.total, 1)} aria-hidden="true" />
            <span className="ms-count">{milestone.checks}</span>
          </span>
          {target === null || !target.past ? null : (
            <span className="ms-late ms-late-sum">{`target ${target.text}, past`}</span>
          )}
        </summary>
        <div className="ms-body">
          <p className="ms-meta">
            {milestone.word === null ? null : <WordMark word={milestone.word} />}
            <span>{milestone.started === null ? "not started" : `started ${milestone.started}`}</span>
            {target === null ? <span>no target</span> : target.past ? <span className="ms-late">{`target ${target.text}, past`}</span> : <span>{`target ${target.text}`}</span>}
          </p>
          <p className="ms-open">
            <Link to={href({ to: "milestone", ws: workspace, ref: milestone.ref })}>{`Open ${milestone.id}: README, spec texts, worklogs`}</Link>
          </p>
          {milestone.specs.length === 0 ? (
            <p className="ms-none">No specs yet.</p>
          ) : (
            <ul className="ms-specs">
              {milestone.specs.map((spec) => (
                <SpecItem key={spec.slug} spec={spec} />
              ))}
            </ul>
          )}
        </div>
      </details>
    </li>
  );
}

interface GroupProps {
  group: MilestoneGroup;
  workspace: string;
}

function Group({ group, workspace }: GroupProps): React.ReactNode {
  return (
    <li className="ms-group-item" id={`ms-group-${group.key}`}>
      <h3 className="ms-group">
        <StateMark state={milestoneState(group.key)} label={group.title} /> <span className="ms-group-n">{group.rows.length}</span>
      </h3>
      <ul className="ms-rows">
        {group.rows.map((row) => (
          <MilestoneItem key={row.slug} milestone={row} workspace={workspace} />
        ))}
      </ul>
    </li>
  );
}

interface WorkspaceProps {
  workspace: WorkspaceMilestones;
  /** Name the workspace above its milestones: the all-workspaces page does. */
  named: boolean;
}

/** The milestones of one workspace: its groups in one frame, then "N archived". */
export function Workspace({ workspace, named }: WorkspaceProps): React.ReactNode {
  const empty = workspace.groups.length === 0;
  return (
    <section className="ms-ws" aria-label={named ? undefined : `Milestones of ${workspace.name}`}>
      {named ? (
        <h2 className="ms-ws-name">
          <Link to={href({ to: "section", ws: workspace.name, section: "milestones" })}>{workspace.name}</Link>
        </h2>
      ) : null}
      {workspace.error === null ? null : (
        <p className="ms-error">
          <StateMark state="unreadable" tint="icon" /> darius could not read this workspace: {workspace.error}
        </p>
      )}
      {empty ? (
        <EmptyState noun="milestone" text="No milestones in this workspace." />
      ) : (
        <ul className="ms-groups">
          {workspace.groups.map((group) => (
            <Group key={group.key} group={group} workspace={workspace.name} />
          ))}
        </ul>
      )}
      {workspace.archived === 0 ? null : <p className="ms-archived">{`${workspace.archived} archived`}</p>}
    </section>
  );
}
