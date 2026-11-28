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
import { EntityLink, type EntityKind } from "../components/atoms/entity-link.tsx";
import { RelTime } from "../components/atoms/rel-time.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { Term } from "../components/atoms/term.tsx";
import { Icon } from "../components/icon.tsx";
import { Section } from "../components/ui.tsx";
import { GLYPHS, type GlyphName } from "../lib/glyphs.ts";
import { needItems } from "../lib/look.ts";
import { href } from "../lib/paths.ts";
import { STATE_MARKS, type StateKey } from "../lib/state-marks.ts";
import { MACHINE_PAGE_TERMS, TERMS } from "../lib/terms.ts";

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
];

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
            {MACHINE_PAGE_TERMS.map((key) => (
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
        <Case label="A workspace with an icon of its own, and without a link">
          <EntityLink kind="workspace" name="demo-shop" to={href({ to: "overview", ws: "demo-shop" })} workspaceIcon={{ kind: "emoji", text: "🛒" }} />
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
              state="late"
              lead="Late"
              rows={[{ id: "kit-late", subject: subject("Daily integrity cycle", "demo-shop"), action: { text: "Open ritual", to: href({ to: "ritual", ws: "demo-shop", slug: "nightly" }) }, children: <>Due <RelTime iso={DEMO_TIME} />; its last run completed <RelTime iso={DEMO_TIME} />.</> }]}
            />
            <Attention state="failed" lead="Sandbox check failed" rows={[{ id: "kit-machine", children: <>Its last sandbox check failed. Run <code>darius box check</code>.</> }]} />
          </ul>
        </Case>
      </Spec>

      <Spec title="CountStrip" id="count-strip">
        <Case label="CountStrip: the parts of the need-you count, 5 in all">
          <CountStrip items={strip} />
        </Case>
      </Spec>

      <Spec title="DefLine" id="def-line">
        <Case label="DefLine: the definition of the words used below it">
          <DefLine terms={["ritual", "workspace", "vigil", "candle"]} />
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
