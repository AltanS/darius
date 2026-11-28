import { data } from "react-router";

import type { Route } from "./+types/vigil";
import type { VigilSweep } from "../../../src/web/api.ts";
import { Timeline } from "../components/activity.tsx";
import { LinkedHeadline } from "../components/atoms/headline.tsx";
import { Attention } from "../components/atoms/attention.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { FactsTable, type FactRow } from "../components/atoms/facts-table.tsx";
import { RelTime } from "../components/atoms/rel-time.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { Term } from "../components/atoms/term.tsx";
import { CheckNow } from "../components/check-now.tsx";
import { Crumbs } from "../components/crumbs.tsx";
import { Markdown } from "../components/markdown.tsx";
import { Fold, Section, TitleText } from "../components/ui.tsx";
import { untilShort } from "../lib/activity-place.ts";
import { useClock } from "../lib/clock.tsx";
import { markOf, vigilHeadline, vigilHeadlineLinks } from "../lib/detail-marks.ts";
import { href } from "../lib/paths.ts";
import { vigilWord } from "../lib/state-words.ts";
import { checkBlocked, failKindText, vigilWaits } from "../lib/view.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/** `VigilDetail.activity` holds at most this many entries; a list that long says so. */
const ACTIVITY_SHOWN = 100;

export function loader({ context, params }: Route.LoaderArgs) {
  const vigil = context.vigil(params.ws, params.slug);
  if (vigil === null) throw data(`No vigil ${params.slug} in workspace ${params.ws}.`, { status: 404 });
  return { vigil, canWrite: context.canWrite };
}

export const meta: Route.MetaFunction = ({ data: loaded, params }) => [{ title: `${loaded?.vigil.row.title ?? params.slug} · ${params.ws} | darius` }];

/** "1 fail (exit 1), 2 pass": what each check of a sweep said. */
function checksText(sweep: VigilSweep): string {
  return sweep.checks.map((check) => `step ${check.index} ${check.outcome}${check.exit === null || check.exit === 0 ? "" : ` (exit ${check.exit})`}`).join(", ");
}

/** How a sweep ended: its outcome, and why a failure failed. */
function outcomeText(sweep: VigilSweep): string {
  const outcome = sweep.outcome ?? "none";
  return sweep.failKind === null ? outcome : `${outcome}, ${sweep.failKind}`;
}

/** The mark of a sweep's outcome: a failure shows its state; a vigil that holds is calm text, with no colour. */
function SweepResult({ sweep }: { sweep: VigilSweep }): React.ReactNode {
  const text = outcomeText(sweep);
  if (sweep.outcome === "failed") return <StateMark state="failed" label={text} />;
  if (sweep.outcome === "held" || sweep.outcome === "passed" || sweep.outcome === "ok") return <span className="lt-word-muted">{text}</span>;
  return <StateMark state="quiet" label={text} tint="icon" />;
}

export default function Vigil({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { vigil, canWrite } = loaderData;
  const { row, failure, sweeps } = vigil;
  const { today } = useClock();
  const word = vigilWord(row);
  const waits = vigilWaits(row, today);
  const checkNow = <CheckNow key={row.slug} project={vigil.project} slug={row.slug} subject={row.title} canWrite={canWrite} blocked={checkBlocked(row)} explain pending={vigil.pending} latest={row.lastCheckedAt === undefined ? null : { at: row.lastCheckedAt, outcome: row.lastOutcome }} />;
  const flagMark = word === null ? null : markOf(word);
  const failureFacts: FactRow[] =
    failure === null
      ? []
      : [
          ...(failure.command === null ? [] : [{ label: "Command", value: { kind: "text" as const, text: <code className="inline-code">{failure.command}</code> } }]),
          ...(failure.expected === null ? [] : [{ label: "Expected", value: { kind: "text" as const, text: <code className="inline-code">{failure.expected}</code> } }]),
          { label: "When", value: { kind: "time", iso: failure.at } },
          { label: "Machine", value: { kind: "entity", entity: "machine", name: failure.host, to: href({ to: "machine", host: failure.host }) } },
          { label: "Kind", value: { kind: "text", text: failKindText(failure.failKind) } },
        ];
  return (
    <div>
      <header className="page-head page-head-tight">
        <Crumbs title={row.title} />
        <h1 className="page-title page-title-sans">
          <TitleText text={row.title} />
        </h1>
        <p className="page-meta meta-flow">
          <Term kind="vigil" />
          <StateMark {...(flagMark ?? { state: "open" as const })} />
          {waits.map((part) => (
            <span key={part}>{part}</span>
          ))}
          <code className="text-faint">{row.slug}</code>
        </p>
        <LinkedHeadline text={vigilHeadline(row, failure)} links={vigilHeadlineLinks(row, failure)} page={{ to: "vigil", ws: vigil.project, slug: row.slug }} />
        {vigil.closedReason === null ? null : <p className="lede lede-tight">Closed because: {vigil.closedReason}</p>}
        {vigil.pausedReason === null || !row.paused ? null : <p className="lede lede-tight">Paused because: {vigil.pausedReason}</p>}
        {failure === null ? checkNow : null}
      </header>

      <div className="board">
        <div className="board-main">
          {failure === null || flagMark === null ? null : (
            <Section title="Why flagged">
              <ul className="nl-list">
                <Attention
                  state={flagMark.state}
                  lead={flagMark.label}
                  rows={[
                    {
                      id: "why-flagged",
                      children: `Step ${failure.index}: ${failure.text}. ${failure.exit === null ? failure.outcome : `${failure.outcome}, exit ${failure.exit}`}.`,
                      action: checkNow,
                    },
                  ]}
                />
              </ul>
              <div className="card">
                <FactsTable facts={failureFacts} />
                {failure.source === "body" ? <p className="rail-note">This sweep did not record Command and Expected. They come from the current body, which may have changed since.</p> : null}
                <p className="fu-label">Output, last lines</p>
                {failure.outputTail === null ? <p className="text-muted">The output is not stored on this machine.</p> : failure.outputTail === "" ? <p className="text-muted">The check printed nothing.</p> : <pre className="code-block">{failure.outputTail}</pre>}
              </div>
            </Section>
          )}

          <Section title="Last sweeps" aside={<span className="text-muted">newest first</span>}>
            {sweeps.length === 0 ? (
              <EmptyState noun="vigil" text="This vigil has not been swept yet." />
            ) : (
              <div className="panel table-scroll">
                <table className="grid-table">
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Result</th>
                      <th scope="col">Checks</th>
                      <th scope="col">By</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sweeps.map((sweep) => (
                      <tr key={sweep.at}>
                        <td>
                          <RelTime iso={sweep.at} />
                        </td>
                        <td>
                          <SweepResult sweep={sweep} />
                        </td>
                        <td>{sweep.reason ?? checksText(sweep)}</td>
                        <td>{sweep.who}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          {vigil.activity.length === 0 ? null : (
            <Section title="Activity" id="activity">
              <Timeline entries={vigil.activity} project={vigil.project} olderHref={null} isCapped={vigil.activity.length >= ACTIVITY_SHOWN} sentence={untilShort} />
            </Section>
          )}
        </div>

        <aside className="board-rail">
          <Section title="The check">
            <div className="folds">
              <Fold summary="Checklist" open={failure === null}>
                {vigil.body.length === 0 ? <EmptyState noun="vigil" text="No checklist on this machine." /> : <Markdown blocks={vigil.body} />}
              </Fold>
            </div>
          </Section>
        </aside>
      </div>
    </div>
  );
}
