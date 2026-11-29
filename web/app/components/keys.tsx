/**
 * Settings, Keys (0.146.0): the API keys darius stores on this machine, and
 * the state of the keys on other machines. Top to bottom: the title with one
 * status sentence and a short explanation; Needs attention (a key that is
 * rejected, has no credit, has no budget left or nearly none, each with its
 * fix); the table of the keys of this machine with a row of actions under
 * each; the form that adds or replaces a key; the keys other machines
 * report. Every write goes through `postJson` to `/api/key/...` of
 * `darius serve`, which runs `darius key ...`.
 *
 * The typed key is write-only. It sits in a `<div>` and no `<form>`, so a
 * page that did not hydrate cannot send it as a query in a URL. It is
 * cleared after each send, whatever the answer was, and the server answer
 * never holds it. The page shows the fingerprint (a short hash that cannot
 * rebuild the key) and nothing more of a stored key.
 */

import { useId, useRef, useState } from "react";
import { useRevalidator } from "react-router";

import type { KeyRow, KeysStatus } from "../../../src/web/api.ts";
import { budgetShare, budgetWords, keyAttention, keyMark, keysSentence, keyWords, otherKeys, ownKeys, usedFor, type KeyAttentionItem } from "../lib/keys.ts";
import { href } from "../lib/paths.ts";
import { postJson, type PostBody } from "../lib/post.ts";
import { STATE_MARKS } from "../lib/state-marks.ts";
import { Attention, type AttentionRow } from "./atoms/attention.tsx";
import { BlockHead } from "./atoms/block-head.tsx";
import { EmptyState } from "./atoms/empty-state.tsx";
import { EntityLink } from "./atoms/entity-link.tsx";
import { PageHead } from "./atoms/page-head.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { BusyButton } from "./busy-button.tsx";
import { Cell, Dash, ListRow, ListTable, NameCell, StateCell, When, type Column } from "./list-table.tsx";
import { SettingRow, SettingsCard } from "./settings-ui.tsx";

/** What the loopback viewer reads where the forms would be: the server refuses its writes (src/web/key-api.ts). */
const NO_WRITE = "This page was opened from this machine, so it cannot change keys. Open it by the tailnet name of this machine, or use darius key here.";

const FINGERPRINT_HELP = "A fingerprint is a short hash that identifies a key without revealing it.";

/** The explanation under the sentence. Three short sentences. */
const EXPLAIN = "A key lets darius start runs with a provider account instead of the Claude plan login. A run takes the key of its workspace first, then the key for all workspaces. darius stores the key encrypted on this machine and never syncs it.";

interface Note {
  tone: "ok" | "bad";
  text: string;
}

function Notice({ note }: { note: Note | null }): React.ReactNode {
  if (note === null) return null;
  return (
    <p className={`bk-note tone-${note.tone}`} role={note.tone === "bad" ? "alert" : "status"}>
      {note.text}
    </p>
  );
}

/** The words a check that found a bad key says in red: the key is stored, and the provider does not take it. */
function isBadState(state: string | null): boolean {
  return state === "rejected" || state === "no-credit";
}

/** The body fields that name a key: its provider and, for a workspace key, the workspace. */
function keyBody(row: Pick<KeyRow, "provider" | "workspace">) {
  return { provider: row.provider, workspace: row.workspace };
}

interface Call {
  busy: boolean;
  note: Note | null;
  send: (path: string, body: PostBody, after?: () => void) => Promise<void>;
  clear: () => void;
}

/** One write to the key endpoints: busy while it waits, the answer's sentence as the note, and a reload of the page data after it. */
function useCall(): Call {
  const { revalidate } = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const send = async (path: string, body: PostBody, after?: () => void): Promise<void> => {
    setBusy(true);
    setNote(null);
    const result = await postJson(path, body);
    setBusy(false);
    if (!result.ok) {
      setNote({ tone: "bad", text: result.error });
      return;
    }
    setNote({ tone: isBadState(result.state) ? "bad" : "ok", text: result.message ?? "Done." });
    after?.();
    void revalidate();
  };
  return { busy, note, send, clear: () => setNote(null) };
}

// --- the actions of one key ------------------------------------------------------------------

interface BudgetFormProps {
  row: KeyRow;
  call: Call;
  onClose: () => void;
}

