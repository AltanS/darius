import { data, Link } from "react-router";

import type { Route } from "./+types/run";
import type { RunRow } from "../../../src/web/api.ts";
import { RunTrail, SentenceLine } from "../components/activity.tsx";
import { Attention } from "../components/atoms/attention.tsx";
import { LinkedHeadline } from "../components/atoms/headline.tsx";
import { DefLine } from "../components/atoms/def-line.tsx";
import { EntityLink } from "../components/atoms/entity-link.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { FactsTable, type FactRow } from "../components/atoms/facts-table.tsx";
import { RelTime } from "../components/atoms/rel-time.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { NextStepBlock } from "../components/ack.tsx";
import { Crumbs } from "../components/crumbs.tsx";
import { FollowUpSection } from "../components/follow-up.tsx";
import { Markdown } from "../components/markdown.tsx";
import { Actions, Items, ResultPanel } from "../components/result.tsx";
import { Questions } from "../components/runs.tsx";
import { Fold, Section, TitleText } from "../components/ui.tsx";
import { useFollowStarts } from "../lib/follow-starts.ts";
import { markOf, runHeadline, runHeadlineLinks } from "../lib/detail-marks.ts";
import { costFact, loginFact } from "../lib/cost.ts";
import { duration } from "../lib/format.ts";
import { href, itemTarget } from "../lib/paths.ts";
import { itemKind, itemManual } from "../lib/kind.ts";
import { resultState, stateLabel } from "../lib/state-marks.ts";
import { failureSentence } from "../lib/reasons.ts";
import { originView, thenLines, trailLines } from "../lib/run-origin.ts";
import { statusOf } from "../lib/status.ts";
import { resultWord } from "../lib/result.ts";
import { excerpt, itemLabel, itemSlug, nextRunText, nextStep, runFailure, runState, stuckFor, stuckText } from "../lib/view.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/** The most events of one run the page reads: a run has a handful, so this is only a bound. */
const TRAIL_MAX = 200;

export async function loader({ context, params }: Route.LoaderArgs) {
  const run = context.run(params.ws, params.run);
  if (run === null) throw data(`No run ${params.run} in workspace ${params.ws}.`, { status: 404 });
  const status = statusOf(context);
  const project = status.projects.find((candidate) => candidate.name === run.project);
  // Against the status time, not the browser clock, so the page hydrates with the same text.
  const failure = runFailure(run.project, run.row, status.utcOffset);
  const next = failure === null ? null : nextStep(failure, { today: status.today, offset: status.utcOffset });
  const ritual = project?.rituals.find((candidate) => `ritual/${candidate.slug}` === run.row.item);
  // A closed, complete ritual run with a result can have a follow-up from this page (0.65.0: with no command
  // question it carries a decision note). Whether it can start is a check that takes seconds over ssh, so since
  // 0.98.0 the loader does not run it: the card asks `GET /api/run/follow-up/ready` after the page shows. The
  // loader says only whether a card is certain: a run with a command question or a proposal (0.69.0: a
  // needs-decision item with a key) shows it either way, with the reason when it is off. A plain followable run
  // shows the card only when the check passes.
  const hasCommands = (run.result?.questions ?? []).some((question) => (question.commands ?? []).length > 0);
  const hasProposals = (run.result?.items ?? []).some((item) => item.state === "needs-decision" && item.key !== undefined);
  const isFollowable = run.result !== null && run.row.item.startsWith("ritual/") && run.row.phase === "closed" && run.row.outcome === "complete";
  const followUp = hasCommands || isFollowable ? { host: ritual?.host ?? status.host, certain: hasCommands || (hasProposals && isFollowable) } : null;
  // Each follow-up with its state word against the runs of the project (0.69.0).
  const children = run.children.map((child) => ({ ...child, state: runState(child.row, project?.runs ?? []) }));
  // Where the run came from, what came of it, and its own events (0.92.0), from the ledger and the activity model.
  const clock = { today: status.today, offset: status.utcOffset };
  const trail = trailLines(context.activity(run.project, { run: run.row.run, limit: TRAIL_MAX }).filter((entry) => entry.run === run.row.run));
  // The starts of a follow-up, a resume or a run now that this run asked for and that are not confirmed yet: the page follows them (`follow-starts.ts`).
  const starting = context
    .pending(run.project)
    .filter((start) => start.state === "starting" && start.parent === run.row.run)
    .map((start) => start.id);
  return { starting, run, origin: originView(run.origin, run.row.startedAt, clock), came: thenLines(children, run.readBy, clock), trail, kind: itemKind(run.row.item), slug: itemSlug(run.row.item), manual: itemManual(run.row.item, ritual), host: ritual?.host ?? null, label: itemLabel(project, run.row.item), stuck: stuckFor(run.row, status.generatedAt), state: runState(run.row, project?.runs ?? []), next, followUp, children, canWrite: context.canWrite, nextRun: nextRunText(ritual, { now: Date.parse(status.generatedAt), today: status.today, offset: status.utcOffset }), canRunNow: run.row.item.startsWith("ritual/") };
}

