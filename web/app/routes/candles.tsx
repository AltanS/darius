import { Link } from "react-router";

import type { Route } from "./+types/candles";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { Headline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { StateChip } from "../components/atoms/state-chip.tsx";
import { ChipRow, chipClass } from "../components/chip-row.tsx";
import { CandleRows, LitCandles } from "../components/candles.tsx";
import { Section } from "../components/ui.tsx";
import { emptyText, filterCandles, candlesHref, litCount, readView, type CandleView } from "../lib/candles.ts";
import { needVerb } from "../lib/fleet.ts";
import { scopeOfRequest } from "../lib/scope.ts";
import { ATTENTION_ANCHOR, LIST_CAP, readAll, withAll } from "../lib/section-attention.ts";
import { statusOf } from "../lib/status.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

/**
 * The Candles page (0.112.0), for `/candles` (all workspaces) and
 * `/w/:ws/candles` (one workspace). Two views, in the address: the lit candles
 * (the default) and all of them. A candle is a problem that needs you and does
 * not go out by itself; the page lists each with how bad it is, where, and
 * how often it was seen. 0.145.0: the lit candles lead as `Attention` cards,
 * one for each severity; the other candles follow as a calm list of at most 50.
 */
export async function loader({ context, request, params }: Route.LoaderArgs) {
  const status = statusOf(context);
  const { projects } = scopeOfRequest(status, request, params.ws);
  const searchParams = new URL(request.url).searchParams;
  const view = readView(searchParams);
  const all = readAll(searchParams);
  const names = new Set(projects.map((project) => project.name));
  const rows = (await context.candles()).filter((row) => names.has(row.project));
  const shown = filterCandles(rows, view);
  const calm = shown.filter((row) => row.status !== "lit");
  return {
    scope: params.ws ?? null,
    view,
    lit: shown.filter((row) => row.status === "lit"),
    calm: all ? calm : calm.slice(0, LIST_CAP),
    calmTotal: calm.length,
    litTotal: litCount(rows),
    allTotal: rows.length,
    many: new Set(rows.map((row) => row.project)).size > 1,
    canWrite: context.canWrite,
  };
}

export const meta: Route.MetaFunction = ({ data }) => [{ title: data?.scope === null || data === undefined ? "Candles | darius" : `Candles · ${data.scope} | darius` }];

export default function Candles({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { scope, view, lit, calm, calmTotal, litTotal, allTotal, many, canWrite } = loaderData;
  const showProject = scope === null && many;
  return (
    <div>
      <PageHead
        title="Candles"
        term="candle"
        workspace={scope}
        headline={
          <Headline
            parts={[{ count: litTotal, term: "candle", state: "lit", to: { to: "section", ws: scope, section: "candles", hash: ATTENTION_ANCHOR } }]}
            total={litTotal}
            verb={needVerb(litTotal)}
            calm={
              <>
                {litTotal === 0 ? "No candle is lit. " : ""}
                <Link to={candlesHref(scope, "all")}>{`${String(allTotal)} ${allTotal === 1 ? "candle" : "candles"} in all`}</Link>.
              </>
            }
          />
        }
        defs={["candle"]}
      />
      <div className="board">
        <div className="board-main">
          {lit.length === 0 ? null : (
            <section id={ATTENTION_ANCHOR} className="section sec-needs">
              <BlockHead icon="candle" label="Lit candles" count={lit.length} order="worst first" />
              <LitCandles rows={lit} showProject={showProject} canWrite={canWrite} />
            </section>
          )}
          {calm.length === 0 ? null : (
            <section className="section">
              <BlockHead icon="candle" label="Other candles" count={calmTotal} order="answered, accepted, out" />
              <div className="panel">
                <CandleRows rows={calm} showProject={showProject} empty="" />
                <MoreLink shown={calm.length} total={calmTotal} to={withAll(candlesHref(scope, view))} noun="candle" />
              </div>
            </section>
          )}
          {lit.length === 0 && calm.length === 0 ? <EmptyState noun="candle" text={emptyText(view, allTotal > 0)} /> : null}
        </div>
        <aside className="board-rail rail-first rail-filter">
          <Section title="View">
            <nav aria-label="View" className="filters panel panel-pad">
              <ChipRow label="Show" current={view}>
                <StateChip state="lit" to={candlesHref(scope, "lit" satisfies CandleView)} active={view === "lit"} label={`lit (${String(litTotal)})`} />
                <Link to={candlesHref(scope, "all")} className={chipClass(view === "all")} aria-current={view === "all" ? "true" : undefined}>
                  {`all (${String(allTotal)})`}
                </Link>
              </ChipRow>
            </nav>
          </Section>
        </aside>
      </div>
    </div>
  );
}
