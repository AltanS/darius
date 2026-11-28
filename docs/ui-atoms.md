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
| `Term` | A noun with its icon and an optional count, state and link: "[eye] 2 flagged vigils". The singular or plural follows the count. | The Machines headline, the machine sentence, the Why cell, the reasons of the Workspaces table, the "What do these words mean?" list, the kit |
| `StateMark` | A state as an icon and a word, one tone per state; `size="dot"` is the small pip. | Machines and machine pages (machine state, Needs a look, last run, backups, running now), the health of the Workspaces table, the workspace title, the dots of Places, the Needs you cards of the Overview, the State column of the run lists, the kit |
| `ActionButton` | The small gold bordered button that is the next step of an item: "Answer", "Open run". | Needs a look (inside `Attention`), Running now on a machine page, the kit |
| `Attention` | One item that needs a look: the state, the subject, one sentence, the button. Stacks on a phone. | Needs a look on Machines and on a machine page, the kit |
| `EntityLink` | The name of a ritual, workspace, machine, run, vigil or candle with its noun icon, as a link. A workspace keeps its own icon when it has one. | The machine name, Needs a look subjects, the workspace and ritual columns of the tables, the copies line, Running now, the kit |
| `CountStrip` | A row of terms that counts one thing and sums to its badge: "[bubble] 2 runs to answer [eye] 2 flagged vigils [flame] 1 lit candle". | The Why cell of the workspace tables, the kit |
| `DefLine` | The definition of the words used below it, each with its noun icon. | The Machines headline, a machine page head, the tables that use vigil, candle or finding, the kit |
| `BlockHead` | The heading of a list inside a block: icon, label, count, order. | Workspaces it runs, On schedule, Needs a look groups, Copies, the kit |
| `RelTime` | A relative time with the exact time on hover. It is the `Time` of `ui.tsx`. | Facts of a machine, backups, versions, Running now, the list tables (`When`), the kit |

Add a new atom here and to the kit in the same change.