/** The monthly budget of one key: US dollars, and the day of the month it resets on. 0 clears it. */
function BudgetForm({ row, call, onClose }: BudgetFormProps): React.ReactNode {
  const id = useId();
  const [amount, setAmount] = useState(row.budget === null ? "" : String(row.budget.monthlyUsd));
  const [day, setDay] = useState(String(row.budget?.resetDay ?? 1));
  const [problem, setProblem] = useState<string | null>(null);

  const save = (): void => {
    const monthlyUsd = Number(amount);
    const resetDay = Number(day);
    if (amount.trim() === "" || !Number.isFinite(monthlyUsd) || monthlyUsd < 0) {
      setProblem("Give the budget as a number of US dollars. 0 clears it.");
      return;
    }
    if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 28) {
      setProblem("The reset day is a whole number from 1 to 28.");
      return;
    }
    setProblem(null);
    void call.send("/api/key/budget", { ...keyBody(row), monthlyUsd, resetDay }, onClose);
  };

  return (
    <div className="kt-budget" role="group" aria-label={`Budget of the ${row.providerLabel} key for ${usedFor(row)}`}>
      <label htmlFor={`${id}-usd`} className="kt-field">
        <span>Monthly budget in USD</span>
        <input id={`${id}-usd`} className="st-input st-input-short" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.currentTarget.value)} />
      </label>
      <label htmlFor={`${id}-day`} className="kt-field">
        <span>Reset day (1 to 28)</span>
        <input id={`${id}-day`} className="st-input st-input-short" type="number" inputMode="numeric" min={1} max={28} step={1} value={day} onChange={(event) => setDay(event.currentTarget.value)} />
      </label>
      <div className="kt-budget-acts">
        <BusyButton busy={call.busy} className="st-btn st-btn-small st-btn-main" disabled={call.busy} onClick={save}>
          Save the budget
        </BusyButton>
        <button type="button" className="st-btn st-btn-small" disabled={call.busy} onClick={onClose}>
          Cancel
        </button>
      </div>
      {problem === null ? null : <Notice note={{ tone: "bad", text: problem }} />}
    </div>
  );
}

/** Check now, Set budget, Unblock (only when blocked) and Remove (after a question) for one key. */
function KeyActions({ row }: { row: KeyRow }): React.ReactNode {
  const call = useCall();
  const [budget, setBudget] = useState(false);
  const [ask, setAsk] = useState(false);
  const blocked = row.state === "rejected" || row.state === "no-credit" || row.state === "budget";
  return (
    <div className="kt-acts">
      {ask ? (
        <span className="bk-ask" role="group" aria-label="Confirm the remove">
          <span className="bk-ask-q">{`Remove the ${row.providerLabel} key for ${usedFor(row)} from this machine?`}</span>
          <BusyButton busy={call.busy} className="st-btn st-btn-small st-btn-danger" disabled={call.busy} onClick={() => void call.send("/api/key/remove", keyBody(row), () => setAsk(false))}>
            Yes, remove it
          </BusyButton>
          <button type="button" className="st-btn st-btn-small" disabled={call.busy} onClick={() => setAsk(false)}>
            No
          </button>
        </span>
      ) : (
        <>
          <BusyButton busy={call.busy} className="st-btn st-btn-small" disabled={call.busy} onClick={() => void call.send("/api/key/check", keyBody(row))}>
            Check now
          </BusyButton>
          <button type="button" className="st-btn st-btn-small" disabled={call.busy} aria-expanded={budget} onClick={() => setBudget(!budget)}>
            Set budget
          </button>
          {blocked ? (
            <BusyButton busy={call.busy} className="st-btn st-btn-small" disabled={call.busy} onClick={() => void call.send("/api/key/unblock", keyBody(row))}>
              Unblock
            </BusyButton>
          ) : null}
          <button type="button" className="st-btn st-btn-small" disabled={call.busy} onClick={() => setAsk(true)}>
            Remove
          </button>
        </>
      )}
      {budget ? <BudgetForm row={row} call={call} onClose={() => setBudget(false)} /> : null}
      <Notice note={call.note} />
    </div>
  );
}

// --- the table ---------------------------------------------------------------------------------

const COLUMNS: readonly Column[] = [
  { label: "State", kind: "state" },
  { label: "Provider", kind: "name" },
  { label: "Used for", kind: "text" },
  { label: "Label", kind: "text" },
  { label: "Fingerprint", kind: "text" },
  { label: "Last check", kind: "time" },
  { label: "This month", kind: "text" },
];

