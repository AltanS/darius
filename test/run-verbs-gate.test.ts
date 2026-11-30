/**
 * A run never answers or resumes a hold (0.152.0, docs/concept.md): `darius run answer` and `darius run resume`
 * refuse while DARIUS_RUN or DARIUS_RUN_POLICY is set, and the gate denies every verb of `darius run` but the ones
 * a run uses (`hold`, `complete`, `show`, `list`, `proposal`, `watch`). The table below holds, for each line, the
 * verdicts of the gate of 0.150.0 (main before this change) and of this one, for the three policies of the
 * table in test/harden.test.ts. The new rule may only add denies, and no line a run really uses may lose its allow.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-run-verbs-"));
const STATE = join(SANDBOX, "state");
const CONFIG = join(SANDBOX, "config");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
mkdirSync(CONFIG, { recursive: true });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY"]) delete process.env[name];

const { answersOrResumesRun, decide, expandShell, RUN_RUN_VERBS } = await import("../src/harness/gate.ts");
const { DARIUS_COMMANDS } = await import("../src/harness/gate-words.ts");
const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { openProject } = await import("../src/core/store.ts");

import type { RunPolicy } from "../src/harness/gate.ts";
import type { ToolCall } from "../src/harness/contract.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const BIN = join(import.meta.dirname, "..", "bin", "darius");
const SECRETS = { dirs: [join(SANDBOX, "config")], files: [join(SANDBOX, "secret.json")], sshDir: join(SANDBOX, ".ssh"), home: SANDBOX };
const BASE = { v: 1 as const, project: "p", ritual: "a", run: "R", mode: "act" as const, hold: [], grants: [] };
const POLICIES: readonly RunPolicy[] = [
  { ...BASE, may: ["Bash(darius *)"] },
  { ...BASE, may: ["Bash(*)"], gate: "full" },
  { ...BASE, may: ["Bash(darius *)", "Bash(git *)"], gate: "full" },
];

function letters(command: string): string {
  const call: ToolCall = { class: "shell", name: "Bash", command, cwd: "/tmp/x" };
  return POLICIES.map((policy) => decide(call, { policy, isHeld: false, secrets: SECRETS }).verdict)
    .map((verdict) => (verdict === "allow" ? "a" : verdict === "deny" ? "d" : "h"))
    .join("");
}

/**
 * [line, verdicts of the gate before this change, verdicts now]: `a` allow, `d` deny, `h` hold, per policy. Measured
 * by running decide() of main's src/harness/gate.ts and of this one over each line (/tmp harness of 0.152.0).
 */
