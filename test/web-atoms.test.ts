/**
 * The UI atoms (0.144.0): one icon table, an icon for every noun and every
 * state, the singular and the plural of a term, the parts of the need-you
 * count that sum to the badge, and the kit page that shows every atom. The
 * logic is pure (web/app/lib); the kit page is drawn by the committed build
 * with the demo data.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-web-atoms-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");

import type { WebHandler } from "../src/web/api.ts";

const { GLYPHS, GLYPH_GRID } = await import("../web/app/lib/glyphs.ts");
const { TERMS, termPhrase, termCount, MACHINE_PAGE_TERMS } = await import("../web/app/lib/terms.ts");
const { STATE_MARKS, badgeMark, badgeText, backupState, candleState, healthState, machineState, milestoneState, resultState, stateLabel } = await import("../web/app/lib/state-marks.ts");
const { activeParts, assertPartsTotal, headlineWords, moreText, partsTotal } = await import("../web/app/lib/headline.ts");
const { assertCountTotal } = await import("../web/app/lib/look.ts");
const { HEALTHS } = await import("../web/app/lib/fleet.ts");
const { needItems, countTotal } = await import("../web/app/lib/look.ts");
const { statePart, termPart, sentenceText } = await import("../web/app/lib/sentence.ts");

test("the glyph table: one table, no name twice, no shape twice, every stroke on the 16 grid", () => {
  const source = readFileSync(new URL("../web/app/lib/glyphs.ts", import.meta.url), "utf8");
  const declared = [...source.matchAll(/^ {2}([a-z]+): \[/gmu)].map((match) => match[1]);
  assert.deepEqual(declared.toSorted(), Object.keys(GLYPHS).toSorted(), "every name of the table is declared once in the source");
  assert.equal(new Set(declared).size, declared.length, "no glyph name is declared twice");
  const strokes = Object.entries(GLYPHS).map(([name, paths]) => [name, paths.join("|")] as const);
  for (const [name, drawn] of strokes) assert.equal(strokes.filter((other) => other[1] === drawn).length, 1, `${name} is drawn differently from every other glyph`);
  assert.equal(GLYPH_GRID, 16);
  for (const [name, paths] of Object.entries(GLYPHS)) {
    for (const path of paths) {
      assert.match(path, /^M/u, `${name}: a stroke starts with a move`);
      for (const number of path.match(/-?\d+(?:\.\d+)?/gu) ?? []) assert.ok(Math.abs(Number(number)) <= GLYPH_GRID, `${name}: ${number} is on the grid`);
    }
  }
  for (const name of ["waits", "late", "failed", "ok", "schedule", "stuck", "unreadable", "candle", "finding", "run", "machine", "workspace", "ritual", "vigil", "manual", "milestone"]) assert.ok(name in GLYPHS, `the table has ${name}`);
});

test("terms: every noun has an icon of the table; the singular and the plural follow the count", () => {
  for (const [key, term] of Object.entries(TERMS)) assert.ok(term.icon in GLYPHS, `${key} has the icon ${term.icon}`);
  for (const key of MACHINE_PAGE_TERMS) assert.ok(key in TERMS, `${key} is a term`);
  assert.equal(TERMS.milestone.icon, "milestone", "the milestone noun has its own glyph");
  assert.equal(termPhrase({ key: "milestone", count: 2 }), "2 milestones");
  assert.equal(termPhrase({ key: "vigil" }), "vigil");
  assert.equal(termPhrase({ key: "vigil", plural: true }), "vigils");
  assert.equal(termPhrase({ key: "vigil", count: 1 }), "1 vigil");
  assert.equal(termPhrase({ key: "vigil", count: 2 }), "2 vigils");
  assert.equal(termPhrase({ key: "vigil", count: 0 }), "0 vigils");
  assert.equal(termPhrase({ key: "copy", count: 1 }), "1 copy");
  assert.equal(termPhrase({ key: "copy", count: 3 }), "3 copies");
  assert.equal(termPhrase({ key: "late", count: 1 }), "1 late", "late has one form");
  assert.equal(termPhrase({ key: "vigil", count: 2, state: "flagged" }), "2 flagged vigils");
  assert.equal(termPhrase({ key: "candle", count: 1, state: "lit" }), "1 lit candle");
  assert.equal(termPhrase({ key: "run", count: 2, state: "to answer", after: true }), "2 runs to answer");
  assert.equal(termPhrase({ key: "run", count: 1, state: "to answer", after: true }), "1 run to answer");
  assert.equal(termPhrase({ key: "ritual", state: "failed" }), "failed ritual");
  for (const key of MACHINE_PAGE_TERMS) assert.equal(termPhrase({ key, count: 11 }), termCount(key, 11), "the phrase agrees with termCount");
});

test("state marks: every state has an icon of the table, a tone and a word, and no two states share a shape", () => {
  const icons = Object.values(STATE_MARKS).map((mark) => mark.icon);
  for (const [key, mark] of Object.entries(STATE_MARKS)) {
    assert.ok(mark.icon in GLYPHS, `${key} has the icon ${mark.icon}`);
    assert.ok(mark.word.length > 0, `${key} has a word`);
  }
  assert.equal(new Set(icons).size, icons.length, "the icons are distinct, so grayscale tells the states apart");
  for (const key of ["waits", "late", "failed", "ok", "schedule", "running", "online", "offline"]) assert.ok(key in STATE_MARKS, `the state ${key} exists`);
  assert.equal(stateLabel("waits"), "Waits for your answer");
  assert.equal(stateLabel("schedule"), "On schedule");
  assert.equal(stateLabel("ok"), "OK");
});

test("state marks: every health, every machine state and every tone has a mark", () => {
  const healthIcons = HEALTHS.map((health: Parameters<typeof healthState>[0]) => STATE_MARKS[healthState(health)].icon);
  assert.equal(new Set(healthIcons).size, HEALTHS.length, "the five health words have five shapes");
  assert.equal(machineState("self"), "online");
  assert.equal(machineState("online"), "online");
  assert.equal(machineState("unreachable"), "offline");
  assert.equal(machineState("offline"), "offline");
  assert.equal(machineState("checking"), "checking");
  assert.equal(machineState(null), "quiet");
  for (const tone of ["ok", "wait", "bad", "run", "idle", "late", "gold"] as const) assert.ok(badgeMark({ tone, label: "x" }).state in STATE_MARKS, tone);
  assert.deepEqual(badgeMark({ tone: "wait", label: "Waits for your answer" }), { state: "waits", label: "Waits for your answer", tone: "wait" });
});

test("the parts of a count strip sum to the badge of Places, whichever parts there are", () => {
  const kinds = ["answer", "failed", "stuck", "vigil", "candle", "unreadable"] as const;
  for (let mask = 1; mask < 2 ** kinds.length; mask += 1) {
    const parts = kinds.flatMap((kind, index) => (mask & (1 << index) ? [{ kind, count: index + 1 }] : []));
    const strip = needItems(parts, "w");
    assert.equal(strip.length, parts.length, "one item per part");
    assert.equal(countTotal(strip), parts.reduce((sum, part) => sum + part.count, 0), `mask ${String(mask)}`);
    for (const item of strip) assert.ok(item.text.startsWith(String(item.count)), `${item.text} starts with its count`);
    for (const item of strip) assert.ok(item.term === null || item.term in TERMS, `${item.text} names a term`);
  }
});

test("sentence parts: a term and a state read as their words", () => {
  const parts = [statePart("online", "Both machines are online."), termPart("workspace", "2 workspaces"), termPart("ritual", "3 rituals need a look", { to: "host", page: "machines" })];
  assert.equal(sentenceText(parts, (iso: string) => iso), "Both machines are online.2 workspaces3 rituals need a look");
  assert.deepEqual(parts[2], { kind: "term", term: "ritual", text: "3 rituals need a look", to: { to: "host", page: "machines" } });
});

test("state marks (0.145.0): every new state has its own icon, and the maps of results, candles, backups and milestones reach them", () => {
  const added = ["due-today", "next-due", "stale", "reopened", "reported-again", "checks-open", "checks-done", "open", "attention", "lit", "answered", "accepted", "out", "in-progress", "not-started", "off", "silent"] as const;
  const icons = Object.values(STATE_MARKS).map((mark) => mark.icon);
  for (const key of added) {
    assert.ok(key in STATE_MARKS, `the state ${key} exists`);
    const icon = STATE_MARKS[key].icon;
    assert.equal(icons.filter((other) => other === icon).length, 1, `${key} has an icon no other state has`);
  }
  assert.equal(resultState("ok"), "ok");
  assert.equal(resultState("attention"), "attention");
  assert.equal(resultState("failed"), "failed");
  assert.deepEqual((["lit", "answered", "accepted", "out"] as const).map(candleState), ["lit", "answered", "accepted", "out"]);
  assert.deepEqual((["ok", "stale", "failed", "off", "silent"] as const).map(backupState), ["ok", "stale", "failed", "off", "silent"]);
  assert.deepEqual((["progress", "notstarted", "complete", "closed"] as const).map(milestoneState), ["in-progress", "not-started", "ok", "quiet"]);
});

test("the badge variant: the number and what it counts, nothing for zero", () => {
  assert.equal(badgeText(3, "lit"), "3 lit");
  assert.equal(badgeText(1, "open findings"), "1 open findings");
  assert.equal(badgeText(0, "lit"), null);
  assert.equal(stateLabel("lit"), "Lit");
});

test("a headline sums to its total, problems first, and says only what counts", () => {
  const to = { to: "overview", ws: null } as const;
  const parts = [
    { count: 2, term: "run", state: "to answer", after: true, to },
    { count: 0, term: "candle", state: "lit", to },
    { count: 1, term: "vigil", state: "flagged", to },
  ] as const;
  assert.equal(partsTotal(parts), 3);
  assert.equal(activeParts(parts).length, 2, "a part of zero is not said");
  assert.equal(headlineWords(parts), "2 runs to answer and 1 flagged vigil");
  assert.doesNotThrow(() => assertPartsTotal(parts, 3));
  assert.throws(() => assertPartsTotal(parts, 4), /add up to 3.*not to the total 4/u, "two numbers for one question throw");
  assert.equal(headlineWords([]), "");
});

test("a count strip asserts that its parts sum to the total", () => {
  const strip = needItems([{ kind: "answer", count: 2 }, { kind: "vigil", count: 2 }, { kind: "candle", count: 1 }], "w");
  assert.doesNotThrow(() => assertCountTotal(strip, 5));
  assert.throws(() => assertCountTotal(strip, 4), /add up to 5.*not to the total 4/u);
});

test("MoreLink says how many are not shown, with the singular and the plural", () => {
  assert.equal(moreText(5, 12, "vigil"), "and 7 more vigils");
  assert.equal(moreText(5, 6, "vigil"), "and 1 more vigil");
  assert.equal(moreText(5, 5, "vigil"), null, "all shown: no link");
  assert.equal(moreText(50, 3, "run"), null);
  assert.equal(moreText(0, 2, "candle"), "and 2 more candles");
});

const built: { default: WebHandler } = await import("../web/build/server/index.js");
const { demoContext } = await import("../web/server/demo.ts");
const { webContext } = await import("../src/web/context.ts");
const context = demoContext(webContext("owner on phone"));

async function page(path: string): Promise<{ status: number; html: string }> {
  const response = await built.default(new Request(`http://darius.test${path}`), context);
  const body = (await response.text()).replaceAll("<!-- -->", "");
  return { status: response.status, html: body.slice(0, body.indexOf("<script")) };
}

test("the kit page shows every atom in every state; it is not in the navigation and Settings, About links to it", async () => {
  const kit = await page("/kit");
  assert.equal(kit.status, 200);
  for (const title of ["Icon", "Term", "StateMark", "ActionButton", "EntityLink", "Attention", "CountStrip", "PageHead", "Headline", "LinkedHeadline", "MoreLink", "StateChip", "EmptyState", "FactsTable", "DefLine", "BlockHead", "RelTime"]) assert.ok(kit.html.includes(`>${title}</h2>`) || kit.html.includes(`${title}</h2>`), `the kit has ${title}`);
  for (const name of Object.keys(GLYPHS)) assert.ok(kit.html.includes(`<span>${name}</span>`), `the kit draws the glyph ${name}`);
  for (const mark of Object.values(STATE_MARKS)) assert.ok(kit.html.includes(`<span class="state-mark-word">${mark.word.charAt(0).toUpperCase()}${mark.word.slice(1)}</span>`), `the kit shows the state ${mark.word}`);
  assert.match(kit.html, /class="term term-vigil term-link"[^>]*>.*?<span class="term-text">2 flagged vigils<\/span>/su, "a term with a count, a state and a link");
  assert.match(kit.html, /<ul class="nl-list"><li id="kit-waits" class="att tone-wait">/u, "an Attention item");
  assert.match(kit.html, /class="more-link"><a [^>]*>and 7 more vigils<\/a>/u, "MoreLink says what is not shown");
  assert.ok(kit.html.includes(">and 1 more vigil</a>"), "a list with one item not shown still links");
  assert.match(kit.html, /This run waits for <a [^>]*href="\/w\/demo-shop\/runs\/7F3K#needs"[^>]*>your answer<\/a> to 2 questions\./u, "a detail headline links the phrase that names a block, by the hash of the page");
  assert.match(kit.html, /<div class="page-title-row"><h1 class="page-title has-title-icon">.*?demo-shop<\/h1><span class="state-mark tone-wait">/su, "a page head with its own icon and a mark after the title");
  assert.match(kit.html, /class="state-mark tone-wait state-mark-badge"[^>]*title="3 due today or late"/u, "the badge variant of StateMark");
  assert.ok(!kit.html.includes('title="0 lit"'), "a badge of zero draws nothing");
  assert.match(kit.html, /class="fl-headline headline">.*?2 runs to answer.*?2 flagged vigils.*?1 lit candle.*?need you\./su, "a Headline sums the parts and says them in a sentence");
  assert.match(kit.html, /class="empty-state-command"><code>darius link<\/code>/u, "EmptyState shows its command");
  assert.match(kit.html, /<a [^>]*title="01JD3ZQ8M4T7N2X9V5W6Y1K3F7"[^>]*>W6Y1K3F7<\/a>/u, "a run entity shows its short id and the full id on hover");
  assert.match(kit.html, /<details class="att-foot"/u, "Attention folds a form under a row");
  assert.match(kit.html, /<summary>Ids<\/summary>/u, "FactsTable folds the raw ids");
  const places = kit.html.slice(kit.html.indexOf('<nav aria-label="Places"'), kit.html.indexOf("</nav>", kit.html.indexOf('<nav aria-label="Places"')));
  assert.ok(places.length > 0 && !places.includes('href="/kit"'), "the kit is not in Places");
  const about = await page("/settings/about");
  assert.match(about.html, /<a class="st-value st-value-link" href="\/kit"[^>]*>UI kit<\/a>/u, "About links to the kit");
});
