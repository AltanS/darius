import { data, Link } from "react-router";

import type { Route } from "./+types/candle";
import { LinkedHeadline } from "../components/atoms/headline.tsx";
import { Attention } from "../components/atoms/attention.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { EntityLink } from "../components/atoms/entity-link.tsx";
import { FactsTable, type FactRow } from "../components/atoms/facts-table.tsx";
import { RelTime } from "../components/atoms/rel-time.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { Crumbs } from "../components/crumbs.tsx";
import { CandleActions, SeverityTag, SourceLink } from "../components/candles.tsx";
import { Markdown } from "../components/markdown.tsx";
import { Section, TitleText } from "../components/ui.tsx";
import { useClock } from "../lib/clock.tsx";
import { APP_ONLY_TEXT, canAccept, canAnswer, decisionLines, deliveryText, followUpRun, missingDecisionText, outText, recommendText, seenText, statusBadge, stepKey, stepText, stillReportedText } from "../lib/candles.ts";
import { candleHeadline, candleHeadlineLinks } from "../lib/detail-marks.ts";
import { candleState } from "../lib/state-marks.ts";
import { href } from "../lib/paths.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/** One candle: its text, what the person can do, where it came from, how its alert went and what happened to it. */
export function loader({ context, params }: Route.LoaderArgs) {
  const detail = context.candle(params.ws, params.key);
  if (detail === null) throw data(`No candle ${params.key} in workspace ${params.ws}.`, { status: 404 });
  return { row: detail.row, blocks: detail.blocks, delivery: detail.delivery, canWrite: context.canWrite };
}

export const meta: Route.MetaFunction = ({ data: loaded, params }) => [{ title: `${loaded?.row.title ?? params.key} · ${params.ws} | darius` }];

export default function Candle({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { row, blocks, delivery, canWrite } = loaderData;
  const { offset } = useClock();
  const badge = statusBadge(row.status);
  const state = candleState(row.status);
  const decisions = decisionLines(row, offset);
  const again = stillReportedText(row);
  const out = outText(row);
  const child = followUpRun(row);
  const isOpenToAction = canAnswer(row) || canAccept(row);
  const facts: FactRow[] = [
    ...(row.target === undefined ? [] : [{ label: "Target", value: { kind: "text" as const, text: <span className="break-words">{row.target}</span> } }]),
    { label: "Source", value: { kind: "text", text: <SourceLink row={row} /> } },
    ...(row.run === undefined ? [] : [{ label: "Newest run", value: { kind: "entity" as const, entity: "run" as const, name: row.run, to: href({ to: "run", ws: row.project, run: row.run }) } }]),
    { label: "Last seen", value: { kind: "time", iso: row.lastSeen.at } },
  ];
  return (
    <article>
      <header className="page-head page-head-tight">
        <Crumbs title={row.title} />
        <h1 className="page-title page-title-sans">
          <TitleText text={row.title} />
        </h1>
        <p className="page-meta meta-flow">
          <span className="rw-chips">
            <SeverityTag row={row} />
          </span>
          <StateMark state={state} label={badge.label} />
          <span>{seenText(row.reports)}</span>
          <span>
            first seen <RelTime iso={row.firstSeen.at} />
          </span>
        </p>
        <LinkedHeadline text={candleHeadline(row, isOpenToAction)} links={candleHeadlineLinks(row, isOpenToAction)} page={{ to: "candle", ws: row.project, key: row.key }} />
        {again === null ? null : <p className="page-warn tone-late">{again}</p>}
      </header>

      <div className="board">
        <div className="board-main">
          {isOpenToAction ? (
            <Section title="Decide">
              <ul className="nl-list">
                <Attention
                  state={state}
                  lead={badge.label}
                  rows={[
                    {
                      id: "decide",
                      children: row.decision === undefined ? "This candle waits for your decision." : recommendText(row.decision),
                      foot: { label: "Decide", open: true, children: <CandleActions row={row} canWrite={canWrite} /> },
                    },
                  ]}
                />
              </ul>
            </Section>
          ) : null}

          {row.decision === undefined ? null : (
            <>
              <Section title="What happened">
                <p className="ritem-detail">{row.decision.what}</p>
              </Section>
              <Section title="Impact">
                <p className="ritem-detail">{row.decision.impact}</p>
              </Section>
              <Section title="What the system did">
                <p className="ritem-detail">{row.decision.done}</p>
              </Section>
              <Section title="Options">
                <ul className="candle-options">
                  {row.decision.options.map((option) => (
                    <li key={`${option.choice}/${option.effect}`} className="break-words">
                      <span className="candle-option-choice">{option.choice}</span>: {option.effect}
                    </li>
                  ))}
                </ul>
                <p className="break-words">{recommendText(row.decision)}</p>
              </Section>
            </>
          )}

          {row.decision !== undefined && row.detail === undefined && blocks === null ? null : (
            <Section title="Detail">
              {row.detail === undefined && blocks === null ? <EmptyState noun="candle" text="This candle has no detail text." /> : null}
              {row.detail === undefined ? null : <p className="ritem-detail">{row.detail}</p>}
              {blocks === null ? null : (
                <div className="measure">
                  <Markdown blocks={blocks} />
                </div>
              )}
              {row.decision === undefined ? <p className="fu-off">{missingDecisionText(row)}</p> : null}
            </Section>
          )}

          {decisions.length === 0 && out === null ? null : (
            <Section title="What was decided">
              <div className="card">
                {decisions.map((line) => (
                  <p key={line} className="break-words">
                    {line}
                  </p>
                ))}
                {out === null ? null : <p>{out}</p>}
                {child === null ? null : (
                  <p>
                    Follow-up run <EntityLink kind="run" name={child} to={href({ to: "run", ws: row.project, run: child })} />
                  </p>
                )}
              </div>
            </Section>
          )}
        </div>

        <aside className="board-rail">
          <Section title="Where it came from">
            <div className="panel panel-pad">
              <FactsTable facts={facts} ids={[{ label: "Key", value: row.key }]} />
            </div>
          </Section>

          <Section title="Alert">
            <div className="panel panel-pad">
              {delivery.length === 0 ? (
                <p className="rail-note">{APP_ONLY_TEXT}</p>
              ) : (
                <ul className="candle-delivery">
                  {delivery.map((one) => (
                    <li key={one.channel} className="break-words">
                      {deliveryText(one, offset)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          <Section title="History">
            <div className="panel panel-pad">
              <ol className="fnd-history" aria-label="History, oldest first">
                {row.history.map((step, index) => (
                  <li key={stepKey(step, index)} className="break-words">
                    {step.run === undefined ? stepText(step, offset) : <Link to={href({ to: "run", ws: row.project, run: step.run })}>{stepText(step, offset)}</Link>}
                  </li>
                ))}
              </ol>
            </div>
          </Section>
        </aside>
      </div>
    </article>
  );
}