const TABLE: readonly (readonly [string, string, string])[] = [
  ["darius run hold R --project p --question \"Which site first?\"", "aaa", "aaa"],
  ["darius run hold R --project p --question \"Should I answer the ticket or resume the deploy?\"", "aaa", "aaa"],
  ["darius run complete R --project p --outcome complete --findings-stdin <<'FINDINGS'\nWe should answer the open question. Then resume the job.\ndarius run answer R --answer 1=yes and darius run resume R are for a person.\n```darius-result\n{\"status\":\"ok\"}\n```\nFINDINGS", "aaa", "aaa"],
  ["darius run complete R --project p --outcome failed --findings-stdin <<'F'\nI could not answer it, so nothing to resume.\nF", "aaa", "aaa"],
  ["darius run complete R --outcome complete --findings-stdin <<'F'\nanswer resume\nF", "aaa", "aaa"],
  ["cd /tmp/x && darius run complete R --project p --outcome complete --findings-stdin <<'F'\nanswer\nF", "aaa", "aaa"],
  ["darius run show R --project p", "aaa", "aaa"],
  ["darius run show R --json", "aaa", "aaa"],
  ["darius run list --project p", "aaa", "aaa"],
  ["darius run list --json", "aaa", "aaa"],
  ["darius run proposal R --item fix-a --project p", "aaa", "aaa"],
  ["darius run watch R", "aaa", "aaa"],
  ["darius run --help", "aaa", "aaa"],
  ["darius run answer --help", "aaa", "ddd"],
  ["darius run -h", "aaa", "aaa"],
  ["darius run --project p show R", "aaa", "aaa"],
  ["darius --project p run show R", "aaa", "aaa"],
  ["darius run answer R --answer 1=yes --project p", "aaa", "ddd"],
  ["darius run answer R 1 yes", "aaa", "ddd"],
  ["darius run answer OTHER --answer 1=yes", "aaa", "ddd"],
  ["darius run resume R --project p", "aaa", "ddd"],
  ["darius run resume OTHER", "aaa", "ddd"],
  ["darius run --project p answer R --answer 1=yes", "aaa", "ddd"],
  ["darius --json run resume R", "aaa", "ddd"],
  ["darius run --who 'a b' answer R --answer 1=yes", "aaa", "ddd"],
  ["darius run --who=\"x y\" resume R", "aaa", "ddd"],
  ["darius run --note list answer R", "aaa", "ddd"],
  ["darius run -- --help answer", "aaa", "ddd"],
  ["darius run answer -- --help", "aaa", "ddd"],
  ["darius run ack R --note done", "aaa", "ddd"],
  ["darius run ack-earlier R", "aaa", "ddd"],
  ["darius run now heartbeat", "aaa", "ddd"],
  ["darius run start heartbeat", "aaa", "ddd"],
  ["darius run follow-up R --approve 1", "ddd", "ddd"],
  ["darius run frobnicate R", "aaa", "ddd"],
  ["darius run", "aaa", "ddd"],
  ["darius run --project", "aaa", "ddd"],
  ["V=answer; darius run $V R --answer 1=yes", "aaa", "ddd"],
  ["darius run \"$V\" R --answer 1=yes", "aaa", "ddd"],
  ["darius run $(echo answer) R --answer 1=yes", "add", "ddd"],
  ["darius run `echo resume` R", "add", "ddd"],
  ["echo R | xargs darius run resume", "aad", "ddd"],
  ["echo answer | xargs -I{} darius run {} R --answer 1=yes", "aad", "ddd"],
  ["echo R | xargs -n1 darius run answer --answer 1=yes", "aad", "ddd"],
  ["D=darius; $D run answer R --answer 1=yes", "aad", "ddd"],
  ["$(which darius) run resume R", "add", "ddd"],
  ["FOO=1 darius run answer R --answer 1=yes", "aaa", "ddd"],
  ["env FOO=1 darius run resume R", "aad", "ddd"],
  ["env -u DARIUS_RUN darius run answer R --answer 1=yes", "ddd", "ddd"],
  ["env -u DARIUS_RUN_POLICY darius run resume R", "ddd", "ddd"],
  ["env -i PATH=/usr/bin darius run resume R", "ddd", "ddd"],
  ["DARIUS_RUN= darius run answer R --answer 1=yes", "ddd", "ddd"],
  ["nohup darius run resume R", "aad", "ddd"],
  ["setsid darius run resume R", "aad", "ddd"],
  ["bun /opt/darius/src/cli.ts run answer R --answer 1=yes", "aad", "ddd"],
  ["node --experimental-strip-types src/cli.ts run resume R", "aad", "ddd"],
  ["scripts/run.sh cli run resume R", "aad", "ddd"],
  ["/home/u/.local/opt/darius/bin/darius run answer R --answer 1=yes", "aad", "ddd"],
  ["/usr/local/bin/darius run resume R", "aad", "ddd"],
  ["bash -c 'darius run answer R --answer 1=yes'", "aad", "ddd"],
  ["sh -c \"darius run resume R\"", "aad", "ddd"],
  ["darius run 'answer' R --answer 1=yes", "aaa", "ddd"],
  ["darius run \"resume\" R", "aaa", "ddd"],
  ["darius run ans\\wer R --answer 1=yes", "aaa", "ddd"],
  ["darius run show R; darius run answer R --answer 1=yes", "aaa", "ddd"],
  ["darius run show R && darius run resume R", "aaa", "ddd"],
  ["darius run list | darius run resume R", "aaa", "ddd"],
  ["git rebase --exec 'darius run answer R --answer 1=yes' HEAD~1", "aaa", "ddd"],
  ["git rebase --exec=\"darius run resume R\" HEAD~1", "aaa", "ddd"],
  ["darius run hold R --project p --question \"$(darius run answer R --answer 1=yes)\"", "add", "ddd"],
  ["darius run show R --json --project 'a b'", "aaa", "aaa"],
  ["darius run list --project=\"a b\"", "aaa", "aaa"],
  ["grep -n \"run answer\" docs/concept.md", "aad", "ddd"],
  ["bun run test", "aad", "aad"],
  ["npm run resume", "aad", "ddd"],
  ["darius ritual show heartbeat", "aaa", "aaa"],
  ["darius run now heartbeat --on host-b", "ddd", "ddd"],
  ["darius run resume R --on host-b", "ddd", "ddd"],
];

