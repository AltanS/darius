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
const { STATE_MARKS, badgeMark, healthState, machineState, stateLabel } = await import("../web/app/lib/state-marks.ts");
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
  assert.deepEqual([...MACHINE_PAGE_TERMS].toSorted(), Object.keys(TERMS).toSorted());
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
  for (const title of ["Icon", "Term", "StateMark", "ActionButton", "EntityLink", "Attention", "CountStrip", "DefLine", "BlockHead", "RelTime"]) assert.ok(kit.html.includes(`>${title}</h2>`) || kit.html.includes(`${title}</h2>`), `the kit has ${title}`);
  for (const name of Object.keys(GLYPHS)) assert.ok(kit.html.includes(`<span>${name}</span>`), `the kit draws the glyph ${name}`);
  for (const mark of Object.values(STATE_MARKS)) assert.ok(kit.html.includes(`<span class="state-mark-word">${mark.word.charAt(0).toUpperCase()}${mark.word.slice(1)}</span>`), `the kit shows the state ${mark.word}`);
  assert.match(kit.html, /class="term term-vigil term-link"[^>]*>.*?<span class="term-text">2 flagged vigils<\/span>/su, "a term with a count, a state and a link");
  assert.match(kit.html, /<ul class="nl-list"><li id="kit-waits" class="att tone-wait">/u, "an Attention item");
  const places = kit.html.slice(kit.html.indexOf('<nav aria-label="Places"'), kit.html.indexOf("</nav>", kit.html.indexOf('<nav aria-label="Places"')));
  assert.ok(places.length > 0 && !places.includes('href="/kit"'), "the kit is not in Places");
  const about = await page("/settings/about");
  assert.match(about.html, /<a class="st-value st-value-link" href="\/kit"[^>]*>UI kit<\/a>/u, "About links to the kit");
});