/** Where a key is used: the words "all workspaces", or the workspace as an entity link. */
function UsedFor({ row }: { row: Pick<KeyRow, "workspace"> }): React.ReactNode {
  if (row.workspace === null) return "all workspaces";
  return <EntityLink kind="workspace" name={row.workspace} to={href({ to: "overview", ws: row.workspace })} />;
}

function KeyRowView({ row, canWrite, warnAt }: { row: KeyRow; canWrite: boolean; warnAt: number }): React.ReactNode {
  const mark = keyMark(row);
  const share = budgetShare(row);
  const warn = share !== null && share >= warnAt;
  return (
    <tbody id={`key-${row.fingerprint}`} className="kt-key">
      <ListRow>
        <StateCell state={{ tone: STATE_MARKS[mark].tone, label: keyWords(row) }} mark={mark} />
        <NameCell title={row.providerLabel} />
        <Cell label="Used for">
          <UsedFor row={row} />
        </Cell>
        <Cell label="Label">{row.label === "" ? <Dash title="no label" /> : row.label}</Cell>
        <Cell label="Fingerprint">
          <code className="kt-print" title={FINGERPRINT_HELP}>
            {row.fingerprint}
          </code>
        </Cell>
        <Cell label="Last check" kind="time">
          <When iso={row.checkedAt} />
        </Cell>
        <Cell label="This month" wrap>
          <span className={warn ? "ink-late" : undefined}>{budgetWords(row)}</span>
        </Cell>
      </ListRow>
      {canWrite ? (
        <ListRow className="kt-acts-row">
          <td className="lt-c kt-acts-cell" colSpan={COLUMNS.length}>
            <KeyActions row={row} />
          </td>
        </ListRow>
      ) : null}
    </tbody>
  );
}

function KeysTable({ rows, canWrite, warnAt }: { rows: readonly KeyRow[]; canWrite: boolean; warnAt: number }): React.ReactNode {
  return (
    <section className="kt-section" aria-labelledby="kt-table-head">
      <div id="kt-table-head">
        <BlockHead icon="key" label="Keys on this machine" count={rows.length} />
      </div>
      <ListTable caption="Keys on this machine" columns={COLUMNS} className="kt">
        {rows.map((row) => (
          <KeyRowView key={row.fingerprint + row.provider + String(row.workspace)} row={row} canWrite={canWrite} warnAt={warnAt} />
        ))}
      </ListTable>
      <p className="kt-help">{FINGERPRINT_HELP} A budget belongs to the key. It counts every run that used this key since its reset day, on any machine.</p>
    </section>
  );
}

// --- needs attention ----------------------------------------------------------------------------

interface AttentionProps {
  items: readonly KeyAttentionItem[];
  canWrite: boolean;
  onReplace: (row: KeyRow) => void;
}

function CheckAgain({ row }: { row: KeyRow }): React.ReactNode {
  const call = useCall();
  return (
    <span className="kt-inline">
      <BusyButton busy={call.busy} className="act-btn" disabled={call.busy} onClick={() => void call.send("/api/key/check", keyBody(row))}>
        Check again
      </BusyButton>
      <Notice note={call.note} />
    </span>
  );
}

function UnblockNow({ row }: { row: KeyRow }): React.ReactNode {
  const call = useCall();
  return (
    <span className="kt-inline">
      <BusyButton busy={call.busy} className="act-btn" disabled={call.busy} onClick={() => void call.send("/api/key/unblock", keyBody(row))}>
        Unblock
      </BusyButton>
      <Notice note={call.note} />
    </span>
  );
}

function BudgetFoot({ row }: { row: KeyRow }): React.ReactNode {
  const call = useCall();
  return (
    <>
      <BudgetForm row={row} call={call} onClose={() => call.clear()} />
      <Notice note={call.note} />
    </>
  );
}

function attentionRow(item: KeyAttentionItem, canWrite: boolean, onReplace: (row: KeyRow) => void): AttentionRow {
  const { row } = item;
  const subject = row === null ? undefined : (
    <>
      <span className="att-above">{row.providerLabel}</span>
      <span className="sr-only">, </span>
      <span className="att-above att-ws">
        <UsedFor row={row} />
      </span>
    </>
  );
  const base: AttentionRow = { id: item.id, subject, children: item.text };
  if (row === null || !canWrite) return base;
  if (item.fix === "replace") return { ...base, action: <button type="button" className="act-btn" onClick={() => onReplace(row)}>Set a new key</button> };
  if (item.fix === "check") return { ...base, action: <CheckAgain row={row} /> };
  if (item.fix === "budget") {
    const unblock = row.state === "budget" ? <UnblockNow row={row} /> : undefined;
    return { ...base, action: unblock, foot: { label: "Raise the budget", children: <BudgetFoot row={row} /> } };
  }
  return base;
}