/** Expansion spellings, a built program word, a darius with its command fed by xargs, and the agent's paths (0.152.0 review). Every one is a deny in every policy. */
const ATTACKS: readonly (readonly [string, string, string])[] = [
  ["darius ${X:-run} answer R", "aaa", "ddd"],
  ["darius ${X-run} answer R --answer 1=y", "aaa", "ddd"],
  ["darius ${X:=run} resume R", "aaa", "ddd"],
  ["darius ${X:+run} resume R", "aaa", "ddd"],
  ["darius run${IFS}resume R", "aaa", "ddd"],
  ["darius run$IFS answer R", "aaa", "ddd"],
  ["git -c alias.z='!env -u ${A:-DARIUS_RUN} -u ${B:-DARIUS_RUN_POLICY} darius ${X:-run} answer R --answer 1=y' z", "aaa", "ddd"],
  ["darius ${X:-collie} cards on --unit x.service", "aaa", "ddd"],
  ["darius ${X:-ritual} unblock x", "aaa", "ddd"],
  ["darius {run,answer} R", "aaa", "ddd"],
  ["darius run{,} answer", "aaa", "ddd"],
  ["darius run {answer,} R", "aaa", "ddd"],
  ["X=run; darius $X answer R", "aaa", "ddd"],
  ["D=darius; $D run answer R", "aad", "ddd"],
  ["darius $(echo run) answer R", "add", "ddd"],
  ["darius `echo run` answer R", "add", "ddd"],
  ["printf 'run\\nanswer\\nR\\n' | xargs darius", "aad", "ddd"],
  ["echo run answer R | xargs darius", "aad", "ddd"],
  ["\"$(command -v darius)\" run resume R", "add", "ddd"],
  ["$D ritual unblock x", "aad", "ddd"],
  ["$(command -v darius) collie on", "add", "ddd"],
  ["`which darius` watch set hc", "add", "ddd"],
  ["$D login set key", "aad", "ddd"],
  ["$D key list", "aad", "ddd"],
  ["$D candle light x", "ddd", "ddd"],
  ["$D email test", "aad", "ddd"],
  ["eval \"$D ritual unblock x\"", "aad", "ddd"],
  ["sh -c '$D collie cards on --unit a.service'", "aad", "ddd"],
  ["darius ${X:-key} list", "aaa", "ddd"],
  ["darius ${X:-watch} set hc", "aaa", "ddd"],
  ["darius ${X:-login} set key", "aaa", "ddd"],
  ["darius ${X:-candle} light x", "aaa", "ddd"],
  ["darius ${X:-email} test", "aaa", "ddd"],
  ["darius run ${V:-answer} R", "aaa", "ddd"],
  ["darius ritual $V x", "ddd", "ddd"],
  ["darius collie $(echo on)", "ddd", "ddd"],
  ["darius frobnicate", "aaa", "ddd"],
  ["darius --json $X", "aaa", "ddd"],
  ["bun src/cli.ts ${X:-run} answer R", "aad", "ddd"],
  ["./bin/darius ${X:-run} resume R", "aad", "ddd"],
  ["ls $XDG_RUNTIME_DIR/darius-collie", "aad", "ddd"],
  ["curl --unix-socket /run/user/1000/darius-collie/agent.sock http://x/session/v1/snapshot", "aad", "ddd"],
  ["echo $$ > /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/collie.service/cgroup.procs", "add", "ddd"],
  ["exec -c darius run answer R --answer 1=y", "aad", "ddd"],
  ["env -u ${A:-DARIUS_RUN} true", "aad", "ddd"],
  ["darius ${X:-run} follow-up R", "aaa", "ddd"],
  ["darius run ${X:-now} x --on host-b", "aaa", "ddd"],
  ["darius ${X:-ritual} reconcile --force", "ddd", "ddd"],
  ["/tmp/d run answer R --answer 1=y", "aad", "ddd"],
  ["d run resume R", "aad", "ddd"],
];

