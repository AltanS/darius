# UI atoms

A page of the web app shows a ritual, a vigil, a candle, a finding, a run, a machine or a
workspace through the atoms in `web/app/components/atoms`. A page does not draw them by hand. The
kit at `/kit` (Settings, About, "UI kit") shows every atom in every state, in the theme of the app.
Run it first when you build a page.

One icon table holds every stroke: `web/app/lib/glyphs.ts`. `Icon` draws it (16 grid, round
strokes). `KindIcon` and `NavIcon` are thin wrappers over `Icon`. Each noun in
`web/app/lib/terms.ts` names its icon there; each state in `web/app/lib/state-marks.ts` names its
icon, its tone and its word. A page never picks an icon for a noun or a state. A state has its own
shape, so two states never differ by colour alone.

| Atom | What it shows | Where it is used |
|---|---|---|
| `Term` | A noun with its icon and an optional count, state and link: "[eye] 2 flagged vigils". The singular or plural follows the count. The nouns are machine, workspace, ritual, djinn, run, vigil, candle, finding, milestone, copy, sandbox check, late, question, spec, profile, harness, key and follow-up. | The Machines headline, the machine sentence, the Why cell, the reasons of the Workspaces table, the "What do these words mean?" list, the `Headline` links, the kit |
| `StateMark` | A state as an icon and a word, one tone per state; `size="dot"` is the small pip; `size="badge"` with `count` is the shape and the number of a tab or a row of Places (it replaced `TabBadge`; a count of zero draws nothing). Each state has its own shape, so `lib/state-marks.ts` lists the states of runs, rituals, machines, health, due dates (`due-today`, `next-due`, `stale`), findings (`open`, `reopened`, `reported-again`), vigils (`flagged`: a diamond, apart from `failed`, a triangle), results (`attention`), candles (`lit`, `answered`, `accepted`, `out`), milestones (`in-progress`, `not-started`, `checks-open`, `checks-done`), backups (`stale`, `off`, `silent`) and `off`. | The count badges of Places and the tab bar, Machines and machine pages (machine state, Needs a look, last run, backups, running now), the health of the Workspaces table, the workspace title, the dots of Places, the Needs you cards of the Overview, the State column of the run lists, the kit |
| `ActionButton` | The small gold bordered button that is the next step of an item: "Answer", "Open run". | Needs a look (inside `Attention`), Running now on a machine page, the kit |
| `Attention` | One item that needs a look: the state, the subject, one sentence, the button. The `action` is a link (text and place) or a node of the page (a "Check now" button); a row may carry a `foot`, a form folded under it and closed until asked for. Stacks on a phone. | Needs a look on Machines, on a machine page, on Workspaces, on Rituals and on Vigils; Needs you on the Overview and on the page of a workspace; the Needs you, Decide and Why flagged blocks of a run, a ritual, a candle and a vigil; the kit |
| `EntityLink` | The name of a ritual, workspace, machine, run, vigil, candle or milestone with its noun icon, as a link. A workspace keeps its own icon when it has one. A run shows its short id, the full id on hover. | The machine name, Needs a look subjects, the workspace and ritual columns of the tables, the copies line, Running now, the kit |
| `CountStrip` | A row of terms that counts one thing and sums to its badge: "[bubble] 2 runs to answer [eye] 2 flagged vigils [flame] 1 lit candle". With `total` the parts must add up to it; a sum that differs throws in development and in the tests, never in a production render. | The Why cell of the workspace tables, the kit |
| `DefLine` | The definition of the words used below it, each with its noun icon. | The Machines headline, a machine page head, the tables that use vigil, candle or finding, the kit |
| `BlockHead` | The heading of a list inside a block: icon, label, count, order. | Workspaces it runs, On schedule, Needs a look groups, Copies, the kit |
| `RelTime` | A relative time with the exact time on hover. It is the `Time` of `ui.tsx`. | Facts of a machine, backups, versions, Running now, the list tables (`When`), the kit |
| `PageHead` | The head of a page that lists things: the title with its noun icon, the scope ("All workspaces" or the workspace), the `Headline` and the `DefLine` of the words below. `icon` is a glyph name, or a node of the page that wins over the noun's icon (the own icon of a workspace); `after` is a node after the title, outside the heading (the health mark of a workspace). `as="h2"` makes the title an h2, for a tab of Settings that sits under the h1 "Settings". It replaced `SectionPageHead`, the hand-built `page-head` and the `ms-head`. | Every section page (Vigils, Rituals, Findings, Candles, Runs, Activity, Milestones), the workspace Overview and the Overview, Settings, Keys, the kit |
| `Headline` | The one sentence under a title that counts what needs a look, problems first: "2 runs to answer, 2 flagged vigils and 1 lit candle need you. Everything else is quiet." Each count links to its block, in the body colour with an underline, and draws no icon. A count of zero is left out. With `total` the parts must add up to it (the badge, the Needs you count). | `PageHead` of every page, the kit |
| `LinkedHeadline` | The one sentence under the title of a detail page (run, ritual, vigil, candle). The phrase that names a block of the same page links to it, by the `hash` of the page target, in the body colour with an underline; no link where the page has no such block. The words and the phrases are pure functions in `lib/detail-marks.ts`. | The head of the run, ritual, vigil and candle pages, the kit |
| `MoreLink` | The end of a capped list: "and 3 more vigils", a link to the full list. It draws nothing when the list shows everything. The caps are 5 on an overview and 50 on a list page. | Every list that shows only some of its items, the kit |
| `StateChip` | A filter chip with a state mark inside, lit when it is the filter that is on. | The state filters of Runs, Findings and Candles, the kit |
| `EmptyState` | What a list or a page says when it is empty: the noun icon, one sentence, and a command or a button as the next step. | Every empty list and the route error page, the kit |
| `FactsTable` | The facts of one item as label and value, where a value is an `EntityLink`, a `RelTime`, a `StateMark` or text; raw ids are folded under "Ids". | The rail of a run and of a candle, "Why flagged" of a vigil, the schedule of a ritual, the kit |

`Row` (`components/row.tsx`) takes `state: StateKey` (with `stateLabel` for words such as "3 days late") and draws a `StateMark`. The old `badge` prop, `StateWord`, `Status`, `KindWord` and `TabBadge` are gone: a state is a `StateMark`, a badge is `<StateMark size="badge" count label />`.

One number for one thing: the open findings of the Findings badge of Places and of the calm line of an Overview both come from `openFindings` in `lib/home.ts`. The count of a Needs you headline and the badge of Places both come from `needCounts` of `lib/inbox.ts`, which counts the items of the server inbox (0.154.0), and `Headline` with `total` throws in tests when the parts differ.

Add a new atom here and to the kit in the same change.