/** Needs attention: one `Attention` card for each problem; each names the fix. Nothing is drawn when no key needs a look. */
function NeedsAttention({ items, canWrite, onReplace }: AttentionProps): React.ReactNode {
  if (items.length === 0) return null;
  return (
    <section className="kt-section" id="attention" aria-labelledby="kt-attention-head">
      <div id="kt-attention-head">
        <BlockHead icon="failed" label="Needs attention" count={items.length} />
      </div>
      <ul className="nl-list">
        {items.map((item) => (
          <Attention key={`${item.id}-${item.lead}`} state={item.state} lead={item.lead} rows={[attentionRow(item, canWrite, onReplace)]} />
        ))}
      </ul>
    </section>
  );
}

// --- the form ------------------------------------------------------------------------------------

/** What the form is filled with when a card asks to replace a key. */
export interface Prefill {
  provider: string;
  workspace: string | null;
  /** Bumps on each request, so a second click on the same card fills the form again. */
  nonce: number;
}

interface FormProps {
  status: KeysStatus;
  prefill: Prefill | null;
  keyInput: React.RefObject<HTMLInputElement | null>;
}

const ALL = "";

/** The body of `POST /api/key/set`. */
type SetBody = { provider: string; workspace: string | null; key: string; label?: string; budget?: number; resetDay?: number };

