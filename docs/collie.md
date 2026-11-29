# darius in Collie (read only)

Collie is a phone app that shows terminals and durable agents. Since 0.149.0 darius is a durable agent of Collie: it shows each unattended run on the phone as one conversation, with chat items. This release is **read only**. Nothing is asked or answered from the phone, and no text goes from the phone to a run.

darius implements the durable agent SDK of Collie, `@colliepwa/durable-sdk`, version 0.2.0 (MIT). The SDK and the wire it speaks are marked experimental by Collie. See "Limits" below.

## What the phone shows

One SDK workspace, `darius`. In it:

- **A tab per project** that has runs on this host. Its title is `djinn <project>`, with a leading `workspace-` left out.
- **A pane per run**, the run id as its id, the ritual's title as its title (the slug when there is no title). `harness` is `darius` and `cwd` is the run's work dir. Only runs that **this host started** have a pane here. The host that started a run shows it.

A pane follows the run:

| The run is | State | What else the phone shows |
|---|---|---|
| running | `working` | The subtitle says the login and the model, such as `plan login, sonnet` or `key 0123456789ab, sonnet`. |
| held | `waiting` | The badge `held` and a notice with the questions, numbered as `darius run answer` numbers them, and the sentence "Answer in darius: darius run answer, or the web app." |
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

## What is read only in this release

darius declares one capability to Collie, `history`. The SDK then answers every act the phone can send without effect: send, stop, a button, rename, close and reopen answer 409 (`not-supported`); an answer finds no question (darius raises none) and gets 200 `too-late`, which takes nothing; starting something gets 404 (there is no starter). No ledger line is written by any of them. There are no questions, no starters and no hooks. A held run is answered in darius, as before: `darius run answer` or the web app.

## Security

- **The socket is private.** The SDK makes the folder with mode 0700 and the socket with mode 0600, and refuses a folder that exists with another mode. Any process of your user can read it; the wire carries no token.
- **A boxed run cannot reach it.** The box (bubblewrap) gives a run an empty tmpfs over `$XDG_RUNTIME_DIR`, so the folder does not exist inside it. `darius box check` has a step `collie-socket` that proves this: it listens on a throwaway socket in the runtime dir, tries it and the agent's own path from inside the box, and passes when neither connects. When it could make no throwaway socket and the agent has none, the step is a skip, not a pass. A ritual with `sandbox = "off"` runs as you, not in the box, and could connect to the socket, as it can read the transcripts on disk. The socket serves only what is already readable by that user, and it takes no act.
- **Text is cleaned and masked.** Every text, titles included, goes through three steps before it reaches the SDK: control characters are removed (a forged escape sequence in a model's text cannot do anything), obvious secrets are masked, and only then is the text clipped. The SDK cleans and cuts it once more.
- **No tool output is sent**, and no secret file is read. What the socket serves: the transcript's assistant text blocks, each tool call's name and its allow-listed summary (above), the gate log's reasons for a denial, the run's questions, its failure reason and its result and findings.
- **Read only** (see above): the phone changes nothing in darius.

## Limits

- The wire is **experimental**. Collie may change it. A change touches only `src/collie/` and the vendored folder `vendor/collie-durable-sdk/`, and nothing else in darius imports the SDK.
- darius has no runtime dependency and no install step, so the SDK is **vendored**: the published `dist` of version 0.2.0 that the root, `./bun`, `./node` and `./core` entries need, with its license, a `VERSION` file and a checksum manifest. `scripts/vendor-collie-sdk.sh <version>` fetches a version with `npm pack`, checks it against the registry's integrity, and rewrites the folder.
- The agent needs a runtime dir (`$XDG_RUNTIME_DIR`), which a Linux login session sets. On Node the SDK cannot check who connects to the socket; on Bun on Linux it can. darius is read only, so no act of the caller exists to refuse.
- A run is shown only when the transcript is known: a headless run gets `--session-id <uuid>` when this agent is on for its host (or watch is on). A run that started before the switch, or on a surface that has no transcript, shows its state, its questions and its result, but no tool calls.
- The agent reads the ledger from the web service's cache, finds new runs at most every 10 seconds and reads the files of open runs at most every 2 seconds.

## How it relates to watch

[Watch](concept.md) (0.148.0) puts a viewer of a run into an hc terminal, so a herdr core's terminal list shows it. The Collie agent shows the run in Collie instead. They do not depend on each other, and a run can have both. Watch is a bridge for an hc core; when the agent works, switch watch off with `darius watch set off` so a run is not shown twice.