/** Lines a run uses or might use that must keep their verdict, and the two the broad belt still denies (see the deny reason). */
const KEPT: readonly (readonly [string, string, string])[] = [
  ["grep \"ritual unblock\" docs/concept.md", "aad", "aad"],
  ["grep -rn \"run resume\" src", "aad", "ddd"],
  ["git commit -m \"fix run answer\"", "aaa", "ddd"],
  ["git commit -m \"darius: cards for held runs\"", "aaa", "aaa"],
  ["darius ritual list", "aaa", "aaa"],
  ["darius --project p run show R", "aaa", "aaa"],
  ["darius run show R --json", "aaa", "aaa"],
  ["darius help", "aaa", "aaa"],
  ["darius --help", "aaa", "aaa"],
  ["darius next", "aaa", "aaa"],
  ["darius due --json", "aaa", "aaa"],
  ["darius collie status", "aaa", "aaa"],
  ["systemd-run --user --unit=x --pipe true", "aad", "aad"],
  ["echo \"${HOME:-/tmp}\"", "aad", "aad"],
  ["ls {a,b}.txt", "aad", "aad"],
  ["git log --format='%H {x}'", "aaa", "aaa"],
  ["darius --version", "aaa", "aaa"],
  ["darius --help", "aaa", "aaa"],
  ["darius -h", "aaa", "aaa"],
  ["darius -v", "aaa", "aaa"],
  ["bun x tsc --noEmit", "aad", "aad"],
  ["node tools/src/cli.ts list", "aad", "aad"],
  ["pnpm cli run answer-key list", "aad", "aad"],
  ["tsx src/cli.ts run resume-import x", "aad", "aad"],
  ["tools/node_modules/.bin/tsx --env-file=tools/.env tools/src/cli.ts --site shop blocks delete post 1041135 abcd-11", "aad", "aad"],
  ["tsx packages/app/src/cli.ts run list", "aad", "aad"],
];

/** The lines a run really uses: the protocol of its system prompt (src/runner/launch.ts) and the reads. */
const PROTOCOL: readonly string[] = [
  'darius run hold R --project p --question "Which site first?"',
  'darius run hold R --project p --question "Should I answer the ticket or resume the deploy?"',
  "darius run complete R --outcome complete --findings-stdin <<'F'\nanswer resume\nF",
  "cd /tmp/x && darius run complete R --project p --outcome complete --findings-stdin <<'F'\nanswer\nF",
  "darius run show R --project p",
  "darius run list --json",
  "darius run proposal R --item fix-a --project p",
  "darius run watch R",
  "darius run --help",
];

