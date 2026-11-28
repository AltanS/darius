/**
 * The UI kit (0.144.0): every atom of `components/atoms` in every state, with
 * demo props. The reference for a new page: a page shows a ritual, a vigil, a
 * candle, a finding, a run, a machine or a workspace through these, never by
 * hand. It is not in the navigation; Settings, About links to it. It draws in
 * the theme of the app: change the theme in Settings, General, and the kit follows.
 */

import { Link } from "react-router";

import type { Route } from "./+types/kit";
import { ActionButton } from "../components/atoms/action-button.tsx";
import { Attention } from "../components/atoms/attention.tsx";
import { BlockHead } from "../components/atoms/block-head.tsx";
import { CountStrip } from "../components/atoms/count-strip.tsx";
import { DefLine } from "../components/atoms/def-line.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { EntityLink, type EntityKind } from "../components/atoms/entity-link.tsx";
import { FactsTable } from "../components/atoms/facts-table.tsx";
import { Headline, LinkedHeadline } from "../components/atoms/headline.tsx";
import { MoreLink } from "../components/atoms/more-link.tsx";
import { PageHead } from "../components/atoms/page-head.tsx";
import { RelTime } from "../components/atoms/rel-time.tsx";
import { StateChip } from "../components/atoms/state-chip.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { Term } from "../components/atoms/term.tsx";
import { Icon } from "../components/icon.tsx";
import { Section } from "../components/ui.tsx";
import { GLYPHS, type GlyphName } from "../lib/glyphs.ts";
import { needItems } from "../lib/look.ts";
import { href } from "../lib/paths.ts";
import { STATE_MARKS, type StateKey } from "../lib/state-marks.ts";
import type { HeadlinePart } from "../lib/headline.ts";
import { TERMS, type TermKey } from "../lib/terms.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

export const meta: Route.MetaFunction = () => [{ title: "UI kit | darius" }];

/** A fixed moment for the demo times. */
const DEMO_TIME = "2026-11-26T08:00:00.000Z";

const ENTITIES: readonly { kind: EntityKind; name: string; to: string }[] = [
  { kind: "ritual", name: "Nightly report", to: href({ to: "ritual", ws: "demo-shop", slug: "nightly" }) },
  { kind: "workspace", name: "demo-shop", to: href({ to: "overview", ws: "demo-shop" }) },
  { kind: "machine", name: "host-a", to: href({ to: "machine", host: "host-a" }) },
  { kind: "run", name: "Run 7F3K", to: href({ to: "run", ws: "demo-shop", run: "7F3K" }) },
  { kind: "vigil", name: "Certificate expiry", to: href({ to: "vigil", ws: "demo-shop", slug: "cert" }) },
  { kind: "candle", name: "Disk is almost full", to: href({ to: "candle", ws: "demo-shop", key: "disk" }) },
  { kind: "milestone", name: "Faster checkout", to: href({ to: "milestone", ws: "demo-shop", ref: "M12" }) },
];

/** A full run id: the entity link shows its tail. */
const LONG_RUN = "01JD3ZQ8M4T7N2X9V5W6Y1K3F7";

/** The demo parts of a headline: they sum to the 5 of the strip below. */
const ANSWER_PART: HeadlinePart = { count: 2, term: "run", state: "to answer", after: true, to: { to: "section", ws: "demo-shop", section: "runs" } };
const VIGIL_PART: HeadlinePart = { count: 2, term: "vigil", state: "flagged", to: { to: "section", ws: "demo-shop", section: "vigils" } };
const CANDLE_PART: HeadlinePart = { count: 1, term: "candle", state: "lit", to: { to: "section", ws: "demo-shop", section: "candles" } };
const HEADLINE_PARTS: readonly HeadlinePart[] = [ANSWER_PART, VIGIL_PART, CANDLE_PART];

// SAFETY: the keys of `TERMS` are its `TermKey`s.
const TERM_KEYS = Object.keys(TERMS) as TermKey[];

// SAFETY: the keys of a table are its names; `STATE_MARKS` is keyed by `StateKey` and `GLYPHS` by `GlyphName`.
const STATE_KEYS = Object.keys(STATE_MARKS) as StateKey[];
// SAFETY: as above, the keys of `GLYPHS` are its `GlyphName`s.
const GLYPH_NAMES = Object.keys(GLYPHS) as GlyphName[];

/** The subject of an Attention row: the ritual and its workspace as entity links. */
function subject(ritual: string, workspace: string): React.ReactNode {
  return (
    <>
      <EntityLink kind="ritual" name={ritual} to="#kit" className="att-above" />
      <EntityLink kind="workspace" name={workspace} to="#kit" className="att-above att-ws" />
    </>
  );
}

function Spec({ title, id, children }: { title: string; id: string; children: React.ReactNode }): React.ReactNode {
  return (
    <Section title={title} id={id}>
      <div className="kit-stack">{children}</div>
    </Section>
  );
}

