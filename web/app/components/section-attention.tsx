/**
 * Needs a look on the Rituals and Vigils sections (0.145.0): the rituals that
 * are late, wait for an answer or failed, and the vigils that are flagged or
 * late, as `Attention` cards grouped by state, before the calm agenda. A
 * flagged vigil keeps "Check now" as its next step; any other item links to its
 * page. The calm list that follows leaves these rows out, so each item shows once.
 */

import type { PendingStart } from "../../../src/web/api.ts";
import { checkKey } from "../lib/check-poll.ts";
import { href, vigilAnchor } from "../lib/paths.ts";
import { ATTENTION_ANCHOR, problemTotal, type Problem, type ProblemGroup } from "../lib/section-attention.ts";
import { LABELS } from "../lib/terms.ts";
import { Attention, type AttentionRow } from "./atoms/attention.tsx";
import { BlockHead } from "./atoms/block-head.tsx";
import { EntityLink } from "./atoms/entity-link.tsx";
import { CheckNow } from "./check-now.tsx";

/** Why a paused vigil's "Check now" is off. */
const PAUSED = "This vigil is paused. Resume it to check it.";

interface BlockProps {
  groups: readonly ProblemGroup[];
  /** Name the workspace of each item: the page covers more than one. */
  showProject: boolean;
  /** A flagged vigil gets "Check now": false for the loopback viewer. */
  canCheck: boolean;
  /** The checks that run now, by `project/slug`. */
  checks: Readonly<Record<string, PendingStart>>;
}

function rowOf(problem: Problem, group: ProblemGroup, { showProject, canCheck, checks }: Omit<BlockProps, "groups">): AttentionRow {
  const id = problem.kind === "vigil" ? vigilAnchor(problem.slug) : `look-${problem.key.replaceAll("/", "-")}`;
  const subject = (
    <>
      <EntityLink kind={problem.kind} name={problem.title} to={problem.href} className="att-above" />
      {showProject ? <EntityLink kind="workspace" name={problem.project} to={href({ to: "overview", ws: problem.project })} className="att-above att-ws" /> : null}
    </>
  );
  const children = `${problem.sentence}.`;
  if (problem.kind === "vigil" && problem.flagged && canCheck) {
    return { id, subject, children, action: <CheckNow project={problem.project} slug={problem.slug} subject={problem.title} canWrite blocked={problem.paused ? PAUSED : null} explain={false} pending={checks[checkKey(problem.project, problem.slug)] ?? null} /> };
  }
  const text = problem.kind === "vigil" ? "Open vigil" : group.key === "waits" ? "Answer" : "Open ritual";
  return { id, subject, children, action: { text, to: problem.href } };
}

/** The block: one card for each state, a row for each item; nothing when nothing needs a look. */
export function ProblemBlock({ groups, ...rest }: BlockProps): React.ReactNode {
  if (groups.length === 0) return null;
  return (
    <section id={ATTENTION_ANCHOR} className="section sec-needs">
      <BlockHead icon="attention" label={LABELS.needsLook} count={problemTotal(groups)} />
      <ul className="nl-list">
        {groups.map((group) => (
          <Attention key={group.key} state={group.state} lead={group.lead} rows={group.problems.map((problem) => rowOf(problem, group, rest))} />
        ))}
      </ul>
    </section>
  );
}