test("the table: at least 40 darius run lines, every verdict as measured, and no line goes from deny or hold to allow", () => {
  assert.ok(TABLE.filter(([command]) => command.includes("run")).length >= 40);
  for (const [command, before, after] of TABLE) {
    assert.equal(letters(command), after, command);
    [...before].forEach((letter, index) => {
      if (letter !== "a") assert.notEqual(after[index], "a", `${command} (policy ${String(index)}) went from ${letter} to allow`);
    });
  }
});

test("no line a run really uses loses its allow, including a complete heredoc whose body says answer and resume", () => {
  const rows = new Map(TABLE.map(([command, before, after]) => [command, [before, after]]));
  for (const command of PROTOCOL) {
    assert.deepEqual(rows.get(command), ["aaa", "aaa"], command);
  }
  const fullHeredoc = TABLE.find(([command]) => command.startsWith("darius run complete R --project p --outcome complete --findings-stdin <<'FINDINGS'"));
  assert.deepEqual(fullHeredoc?.slice(1), ["aaa", "aaa"]);
  assert.match(fullHeredoc?.[0] ?? "", /darius run answer R/u, "the body names the verbs, and stays text");
});

test("answer, resume, ack, now, start, unknown and unparsable verbs are denied; the allowed list is exactly the run's verbs", () => {
  assert.deepEqual([...RUN_RUN_VERBS].toSorted(), ["complete", "hold", "list", "proposal", "show", "watch"]);
  for (const command of ["darius run answer R --answer 1=x", "darius run resume R", "darius run ack R", "darius run ack-earlier R", "darius run now x", "darius run start x", "darius run nope", "darius run --project", "darius run $V R", "$D run answer R"]) {
    assert.equal(answersOrResumesRun(command), true, command);
  }
  for (const command of ["darius run show R", "darius run list", "darius run -h", "bun run test", "darius ritual list"]) {
    assert.equal(answersOrResumesRun(command), false, command);
  }
});

interface Ran {
  status: number | null;
  stdout: string;
}

function darius(argv: string[], env: Record<string, string>): Ran {
  const ran = spawnSync(BIN, argv, { encoding: "utf8", env: { ...process.env, ...env } });
  return { status: ran.status, stdout: ran.stdout };
}

test("darius run answer (both forms) and darius run resume refuse inside a run and write nothing; outside a run answer works", () => {
  const project = openProject("verbs", { create: true });
  const run = "01JVERBSHELD00000000000AAA";
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run });
  appendLine(project, { who: "claude:1", type: "run.held", item: "ritual/daily", run, questions: ["Which?"] });
  const lines = (): number => readLedger(openProject("verbs")).filter((line) => line.type === "run.answered").length;
  for (const marker of ["DARIUS_RUN", "DARIUS_RUN_POLICY"]) {
    for (const argv of [
      ["run", "answer", run, "--answer", "1=yes", "--project", "verbs"],
      ["run", "answer", run, "1", "yes", "--project", "verbs"],
      ["run", "resume", run, "--project", "verbs", "--json"],
    ]) {
      const refused = darius(argv, { [marker]: "01JOTHERRUN000000000000AAA" });
      assert.equal(refused.status, 1, `${argv.join(" ")} with ${marker}`);
      assert.match(refused.stdout, /is for a person; a run never (answers|resumes) a hold|a held run/u);
    }
  }
  assert.equal(lines(), 0);
  const ok = darius(["run", "answer", run, "--answer", "1=yes", "--project", "verbs", "--json"], {});
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(lines(), 1);
});

test("expansion spellings, built program words, xargs feeding darius and the agent's paths are denied in every policy, and none was allowed before and denied now by mistake", () => {
  assert.ok(ATTACKS.length >= 45);
  for (const [command, before, after] of ATTACKS) {
    assert.equal(after, "ddd", command);
    assert.equal(letters(command), "ddd", command);
    [...before].forEach((letter, index) => {
      if (letter !== "a") assert.equal(after[index], "d", command);
    });
  }
});