function Case({ label, children }: { label: string; children: React.ReactNode }): React.ReactNode {
  return (
    <div className="kit-case">
      <p className="kit-label">{label}</p>
      <div className="kit-demo">{children}</div>
    </div>
  );
}

export default function Kit(): React.ReactNode {
  const strip = needItems(
    [
      { kind: "answer", count: 2 },
      { kind: "vigil", count: 2 },
      { kind: "candle", count: 1 },
    ],
    "demo-shop",
  );
  return (
    <div className="stack">
      <header className="page-head page-head-tight">
        <h1 className="page-title">UI kit</h1>
        <p className="lede">
          The atoms of the app, each in every state. A page shows a ritual, a vigil, a candle, a finding, a run, a machine or a workspace through these, and does not draw them by hand. The kit follows the theme: change it in <Link to={href({ to: "host", page: "settings" })}>Settings</Link>.
        </p>
      </header>

      <Spec title="Icon" id="icon">
        <Case label="Icon: every glyph of the one table, 16 grid, round strokes">
          <ul className="kit-glyphs">
            {GLYPH_NAMES.map((name) => (
              <li key={name}>
                <Icon name={name} size={20} />
                <span>{name}</span>
              </li>
            ))}
          </ul>
        </Case>
      </Spec>

      <Spec title="Term" id="term">
        <Case label="Term: the icon and the noun of every term, singular and plural from the count">
          <ul className="kit-grid">
            {TERM_KEYS.map((key) => (
              <li key={key}>
                <Term kind={key} count={1} />
                <Term kind={key} count={2} />
                <Term kind={key} />
              </li>
            ))}
          </ul>
        </Case>
        <Case label="Term with a state, before the noun or after it, as a link">
          <Term kind="vigil" count={2} state="flagged" href={href({ to: "section", ws: "demo-shop", section: "vigils" })} />
          <Term kind="candle" count={1} state="lit" href={href({ to: "section", ws: "demo-shop", section: "candles" })} />
          <Term kind="run" count={3} state="to answer" after href={href({ to: "section", ws: "demo-shop", section: "runs" })} />
          <Term kind="ritual" count={1} state="failed" />
        </Case>
        <Case label={`Every term has an icon: ${Object.values(TERMS).map((term) => `${term.word} is ${term.icon}`).join(", ")}`}>
          <span className="text-muted">The icon of a noun comes from lib/terms.ts, never from a page.</span>
        </Case>
      </Spec>

      <Spec title="StateMark" id="state-mark">
        <Case label="StateMark: every state, in its own shape and tone">
          <ul className="kit-grid">
            {STATE_KEYS.map((key) => (
              <li key={key}>
                <StateMark state={key} />
              </li>
            ))}
          </ul>
        </Case>
        <Case label="With its own words, tinted icon only (inside a sentence), the dot form, and the dot with its icon">
          <StateMark state="late" label="3 days late" />
          <span>
            <StateMark state="online" label="Both machines are online." tint="icon" />
          </span>
          <StateMark state="failed" label="Failing" size="dot" />
          <StateMark state="waits" label="Needs you" size="dot" icon />
        </Case>
        <Case label="The badge form: the shape of the state and a number, on a tab or a row of Places; a count of zero draws nothing">
          <StateMark state="due-today" size="badge" count={3} label="due today or late" />
          <StateMark state="late" size="badge" count={1} label="late" />
          <StateMark state="open" size="badge" count={2} label="open findings" tone="wait" />
          <StateMark state="lit" size="badge" count={4} label="lit" />
          <StateMark state="waits" size="badge" count={12} label="need you" />
          <StateMark state="lit" size="badge" count={0} label="lit" />
          <span className="text-muted">(the last one is a count of zero)</span>
        </Case>
        <Case label="Health words of a workspace">
          <StateMark state="unreadable" label="Unreadable" />
          <StateMark state="failed" label="Failing" />
          <StateMark state="waits" label="Needs you" />
          <StateMark state="ok" label="OK" />
          <StateMark state="quiet" label="Quiet" />
        </Case>
      </Spec>

      <Spec title="ActionButton" id="action-button">
        <Case label="ActionButton: the next step of an item">
          <ActionButton to={href({ to: "run", ws: "demo-shop", run: "7F3K" })}>Answer</ActionButton>
          <ActionButton to={href({ to: "run", ws: "demo-shop", run: "7F3K" })}>Open run</ActionButton>
        </Case>
      </Spec>

      <Spec title="EntityLink" id="entity-link">
        <Case label="EntityLink: the name of a thing with the icon of its noun">
          <ul className="kit-grid">
            {ENTITIES.map((entity) => (
              <li key={entity.kind}>
                <EntityLink kind={entity.kind} name={entity.name} to={entity.to} />
              </li>
            ))}
          </ul>
        </Case>
        <Case label="A run shows its short id, the full id on hover">
          <EntityLink kind="run" name={LONG_RUN} to={href({ to: "run", ws: "demo-shop", run: LONG_RUN })} />
        </Case>
        <Case label="A workspace with an icon of its own, and without a link">
          <EntityLink kind="workspace" name="demo-shop" to={href({ to: "overview", ws: "demo-shop" })} workspaceIcon={{ kind: "emoji", text: "S" }} />
          <EntityLink kind="machine" name="host-b" />
        </Case>
      </Spec>

      <Spec title="Attention" id="attention">
        <Case label="Attention: items that need a look. The state leads once; one row for each item with its subject, one sentence and its button. One item is one row beside the lead">
          <ul className="nl-list">
            <Attention
              state="waits"
              lead="Waits for your answer"
              rows={[
                { id: "kit-waits", subject: subject("Price sync", "demo-shop"), action: { text: "Answer", to: href({ to: "run", ws: "demo-shop", run: "7F3K" }) }, children: <>It asked 2 questions <RelTime iso={DEMO_TIME} />.</> },
              ]}
            />
            <Attention
              state="failed"
              lead="Failed"
              rows={[
                { id: "kit-failed-1", subject: subject("Weekly traffic summary", "demo-shop"), action: { text: "Open run", to: href({ to: "run", ws: "demo-shop", run: "7F3K" }) }, children: <>Its last run failed <RelTime iso={DEMO_TIME} />.</> },
                { id: "kit-failed-2", subject: subject("Backup check", "ledger-tools"), action: { text: "Open run", to: href({ to: "run", ws: "ledger-tools", run: "8G4L" }) }, children: <>Its last run failed <RelTime iso={DEMO_TIME} />.</> },
                { id: "kit-failed-3", subject: subject("Bounce scan", "mail-relay"), action: { text: "Open ritual", to: href({ to: "ritual", ws: "mail-relay", slug: "bounce" }) }, children: <>Its last run failed <RelTime iso={DEMO_TIME} />.</> },
              ]}
            />
            <Attention
              state="flagged"
              lead="Flagged"
              rows={[{ id: "kit-flagged", subject: subject("Certificate expiry", "demo-shop"), action: { text: "Open vigil", to: href({ to: "vigil", ws: "demo-shop", slug: "cert" }) }, children: <>Step 1 failed, exit 1.</> }]}
            />
            <Attention
              state="late"
              lead="Late"
              rows={[{ id: "kit-late", subject: subject("Daily integrity cycle", "demo-shop"), action: { text: "Open ritual", to: href({ to: "ritual", ws: "demo-shop", slug: "nightly" }) }, children: <>Due <RelTime iso={DEMO_TIME} />; its last run completed <RelTime iso={DEMO_TIME} />.</> }]}
            />
            <Attention
              state="waits"
              lead="Waits for your answer"
              rows={[
                {
                  id: "kit-foot",
                  subject: subject("Price sync", "ledger-tools"),
                  action: <ActionButton to="#kit">Check now</ActionButton>,
                  foot: { label: "Answer here", children: <p className="text-muted">The answer form sits here, closed until asked for.</p> },
                  children: <>The action is a node of the page, and a form folds under the row.</>,
                },
              ]}
            />
            <Attention state="failed" lead="Sandbox check failed" rows={[{ id: "kit-machine", children: <>Its last sandbox check failed. Run <code>darius box check</code>.</> }]} />
          </ul>
        </Case>
      </Spec>

      <Spec title="CountStrip" id="count-strip">
        <Case label="CountStrip: the parts of the need-you count, 5 in all; with a total the parts must add up to it">
          <CountStrip items={strip} total={5} />
        </Case>
      </Spec>

      <Spec title="PageHead" id="page-head">
        <Case label="PageHead: the title with the icon of its noun, the scope, the headline and the words it uses (no breadcrumb here)">
          <PageHead title="Vigils" term="vigil" workspace="demo-shop" crumbs={false} headline={<Headline parts={HEADLINE_PARTS} total={5} verb="need you" calm="Everything else is quiet." />} defs={["vigil", "candle"]} />
        </Case>
        <Case label="PageHead of a workspace: its own icon in place of the noun's, and the health mark after the title">
          <PageHead title="demo-shop" term="workspace" icon={<span className="ws-icon ws-icon-emoji ws-page-icon" aria-hidden="true">S</span>} after={<StateMark state="waits" label="Needs you" />} crumbs={false} headline={<Headline parts={HEADLINE_PARTS} total={5} verb="need you" />} />
        </Case>
        <Case label="PageHead for all workspaces, with a mark that is no noun">
          <PageHead title="Activity" icon="activity" workspace={null} crumbs={false} headline={<Headline parts={[]} calm="Nothing needs a look." />} />
        </Case>
      </Spec>

      <Spec title="Headline" id="headline">
        <Case label="Headline: problems first, each count a link to its block, body colour underlined, no icons; the parts add up to the total">
          <Headline parts={HEADLINE_PARTS} total={5} verb="need you" calm="Everything else is quiet." />
        </Case>
        <Case label="A part of zero is not said; with no part the calm words stand alone">
          <Headline parts={[{ ...CANDLE_PART, count: 0 }, VIGIL_PART]} verb="need a look" />
          <Headline parts={[]} calm="Nothing needs a look." />
        </Case>
      </Spec>

      <Spec title="LinkedHeadline" id="linked-headline">
        <Case label="LinkedHeadline: the one sentence of a detail page; the phrase that names a block of the page links to it (the hash of its section)">
          <LinkedHeadline text="This run waits for your answer to 2 questions." links={[{ phrase: "your answer", hash: "needs" }]} page={{ to: "run", ws: "demo-shop", run: "7F3K" }} />
          <LinkedHeadline text="Step 1 failed, exit 1. Check it now." links={[{ phrase: "Step 1", hash: "why-flagged" }]} page={{ to: "vigil", ws: "demo-shop", slug: "cert" }} />
        </Case>
      </Spec>

      <Spec title="MoreLink" id="more-link">
        <Case label="MoreLink: the end of a capped list, a link to the full list; it draws nothing when the list shows everything">
          <MoreLink shown={5} total={12} to={href({ to: "section", ws: "demo-shop", section: "vigils" })} noun="vigil" />
          <MoreLink shown={5} total={6} to={href({ to: "section", ws: "demo-shop", section: "vigils" })} noun="vigil" />
          <MoreLink shown={50} total={50} to="#kit" noun="run" />
        </Case>
      </Spec>

      <Spec title="StateChip" id="state-chip">
        <Case label="StateChip: a filter chip with a state mark inside; the one that is on is lit">
          <nav aria-label="Demo filter" className="fchips">
            <StateChip state="waits" to="#kit" active label="Waits for you" />
            <StateChip state="failed" to="#kit" active={false} />
            <StateChip state="running" to="#kit" active={false} />
            <StateChip state="ok" to="#kit" active={false} label="Complete" />
          </nav>
        </Case>
      </Spec>

      <Spec title="EmptyState" id="empty-state">
        <Case label="EmptyState: the icon of the noun and one sentence">
          <EmptyState noun="candle" text="No candle is lit." />
        </Case>
        <Case label="With a command, and with a button">
          <EmptyState noun="workspace" text="No workspace is linked on this machine." command="darius link" />
          <EmptyState noun="run" text="This page failed to load." action={{ text: "Reload", to: "#kit" }} />
        </Case>
      </Spec>

      <Spec title="FactsTable" id="facts-table">
        <Case label="FactsTable: entity, time and state values, with the raw ids folded under Ids">
          <FactsTable
            facts={[
              { label: "Runs on", value: { kind: "entity", entity: "machine", name: "host-b", to: href({ to: "machine", host: "host-b" }) } },
              { label: "Ritual", value: { kind: "entity", entity: "ritual", name: "Nightly report", to: href({ to: "ritual", ws: "demo-shop", slug: "nightly" }) } },
              { label: "Parent run", value: { kind: "entity", entity: "run", name: LONG_RUN, to: href({ to: "run", ws: "demo-shop", run: LONG_RUN }) } },
              { label: "Started", value: { kind: "time", iso: DEMO_TIME } },
              { label: "Result", value: { kind: "state", state: "failed" } },
              { label: "Mode", value: { kind: "text", text: "Darius starts it" } },
            ]}
            ids={[
              { label: "Run id", value: LONG_RUN },
              { label: "Skill hash", value: "9f2c4e7a" },
            ]}
          />
        </Case>
      </Spec>

      <Spec title="DefLine" id="def-line">
        <Case label="DefLine: the definition of the words used below it">
          <DefLine terms={["ritual", "workspace", "vigil", "candle", "milestone"]} />
        </Case>
      </Spec>

      <Spec title="BlockHead" id="block-head">
        <Case label="BlockHead: the heading of a list inside a block">
          <BlockHead icon="schedule" label="On schedule" count="9 of 11" order="next due first" />
          <BlockHead icon="workspace" label="Workspaces it runs" count={6} order="worst first" />
          <BlockHead icon="ritual" label="Rituals that need a look" count={3} />
        </Case>
      </Spec>

      <Spec title="RelTime" id="rel-time">
        <Case label="RelTime: a relative time, the exact time on hover">
          <RelTime iso={DEMO_TIME} />
          <RelTime iso={DEMO_TIME} age />
          <RelTime iso={null} />
        </Case>
      </Spec>
    </div>
  );
}
