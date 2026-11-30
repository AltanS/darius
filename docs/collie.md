# darius in Collie

Collie is a phone app that shows terminals and durable agents. Since 0.149.0 darius is a durable agent of Collie: it shows each unattended run on the phone as one conversation, with chat items. Without question cards it is **read only**: nothing is asked or answered from the phone, and no text goes from the phone to a run.

Since 0.152.0 a held run can also show a **question card** (see "Question cards" below). Cards are off by default, behind a second switch. An answer on a card is saved as a web app answer is, and the run starts again.

Since 0.155.0 you can also **talk to a djinn** from the phone: start an order and send it your next text, turn by turn (see "Orders" below). Orders are off by default, behind a third switch, and they need question cards.

darius implements the durable agent SDK of Collie, `@colliepwa/durable-sdk`, version 0.3.0 (MIT). The SDK and the wire it speaks are marked experimental by Collie. See "Limits" below.

## What the phone shows

One SDK workspace, `darius`. In it:

- **A tab per project** that has runs on this host. Its title is `djinn <project>`, with a leading `workspace-` left out.
- **A pane per run**, the run id as its id, the ritual's title as its title (the slug when there is no title). `harness` is `darius` and `cwd` is the run's work dir. Only runs that **this host started** have a pane here. The host that started a run shows it.

A pane follows the run:

| The run is | State | What else the phone shows |
|---|---|---|
| running | `working` | The subtitle says the login and the model, such as `plan login, sonnet` or `key 0123456789ab, sonnet`. |
| held | `waiting` | The badge `held` and a notice with the questions, numbered as `darius run answer` numbers them, and the sentence "Answer in darius: darius run answer, or the web app." With question cards active, also one card (below). |
| failed | `idle` | The badge `failed` and a notice with the failure reason. The pane stays until the run is acknowledged (`darius run ack`), a newer run of the same ritual started, or 48 hours passed. |
| complete | `idle` | The subtitle is the result line, and one markdown item holds the result line and the findings. The pane closes 60 seconds after the end. |

After a restart of the web service the panes of all these runs are shown again before the agent says it is ready.

### Chat items

The items come from the run's Claude transcript, its gate log and, at the end, its result.

