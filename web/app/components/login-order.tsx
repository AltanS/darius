/**
 * The Login section of Settings, Keys (0.147.0, docs/keys.md, "In the web app"): how runs
 * log in. A card of rows in the look of "Add or replace a key": the plan login of this
 * machine, the plan blocks of other machines, the default for all workspaces and one row
 * for each workspace. A default row has a select and a Save button; "Not set" and "Use the
 * global default" unset the default. The data comes from the loader (`LoginStatus`), so a
 * page that did not hydrate still reads it. It holds no account email and no organization:
 * the data has none. Each write goes through `lib/login.ts` to `/api/login/...`.
 */

import { useId, useState } from "react";

import type { LoginStatus } from "../../../src/web/api.ts";
import { consequenceWords, defaultWords, loginWorkspaces, offeredOrders, orderLabel, orderOfValue, orderValue, planLoginLabel, setLoginDefault, UNSET_VALUE, unsetLoginDefault, workspaceDefault } from "../lib/login.ts";
import { href } from "../lib/paths.ts";
import { EntityLink } from "./atoms/entity-link.tsx";
import { BusyButton } from "./busy-button.tsx";
import { Notice, useCall } from "./call.tsx";
import { When } from "./list-table.tsx";
import { SettingRow, SettingsCard } from "./settings-ui.tsx";

const INTRO = "A run logs in with the plan login (the Claude subscription) or with an API key. A ritual's profile can say which, and where it does not, the default here applies.";

const GLOBAL_UNSET = "Not set (the key when one is set, else the plan login)";
const WORKSPACE_UNSET = "Use the global default";

// --- the plan login ------------------------------------------------------------------------------

/** What the row says under "Plan login on this machine": the end of the limit, or that there is none. Nothing when the plan login is not there or not known. */
function limitHelp({ planLogin, planBlock }: LoginStatus): React.ReactNode {
  if (planBlock !== null) {
    return (
      <>
        At its usage limit. The limit ends <When iso={planBlock.until} />.
      </>
    );
  }
  if (planLogin.present === true) return "Not at its usage limit.";
  return undefined;
}

function ThisMachine({ login }: { login: LoginStatus }): React.ReactNode {
  return (
    <SettingRow label="Plan login on this machine" help={limitHelp(login)}>
      <span className="st-value">{planLoginLabel(login.planLogin)}</span>
    </SettingRow>
  );
}

function OtherMachines({ login }: { login: LoginStatus }): React.ReactNode {
  const blocks = login.otherBlocks;
  const list = blocks.length === 0 ? undefined : (
    <ul className="kt-others kt-login-blocks">
      {blocks.map((block) => (
        <li key={block.host}>
          <EntityLink kind="machine" name={block.host} to={href({ to: "machine", host: block.host })} />
          <span className="kt-others-keys">
            At its usage limit. The limit ends <When iso={block.until} />.
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <SettingRow label="Plan login on other machines" help={blocks.length === 0 ? "No other machine reports a blocked plan login." : "Each machine blocks its own plan login. The others show the state they last reported."} marker={list}>
      <span className="st-value">{blocks.length === 0 ? "None blocked" : `${blocks.length} blocked`}</span>
    </SettingRow>
  );
}

// --- the defaults --------------------------------------------------------------------------------

interface OrderRowProps {
  login: LoginStatus;
  /** The workspace the row is for; null for the default of all workspaces. */
  workspace: string | null;
  canWrite: boolean;
}

/** What the select holds: the choice of the person, kept only while the saved default is the one it was made from. */
interface Choice {
  value: string;
  from: string;
}

function OrderRow({ login, workspace, canWrite }: OrderRowProps): React.ReactNode {
  const id = useId();
  const call = useCall();
  const [pick, setPick] = useState<Choice | null>(null);
  const saved = workspace === null ? login.defaults.global : workspaceDefault(login, workspace);
  const savedValue = orderValue(saved?.order ?? null);
  const value = pick !== null && pick.from === savedValue ? pick.value : savedValue;
  const orders = offeredOrders(login);
  const options = saved === null || orders.some((order) => orderValue(order) === savedValue) ? orders : [...orders, saved.order];
  // The sentence belongs to a row that has an order of its own, or has one picked. A row that follows the global default adds nothing: the global row says it.
  const consequence = consequenceWords(orderOfValue(value));
  const labelId = `${id}-label`;
  const label = workspace === null ? "All workspaces" : <EntityLink kind="workspace" name={workspace} to={href({ to: "overview", ws: workspace })} />;
  const help = defaultWords(login, workspace);
  const marker = consequence === null ? undefined : <p className="st-help">{consequence}</p>;

  const save = (): void => {
    const order = orderOfValue(value);
    void call.run(() => (order === null ? unsetLoginDefault(workspace) : setLoginDefault(order, workspace)));
  };

  if (!canWrite) {
    return (
      <SettingRow label={label} labelId={labelId} help={help} marker={marker}>
        <span className="st-value">{saved === null ? "Not set" : orderLabel(saved.order)}</span>
      </SettingRow>
    );
  }
  return (
    <SettingRow label={label} labelId={labelId} help={help} marker={marker}>
      <div className="kt-login-ctl">
        <select id={`${id}-order`} className="st-select" aria-labelledby={labelId} value={value} disabled={call.busy} onChange={(event) => setPick({ value: event.currentTarget.value, from: savedValue })}>
          <option value={UNSET_VALUE}>{workspace === null ? GLOBAL_UNSET : WORKSPACE_UNSET}</option>
          {options.map((order) => (
            <option key={orderValue(order)} value={orderValue(order)}>
              {orderLabel(order)}
            </option>
          ))}
        </select>
        <BusyButton busy={call.busy} className="st-btn st-btn-small st-btn-main" disabled={call.busy || value === savedValue} onClick={save} aria-label={`Save the login order for ${workspace ?? "all workspaces"}`}>
          Save
        </BusyButton>
        <Notice note={call.note} />
      </div>
    </SettingRow>
  );
}

// --- the section -----------------------------------------------------------------------------------

interface LoginSectionProps {
  login: LoginStatus;
  /** The workspaces the keys section lists for its per-workspace scope. */
  keysWorkspaces: readonly string[];
  /** False for the loopback viewer: the server refuses its writes, so the section draws no control. */
  canWrite: boolean;
}

export function LoginSection({ login, keysWorkspaces, canWrite }: LoginSectionProps): React.ReactNode {
  return (
    <SettingsCard id="login" title="Login" intro={INTRO}>
      <ThisMachine login={login} />
      <OtherMachines login={login} />
      <OrderRow login={login} workspace={null} canWrite={canWrite} />
      {loginWorkspaces(keysWorkspaces, login).map((name) => (
        <OrderRow key={name} login={login} workspace={name} canWrite={canWrite} />
      ))}
    </SettingsCard>
  );
}