export const meta: Route.MetaFunction = ({ data: loaded, params }) => [{ title: `${loaded?.label ?? "Run"} · ${params.ws} | darius` }];

function muted(text: string): React.ReactNode {
  return <span className="text-muted">{text}</span>;
}

/** The Cost and Login facts of a run (0.146.0): what it cost and how it logged in. A run with no figure shows a muted dash. */
function costFacts(row: RunRow): FactRow[] {
  const cost = costFact(row.cost);
  const login = loginFact(row);
  const costValue: React.ReactNode =
    cost === null ? (
      <span className="lt-dash" title="no cost was recorded">
        -
      </span>
    ) : cost.note === "" ? (
      cost.amount
    ) : row.cost?.source === "notional" ? (
      <>
        {cost.amount}, {muted(cost.note)}
      </>
    ) : (
      <>
        {cost.amount} {muted(cost.note)}
      </>
    );
  return [
    { label: "Cost", value: { kind: "text", text: costValue } },
    ...(login === null ? [] : [{ label: "Login", value: { kind: "text" as const, text: login } }]),
  ];
}

export default function Run({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { run, origin, came, trail, kind, host, label, stuck, state, next, followUp, children, canWrite, nextRun, canRunNow, starting } = loaderData;
  useFollowStarts(starting);
  const { row, project } = run;
  const mark = stuck === null ? markOf(state) : { state: "late" as const, label: "May be stuck", tone: "late" as const };
  // A complete report names itself: its first heading is the page title, so it is not shown twice.
  // Any other run (failed, abandoned, running, held) is titled by its ritual.
  const complete = row.phase === "closed" && row.outcome === "complete";
  const headline = complete ? (excerpt(run.findings)?.headline ?? null) : null;
  const body = headline === null || run.findings === null ? run.findings : run.findings.slice(1);
  const title = headline ?? label;
  const took = row.endedAt === null ? null : duration(row.startedAt, row.endedAt);
  // The questions that wait for an answer: those of a held run, or of a complete result nobody answered.
  const asks = row.phase === "held" ? row.questions.length : state.tone === "wait" ? (run.result?.questions.length ?? 0) : 0;
  const itemTo = href(itemTarget(project, row.item));
  const runTo = (id: string): string => href({ to: "run", ws: project, run: id });
  const facts: FactRow[] = [
    { label: kind === "ritual" ? "Ritual" : "Vigil", value: { kind: "entity", entity: kind, name: label, to: itemTo } },
    ...(host === null ? [] : [{ label: "Machine", value: { kind: "entity" as const, entity: "machine" as const, name: host, to: href({ to: "machine", host }) } }]),
    ...costFacts(row),
    { label: "Ended", value: row.endedAt === null ? { kind: "text", text: <span className="text-muted">not yet</span> } : { kind: "time", iso: row.endedAt } },
    ...(run.followUpOf === null ? [] : [{ label: "Follows up", value: { kind: "entity" as const, entity: "run" as const, name: run.followUpOf, to: runTo(run.followUpOf) } }]),
    ...(run.followUps.length === 0
      ? []
      : [
          {
            label: "Follow-ups",
            value: {
              kind: "text" as const,
              text: (
                <span className="fu-links">
                  {run.followUps.map((child) => (
                    <EntityLink key={child} kind="run" name={child} to={runTo(child)} />
                  ))}
                </span>
              ),
            },
          },
        ]),
  ];
  return (
    <article>
      <header className="page-head page-head-tight">
        <Crumbs itemKind={kind} title={title} parent={title === label ? undefined : { label, target: itemTarget(project, row.item) }} />
        <h1 className="page-title page-title-run">
          {title === label ? (
            <Link to={itemTo} className="title-link">
              <TitleText text={label} />
            </Link>
          ) : (
            <TitleText text={title} />
          )}
        </h1>
        <p className="page-meta meta-flow">
          <StateMark {...mark} />
          {title === label ? null : <EntityLink kind={kind} name={label} to={itemTo} />}
          <span>
            started <RelTime iso={row.startedAt} />
          </span>
          {took === null ? null : <span>took {took}</span>}
          <span>{row.who === "timer" ? "by timer" : `by ${row.who}`}</span>
        </p>
        <LinkedHeadline text={runHeadline(row, asks, stuck !== null)} links={runHeadlineLinks(row, asks, { next: next !== null })} page={{ to: "run", ws: project, run: row.run }} />
        <DefLine terms={asks > 0 ? ["question"] : []} />
        {origin.leads.length === 0 && origin.approved === null && origin.grants.length === 0 && origin.note === null && came.length === 0 ? null : (
          <div className="origin">
            {origin.leads.map((lead) => (
              <SentenceLine key={`${lead.before}${lead.run ?? ""}`} sentence={lead} project={project} />
            ))}
            {origin.approved === null ? null : <p>Approved: {origin.approved}.</p>}
            {origin.grants.length === 0 ? null : (
              <Fold summary={origin.grants.length === 1 ? "Granted line" : `Granted lines (${origin.grants.length})`}>
                <p className="text-muted">A granted line is a command line you allowed this run to use when you answered.</p>
                {origin.grants.map((grant, index) => (
                  <p key={`${index}`}>
                    <code className="break-all">{grant}</code>
                  </p>
                ))}
              </Fold>
            )}
            {origin.note === null ? null : <p className="break-words">Note: {origin.note}</p>}
            {came.map((sentence) => (
              <SentenceLine key={`${sentence.before}${sentence.run ?? ""}`} sentence={sentence} project={project} />
            ))}
          </div>
        )}
        {stuck === null ? null : <p className="page-warn tone-late">{stuckText(stuck)}</p>}
        {failureSentence(row.reason ?? row.failure) === null ? null : (
          <p className="page-warn tone-bad">
            <code>{row.reason ?? row.failure}</code> {failureSentence(row.reason ?? row.failure)}
          </p>
        )}
      </header>

      <div className="board">
        <div className="board-main">
          {row.phase === "held" ? (
            <Section title="Needs you">
              <ul className="nl-list">
                <Attention
                  state="waits"
                  lead={stateLabel("waits")}
                  rows={[
                    {
                      id: "needs",
                      children: row.questions.length === 0 ? "The run waits for your answer, but it has no question." : row.questions.length === 1 ? "1 question waits for your answer." : `${String(row.questions.length)} questions wait for your answer.`,
                      foot: { label: "Answer", open: true, children: <Questions project={project} run={row} canWrite={canWrite} /> },
                    },
                  ]}
                />
              </ul>
            </Section>
          ) : null}

          {next === null ? null : (
            <Section title="What happens next" id="next">
              <NextStepBlock step={next} canWrite={canWrite} showRun={false} />
            </Section>
          )}

          {run.result === null ? null : (
            <ResultPanel
              project={project}
              row={row}
              result={run.result}
              canWrite={canWrite}
              nextRun={nextRun}
              canRunNow={canRunNow}
              afterQuestions={
                followUp === null ? null : (
                  <FollowUpSection key={row.run} project={project} run={row.run} plan={followUp} questions={run.result.questions} items={run.result.items} />
                )
              }
            />
          )}

          {children.length === 0 ? null : (
            <Section title={children.length === 1 ? "Its follow-up" : "Its follow-ups"}>
              <DefLine terms={["followUp"]} />
              <ol className="fu-kids">
                {children.map((child) => (
                  <li key={child.row.run} className="card fu-kid">
                    <p className="fu-kid-head">
                      <EntityLink kind="run" name={child.row.run} to={href({ to: "run", ws: project, run: child.row.run })} />
                      <StateMark {...markOf(child.state)} />
                      <span className="text-muted">
                        started <RelTime iso={child.row.startedAt} />, by {child.row.who}
                      </span>
                    </p>
                    {child.approved.length === 0 && child.items.length === 0 ? null : (
                      <p className="ritem-key">
                        approved {[...child.approved.map((n) => `question ${n}`), ...child.items.map((key) => `item ${key}`)].join(", ")}
                      </p>
                    )}
                    {child.result === null ? (
                      <p className="text-muted">{child.row.phase === "closed" ? "It handed in no result." : "No result yet."}</p>
                    ) : (
                      <>
                        <p>
                          <StateMark state={resultState(child.result.status)} label={resultWord(child.result.status)} /> {child.result.summary}
                        </p>
                        {child.result.actions.length === 0 ? null : (
                          <div>
                            <p className="fu-label">What it changed</p>
                            <Actions actions={child.result.actions} />
                          </div>
                        )}
                        {child.result.items.length === 0 ? null : (
                          <div>
                            <p className="fu-label">What it reported</p>
                            <Items items={child.result.items} project={project} />
                          </div>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ol>
            </Section>
          )}

          {body !== null ? (
            <Section title="Report">
              <div className="measure">
                <Markdown blocks={body} />
              </div>
            </Section>
          ) : row.phase === "closed" ? (
            <Section title="Report">
              <EmptyState noun="run" text="This run left no report." />
            </Section>
          ) : null}
        </div>

        <aside className="board-rail">
          <Section title="Run details">
            <div className="panel panel-pad">
              <FactsTable
                facts={facts}
                ids={[{ label: "Run", value: row.run }, ...(run.skillHash === null ? [] : [{ label: "Skill hash", value: run.skillHash.slice(0, 12), title: run.skillHash }])]}
              />
              <RunTrail lines={trail} />
            </div>
          </Section>
        </aside>
      </div>
    </article>
  );
}