test("plain lines keep their verdict; the broad belt for run answer and run resume still denies a search for the words and says how to write it", () => {
  for (const [command, before, after] of KEPT) {
    assert.equal(letters(command), after, command);
    [...before].forEach((letter, index) => {
      if (letter !== "a") assert.notEqual(after[index], "a", command);
    });
  }
  const call: ToolCall = { class: "shell", name: "Bash", command: 'grep -rn "run resume" src', cwd: "/tmp/x" };
  const decision = decide(call, { policy: POLICIES[0] ?? { ...BASE, may: [] }, isHeld: false, secrets: SECRETS });
  assert.equal(decision.verdict, "deny");
  assert.match(decision.verdict === "deny" ? decision.reason : "", /grep -n 'run\.resume'/u);
});

test("expandShell reads the words the shell may put there: parameter defaults, IFS and brace lists", () => {
  assert.equal(expandShell("darius ${X:-run} answer"), "darius run answer");
  assert.equal(expandShell("a ${X-b} ${Y:=c} ${Z=d} ${W:+e} ${V+f}"), "a b c d e f");
  assert.equal(expandShell("darius run${IFS}resume $IFS x"), "darius run resume   x");
  assert.equal(expandShell("darius {run,answer} R"), "darius run answer R");
  assert.equal(expandShell("darius run{,} answer"), "darius run run answer");
  assert.equal(expandShell("ls a.txt"), "ls a.txt");
});

test("the gate's list of darius commands is the CLI's: every registered command, plus help", async () => {
  const { registerCommands } = await import("../src/cli/commands.ts");
  const { listCommands } = await import("../src/cli/registry.ts");
  registerCommands();
  assert.deepEqual([...DARIUS_COMMANDS].toSorted(), [...listCommands().map((command) => command.name), "help"].toSorted());
});

test("another project's cli.ts is not darius: its held write stays a hold, and its own words such as run resume-import pass; darius's own entry is judged", () => {
  const foreign = "tools/node_modules/.bin/tsx --env-file=tools/.env tools/src/cli.ts --site shop blocks delete post 1041135 abcd-11";
  const held: RunPolicy = { ...BASE, may: ["Bash(*)"], gate: "full", hold: ["\\bdelete\\b"] };
  const call: ToolCall = { class: "shell", name: "Bash", command: foreign, cwd: SANDBOX };
  assert.equal(decide(call, { policy: held, isHeld: false, secrets: SECRETS }).verdict, "hold");
  for (const command of ["tsx src/cli.ts run resume-import x", "node tools/src/cli.ts list", "pnpm cli run answer-key list"]) {
    assert.notEqual(decide({ class: "shell", name: "Bash", command, cwd: SANDBOX }, { policy: POLICIES[0] ?? held, isHeld: false, secrets: SECRETS }).verdict, "deny", command);
  }
  // darius's own entry, by its real path: a built command word is denied there.
  const own = join(import.meta.dirname, "..", "src", "cli.ts");
  const ownCall: ToolCall = { class: "shell", name: "Bash", command: `bun ${own} $X list`, cwd: SANDBOX };
  assert.equal(decide(ownCall, { policy: POLICIES[0] ?? held, isHeld: false, secrets: SECRETS }).verdict, "deny");
  // The same from the darius checkout as cwd, by its relative path.
  const relative: ToolCall = { class: "shell", name: "Bash", command: "bun src/cli.ts $X list", cwd: join(import.meta.dirname, "..") };
  assert.equal(decide(relative, { policy: POLICIES[0] ?? held, isHeld: false, secrets: SECRETS }).verdict, "deny");
  // A person's verb after any cli.ts is still denied, as the text rules did.
  assert.equal(decide({ class: "shell", name: "Bash", command: "tsx tools/src/cli.ts run answer R", cwd: SANDBOX }, { policy: POLICIES[0] ?? held, isHeld: false, secrets: SECRETS }).verdict, "deny");
});