function AddForm({ status, prefill, keyInput }: FormProps): React.ReactNode {
  const id = useId();
  const call = useCall();
  const first = status.providers[0]?.id ?? "anthropic";
  const [provider, setProvider] = useState(first);
  const [workspace, setWorkspace] = useState(ALL);
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [budget, setBudget] = useState("");
  const [day, setDay] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [seen, setSeen] = useState<number | null>(null);

  // A card that asks to replace a key sets the provider and the scope. Setting state while rendering is the React way to follow a prop.
  if (prefill !== null && prefill.nonce !== seen) {
    setSeen(prefill.nonce);
    setProvider(prefill.provider);
    setWorkspace(prefill.workspace ?? ALL);
  }

  const submit = (): void => {
    if (secret.trim() === "") {
      setProblem("Paste the key first.");
      return;
    }
    const body: SetBody = { provider, workspace: workspace === ALL ? null : workspace, key: secret };
    if (label.trim() !== "") body.label = label.trim();
    if (budget.trim() !== "") {
      const monthlyUsd = Number(budget);
      if (!Number.isFinite(monthlyUsd) || monthlyUsd < 0) {
        setProblem("Give the budget as a number of US dollars.");
        return;
      }
      body.budget = monthlyUsd;
    }
    if (day.trim() !== "") {
      const resetDay = Number(day);
      if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 28) {
        setProblem("The reset day is a whole number from 1 to 28.");
        return;
      }
      if (budget.trim() === "") {
        setProblem("Give a budget to go with the reset day.");
        return;
      }
      body.resetDay = resetDay;
    }
    setProblem(null);
    const sent = secret;
    // The key leaves the page state before the request ends, whatever the answer is.
    setSecret("");
    void call.send("/api/key/set", { ...body, key: sent }, () => {
      setLabel("");
      setBudget("");
      setDay("");
    });
  };

  return (
    <SettingsCard id="add-key" title="Add or replace a key" intro="A new key for the same provider and the same use replaces the old one. The page shows the answer of the check and never shows the key again.">
      <div role="group" aria-label="Add or replace a key">
        <SettingRow label="Provider" htmlFor={`${id}-provider`}>
          <select id={`${id}-provider`} className="st-select" value={provider} onChange={(event) => setProvider(event.currentTarget.value)}>
            {status.providers.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label="Used for" htmlFor={`${id}-scope`} help="One workspace, or all of them. A run takes the key of its workspace first.">
          <select id={`${id}-scope`} className="st-select" value={workspace} onChange={(event) => setWorkspace(event.currentTarget.value)}>
            <option value={ALL}>All workspaces</option>
            {status.workspaces.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow label="Label" htmlFor={`${id}-label`} help="Optional. A name for you, such as the account it belongs to.">
          <input id={`${id}-label`} className="st-input st-input-medium" type="text" autoComplete="off" value={label} onChange={(event) => setLabel(event.currentTarget.value)} />
        </SettingRow>
        <SettingRow label="Key" htmlFor={`${id}-key`} help="darius stores it encrypted on this machine and checks it with the provider. It checks by listing models, which costs nothing.">
          <input
            ref={keyInput}
            id={`${id}-key`}
            className="st-input st-input-long"
            type="password"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={secret}
            onChange={(event) => setSecret(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit();
            }}
          />
        </SettingRow>
        <SettingRow label="Monthly budget in USD" htmlFor={`${id}-budget`} help="Optional. darius stops using the key when runs have spent this much.">
          <input id={`${id}-budget`} className="st-input st-input-short" type="number" inputMode="decimal" min={0} step="0.01" value={budget} onChange={(event) => setBudget(event.currentTarget.value)} />
        </SettingRow>
        <SettingRow label="Reset day" htmlFor={`${id}-day`} help="Optional. The day of the month the budget starts again, 1 to 28. The default is the 1st.">
          <input id={`${id}-day`} className="st-input st-input-short" type="number" inputMode="numeric" min={1} max={28} step={1} value={day} onChange={(event) => setDay(event.currentTarget.value)} />
        </SettingRow>
        <div className="st-card-foot">
          <BusyButton busy={call.busy} className="st-btn st-btn-main" disabled={call.busy} onClick={submit}>
            {call.busy ? "Storing and checking…" : "Store the key"}
          </BusyButton>
        </div>
      </div>
      {problem === null && call.note === null ? null : (
        <div className="st-card-foot">
          <Notice note={problem === null ? call.note : { tone: "bad", text: problem }} />
        </div>
      )}
    </SettingsCard>
  );
}

// --- other machines ------------------------------------------------------------------------------

/** One line for each other machine that reports keys: its name, then each key with its provider, use and state. */
function OtherMachines({ rows }: { rows: readonly KeyRow[] }): React.ReactNode {
  const hosts = [...new Set(rows.map((row) => row.host))];
  return (
    <section className="kt-section" id="others" aria-labelledby="kt-others-head">
      <div id="kt-others-head">
        <BlockHead icon="machine" label="Other machines" count={hosts.length} />
      </div>
      <p className="kt-help">A key is set on each machine by itself. Machines share only the state of a key, never the key.</p>
      {hosts.length === 0 ? (
        <p className="kt-none">No other machine reports a key.</p>
      ) : (
        <ul className="kt-others">
          {hosts.map((host) => (
            <li key={host}>
              <EntityLink kind="machine" name={host} to={href({ to: "machine", host })} />
              <span className="kt-others-keys">
                {rows
                  .filter((row) => row.host === host)
                  .map((row) => (
                    <span key={`${row.provider}-${String(row.workspace)}`} className="kt-other">
                      {`${row.providerLabel}, `}
                      <UsedFor row={row} />
                      {", "}
                      <StateMark state={keyMark(row)} label={row.words} tint="icon" />
                    </span>
                  ))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- the page ------------------------------------------------------------------------------------

interface KeysProps {
  status: KeysStatus;
  /** False for the loopback viewer: the server refuses its writes, so the page draws no form and no button. */
  canWrite: boolean;
}

export function Keys({ status, canWrite }: KeysProps): React.ReactNode {
  const own = ownKeys(status);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const keyInput = useRef<HTMLInputElement | null>(null);

  const replace = (row: KeyRow): void => {
    setPrefill({ provider: row.provider, workspace: row.workspace, nonce: (prefill?.nonce ?? 0) + 1 });
    document.getElementById("add-key")?.scrollIntoView({ block: "start" });
    keyInput.current?.focus();
  };

  return (
    <div className="st-body kt-page">
      <PageHead as="h2" title="Keys" term="key" crumbs={false} headline={<p className="fl-headline headline">{keysSentence(status)}</p>} />
      <p className="kt-explain">{EXPLAIN}</p>
      {canWrite ? null : <p className="page-warn tone-late" role="status">{NO_WRITE}</p>}
      <NeedsAttention items={keyAttention(status)} canWrite={canWrite} onReplace={replace} />
      {own.length === 0 ? <EmptyState noun="key" text="No key is stored on this machine yet. Add one below to start runs with a provider account." /> : <KeysTable rows={own} canWrite={canWrite} warnAt={status.budgetWarn} />}
      {canWrite ? <AddForm status={status} prefill={prefill} keyInput={keyInput} /> : null}
      <OtherMachines rows={otherKeys(status)} />
    </div>
  );
}