- Each assistant text block is one `reply` item.
- Each tool call is **one** `tool` item (`kind: other`, the tool's name, and a summary). Its status is `running`, then `done` or `failed` when the result arrives, or `denied` when the run's gate denied the call. Only the `is_error` flag of a tool result is read. **No tool output is ever sent.**
- A denial the agent cannot match to a call (the gate log has no call id) is one `notice` item after 10 seconds.
- The end is one `markdown` item.

Item ids come from the transcript's own ids (the entry's uuid, the tool call's id), so they are the same after a restart and a rebuilt pane replaces its items in place. Nothing is streamed in parts.

**The summary of a tool call is built from these input fields only, and no others:** `command`, `file_path`, `path`, `notebook_path`, `pattern`, `glob`, `url`, `query`, `skill`, `subagent_type` and `description`. A `command` stands alone, and of a command the first line only is sent, with ` …` after it when more lines followed (a heredoc such as `cat > .env <<EOF` is file content inside a command, and it stays on the host). Otherwise each of these fields that is present is one `name: value` pair. Any other field is never read: a Write's `content`, an Edit's `old_string` and `new_string`, a Task's `prompt` and every field of a tool darius does not know stay on the host. A tool with none of these fields shows its name only. The summary is cleaned, masked and then clipped to 300 characters. The viewer of a run (`darius run watch`) prints the same summary, clipped to 160 characters, because its screen is relayed to the phone as well.

### History

Collie can also list the runs this host started in the last 14 days, newest first, and open any of them. A row's item count is the number the agent wrote into the run dir (`collie.json`) when it finished showing the run; the list opens no transcript, and a run without that note says 1 when it has a result and 0 when it has none. The items of a run are rebuilt from its transcript when the file still exists (read in steps of at most 2 MiB, with the web service free to work between steps), and from the ledger (the result as one markdown item) when it does not. A run older than 14 days is not served.

## Switch it on

The agent is **off by default**. The switch is a `collie.agent` line in the `_global` ledger, so it syncs. It is for one host, or for all hosts.

```
darius collie status [--json]
darius collie on [--all-hosts]
darius collie off [--all-hosts]
darius collie unset [--all-hosts]
```

A host's own setting wins over the default for all hosts. With nothing set the agent is off. `on`, `off` and `unset` are for a person: they refuse inside a run, and the run gate denies the line.

The agent lives in the web service (`darius serve`, the `darius-web.service` unit). The service reads the switch at start and every 60 seconds, so `darius collie on` takes effect without a restart. It opens the private socket

```
$XDG_RUNTIME_DIR/darius-collie/agent.sock
```

and shows the runs. The SDK is loaded only when the switch is on (the web service imports it then, also when you turn the switch on later); `darius --version` and every other command never load it. If it cannot open the socket (a folder with the wrong mode, a path that is too long, an SDK error), it writes one line to the journal and the web app works as before. `darius collie status` and `darius doctor` say whether the web service serves the socket by asking it (the wire's `hello`), and add the web service's reason from a note in the runtime dir only while the process that wrote it lives.

`darius collie status` prints: on or off and where that comes from, the socket path, whether the web service of this host serves it (the wire's `hello` over the socket, 2 seconds), how many panes are open, and the attach command.

## Attach it to Collie (your step)

Collie must know the socket. You run this once, yourself:

```
collie durable attach darius --socket $XDG_RUNTIME_DIR/darius-collie/agent.sock --restart
```

`darius collie status` prints the command with the real path. **darius never runs `collie durable attach` itself.** Attaching changes your Collie, so it stays your decision.

## What stays read only

Without question cards darius declares one capability to Collie, `history`. The SDK then answers every act the phone can send without effect: send, stop, a button, rename, close and reopen answer 409 (`not-supported`); an answer finds no question (darius raises none) and gets 200 `too-late`, which takes nothing; starting something gets 404 (there is no starter). No ledger line is written by any of them. A held run is answered in darius, as before: `darius run answer` or the web app.

With question cards active darius declares `history` and `asks`, and nothing else. Every other act stays as above. There are no starters and no hooks, and there are no cards for candles, for starting a run, for sending text, or for closing a pane.

With orders active darius declares `history`, `asks`, `send` and `starters`, and nothing else. Only an order pane or a draft takes text; a run pane still answers a send with 409 `not-supported`. Stop, buttons, rename, close and reopen stay as above.

## Question cards (0.152.0)

### What shows

A held run shows **one card for its current hold**, beside the held notice:

- **One question:** a text card. Its title is `<ritual title>: 1 question`.
- **Two to six questions:** a form with one required text field per question, labelled `Question N`, with the number that `darius run answer` uses. The title is `<ritual title>: N questions`.
- **More than six questions,** or a question with no text left after cleaning: no card. The held notice of 0.149.0 stays, and you answer in darius.

The card's text holds every question, numbered, each cleaned, masked and clipped so that all of them fit the SDK's limit of 2 KiB. The full questions also stay in the notice. Each answer may have up to 500 characters. The phone's notification says `<ritual title> waits for you` and the first question.

When you answer, darius makes each answer plain (every run of blanks or line breaks becomes one blank, control characters go, the ends are trimmed). An answer that is then empty or longer than 500 characters is not used: the pane says "The answer was not usable. Answer again." and a new card shows. A usable answer takes **the same path as the web app's answer button**: darius writes the `run.answered` lines with `who` `collie:phone`, starts `darius run resume` and waits up to 2.5 seconds for it. Then one notice says what happened:

- "Answer saved. The run continues."
- "Answer saved. The run starts again soon." (the resume has not said it started yet)
- "Answer saved. The resume was refused: <reason>." (the answers stay saved; answer again in darius or the web app to retry)
- "The run was already answered elsewhere." (nothing is written)

A card closes when the hold is answered elsewhere (the web app, `darius run answer`) or the run is no longer held: Collie then shows it as decided in the program. After a restart of the web service, the cards of all runs that are still held and unanswered are raised again, with the same ids, before the agent says it is ready.

### The two switches

Cards need **both** switches on for the host:

1. The agent switch: `darius collie on` (above).
2. The cards switch, a `collie.cards` line in the `_global` ledger, off by default:

```
darius collie cards on --unit <name> [--unit <name>...] [--no-own-push] [--all-hosts]
darius collie cards off [--all-hosts]
darius collie cards unset [--all-hosts]
```

`--unit` names a systemd unit whose processes may answer a card: the unit of your Collie service. At least one is needed, at most eight. A host's own setting wins over the default for all hosts, and with nothing set the cards are off. These verbs are for a person: they refuse inside a run, and the run gate denies the line.

`--no-own-push` stops darius's own push notice for a held run on this host while the cards are active, so you get one notice (Collie's) and not two. By default darius keeps its own push. darius leaves its push out only when the cards switch says so, the agent is on, a unit is named, the web service's note says the cards are active, and **that hold really gets a card**: darius asks the same card builder per `run.held` line. A hold with more than six questions, an empty question or a text that does not fit gets darius's push. So does a hold whose cards reached the raise cap (six cards for one hold): the agent notes it in the run dir (`collie-cards.json`), and the push goes out at the next flush. In any doubt the push goes out.

The SDK does not tell darius whether a Collie client is attached or has read the socket lately. darius cannot check that a card reaches a phone. **Use `--no-own-push` only after a card has arrived on your phone.**

Cards are active only when, in addition, the SDK took the caller rule at start. That needs Bun on Linux. On Node, or when the SDK refuses the rule, the agent runs read only as in 0.149.0, and `darius collie status` says why. The web service reads both switches every 60 seconds; a change that changes the capabilities or the rule closes the socket and opens it again.

`darius collie status` prints one line `question cards: ...` with the setting, the units, the push, and either `active` or why the cards are not active (the agent is off, the cards switch is off or names no unit, the web service does not serve the socket, the SDK refused the rule, or the web service has not read the switch yet). `--json` has the same facts under `cards`.

### Find the unit name of your Collie service

The rule compares the caller's systemd unit with the names you gave, letter by letter. To find the name, look at the unit the Collie service runs in:

```
systemctl --user list-units --type=service | grep -i collie
cat /proc/<pid of the Collie service>/cgroup
```

The last segment of the cgroup path is the name to give, for example `collie.service`. The path must be `/user.slice/user-<uid>.slice/user@<uid>.service/` with only `.slice` folders between it and the unit, such as `app.slice/collie.service`; a Collie in another place (a system unit, a login session, your terminal's scope) cannot answer. A Collie that you start by hand from a terminal runs in your terminal's scope: run it as a user service to use cards.

## Orders (0.155.0)

An order is a job for a djinn: a branch, a git worktree, your texts and its runs (see "Orders" in [concept.md](concept.md)). With orders active, the phone shows them and you can talk to the djinn.

### What shows

In the tab `djinn <project>`, beside the run panes (which stay as they are):

- **One order pane per open order** of a project whose order ritual has its home on this host (pinned there, or its checkout is linked there), created in the last 7 days. Its title is `order: <title>`, its `cwd` the worktree, and Collie's history id is the order id.
- **Its items:** each of your texts as your own line, each ended run as one markdown item (the result line, then the findings, clipped as on a run pane), and a short notice with the reason for a failed run.
- **Its state:**

| The order is | State | What else the phone shows |
|---|---|---|
| queued | `working` | The subtitle `queued`. |
| running | `working` | The subtitle says the login and the model. |
| held | `waiting` | The badge `held`. The card for the hold stays on the run pane. |
| idle | `idle` | The subtitle `<n> commits on <branch>`. The djinn waits for your next text. |
| failed | `idle` | The badge `failed`, and the subtitle with the commits. |
| closed | | The pane goes at the next look for new orders (at most 10 seconds). |

The agent reads the orders from the web service's ledger cache, in its existing ticks. After a restart the order panes are shown again before the agent says it is ready.

### Talk to the djinn

- **Next text.** Type into an order pane while it is `idle` or `failed`. darius takes the text as `darius order continue` does, with `who` `collie:phone` and the phone's request id as the key, so a repeat of the same request starts nothing twice. While the order works or waits, the pane takes no text: the send is refused with a sentence that says why.
- **New order.** Each project with an `[orders]` table whose order ritual has its home on this host has one starter, `New order: <project>`. It opens a draft pane with one notice: "Type the task for the djinn of <project>. darius starts it at once in a new worktree." Your first text there starts the order, as `darius order add` does, and the draft becomes that order's pane. A draft that gets no text in 60 minutes closes. Drafts are not shown again after a restart.
- **Refusals.** When darius refuses the text (the per-day limit, a paused ritual, the wrong host), the pane shows the reason as a notice. A draft stays a draft.
- darius passes the text on in the background, as it makes a worktree. The pane says `sending` until then; the agent never waits for it.

### The third switch

```
darius collie orders on [--target <host>]
darius collie orders off [--target <host>]
darius collie orders unset [--target <host>]
```

A `collie.orders` line in the `_global` ledger, off by default. Without `--target` it changes this host; `--target` names a host, or `*` for all hosts. A host's own setting wins over the one for all hosts. `on` refuses unless question cards are on for that target with at least one unit. These verbs are for a person: they refuse inside a run, and the run gate denies the line.

Orders are active only when the Collie agent and the question cards are active (the caller rule taken, on Bun on Linux), and the orders switch is on. Otherwise the agent declares exactly the caps of cards only, or of read only, and `darius collie status` prints one line `orders: ...` with the setting and why they are not active. `--json` has the same facts under `orders`.

## Security

- **The socket is private.** The SDK makes the folder with mode 0700 and the socket with mode 0600, and refuses a folder that exists with another mode. Any process of your user can read it; the wire carries no token.
- **A boxed run cannot reach it.** The box (bubblewrap) gives a run an empty tmpfs over `$XDG_RUNTIME_DIR`, so the folder does not exist inside it. `darius box check` has a step `collie-socket` that proves this: it listens on a throwaway socket in the runtime dir, tries it and the agent's own path from inside the box, and passes when neither connects. When it could make no throwaway socket and the agent has none, the step is a skip, not a pass. A ritual with `sandbox = "off"` runs as you, not in the box, and could connect to the socket, as it can read the transcripts on disk. The socket serves only what is already readable by that user, and it takes no act.
- **Text is cleaned and masked.** Every text, titles included, goes through three steps before it reaches the SDK: control characters are removed (a forged escape sequence in a model's text cannot do anything), obvious secrets are masked, and only then is the text clipped. The SDK cleans and cuts it once more.
- **No tool output is sent**, and no secret file is read. What the socket serves: the transcript's assistant text blocks, each tool call's name and its allow-listed summary (above), the gate log's reasons for a denial, the run's questions, its failure reason and its result and findings.
- **Without cards the phone changes nothing in darius** (see above).
- **Orders use the cards' caller rule for every act.** A send and a starter pass the same check as an answer: only a process directly in one of the cards' units may act. darius never declares `send` or `starters` under the SDK's default check. A text from the phone goes through the order verbs, with their limits (one active order per workspace, `per_day`), and the djinn runs in the box of the order ritual: it can edit files in its worktree, and it cannot commit, push or touch another branch.
- **With cards, only a process in a named unit may answer.** The SDK refuses an act from darius's own process, from a child of it, and from a caller it cannot place, before it asks darius. For every other caller darius reads `/proc/<pid>/cgroup` itself. It allows the act only when the file is cgroup v2 (one line, `0::<path>`) and the path is exactly `/user.slice/user-<uid>.slice/user@<uid>.service/`, then zero or more segments that end in `.slice`, then one of the names you gave as the last segment. `<uid>` is darius's own uid. A deeper path, a system unit, another user, a fake nesting such as `.../evil.service/collie.service`, a v1 or hybrid file, an unreadable file and no pid are refusals (403 `caller-refused`). Reads, such as the snapshot and history, are not checked.
- **The rule is a heuristic, not a wall.** A process of your user outside the box can get around it in three ways, all checked on a real host:
  1. `systemd-run --user --unit=<name> ...` while the real unit does not run. While it runs, systemd refuses a second unit of that name ("was already loaded"), so this way needs a moment when the Collie service is stopped, or a name that is not running.
  2. Writing its own pid into the unit's `cgroup.procs` (`/sys/fs/cgroup/user.slice/user-<uid>.slice/user@<uid>.service/.../<name>/cgroup.procs`). Your user owns that file, so the write works, and the process is then in the unit.
  3. Being a child of the Collie service, such as a program Collie starts (a trick). It is in the unit by birth.
  So the rule keeps out a careless program, not a hostile one of your user.
- **The box is the wall.** A run in the box does not see `$XDG_RUNTIME_DIR` (above), and it cannot start a process outside the box, so it can neither reach the socket nor place itself in a unit. `darius box check` proves the first part with its `collie-socket` step.
- **A ritual with the sandbox off runs as you.** It can reach the socket and start a process in any unit of your user. Cards do not change that: such a run could already write your ledger. Keep the box on for rituals that read untrusted text.
- **The gate's text rules stop a mistaken run, not a hostile one.** They read the command line (since 0.152.0 also with the shell's expansions made, `${X:-run}`, `$IFS`, `{a,b}`, and with the command and verb words in place), and they deny the paths `darius-collie` and `cgroup.procs`. Outside the box, a hostile run that has an interpreter in `may` (python, node, bash) is held by nothing but `may`. The box is the wall.
- **Two answers at once.** A card and the web app (or two web tabs) can answer the same hold within the same moments; the last answer per question wins, as with two web tabs today.
- **The answer path is the web app's.** A card's answer goes through the same function as `POST /api/run/answer` (`src/runner/answer-held.ts`): the same checks, the same CLI calls, the same resume. A run can no longer answer or resume a hold itself: `darius run answer` and `darius run resume` refuse inside a run, and the run gate denies them (0.152.0).

## Limits

- The wire is **experimental**. Collie may change it. A change touches only `src/collie/` and the vendored folder `vendor/collie-durable-sdk/`, and nothing else in darius imports the SDK.
- darius has no runtime dependency and no install step, so the SDK is **vendored**: the published `dist` of version 0.3.0 that the root, `./bun`, `./node` and `./core` entries need, with its license, a `VERSION` file, an `INTEGRITY` file (the tarball's sha512) and a checksum manifest. `scripts/vendor-collie-sdk.sh <version> [<integrity>]` fetches a version with `npm pack`, checks it against the registry's integrity and, when you give one, against the integrity you expect from another source. It builds the new folder beside the old one, refuses any file path that leaves `dist`, and swaps the folder in with `mv` only when every step passed; a failed run leaves the old folder as it was. The script itself never turns an npm rule off (such as the minimum release age); a person who must do so sets it for that one call.
- The agent needs a runtime dir (`$XDG_RUNTIME_DIR`), which a Linux login session sets. On Node the SDK cannot check who connects to the socket; on Bun on Linux it can. Read only, no act of the caller exists to refuse. Cards need the check, so they need Bun on Linux.
- An open card lives in the web service's memory. A restart raises it again from the ledger. An answer that the phone sent while the service was down is lost, and the card shows again.
- A run is shown only when the transcript is known: a headless run gets `--session-id <uuid>` when this agent is on for its host (or watch is on). A run that started before the switch, or on a surface that has no transcript, shows its state, its questions and its result, but no tool calls.
- The agent reads the ledger from the web service's cache, finds new runs at most every 10 seconds and reads the files of open runs at most every 2 seconds.

## How it relates to watch

[Watch](concept.md) (0.148.0) puts a viewer of a run into an hc terminal, so a herdr core's terminal list shows it. The Collie agent shows the run in Collie instead. They do not depend on each other, and a run can have both. Watch is a bridge for an hc core; when the agent works, switch watch off with `darius watch set off` so a run is not shown twice.
