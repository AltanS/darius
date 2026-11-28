/** Settings, About: the machine, the version, who is looking and the way to the profiles. */

import { Link, useRouteLoaderData } from "react-router";

import type { Route } from "./+types/settings-about";
import type { loader as rootLoader } from "../root.tsx";
import { EntityLink } from "../components/atoms/entity-link.tsx";
import { Gem } from "../components/nav-icons.tsx";
import { viewerWord } from "../components/places.tsx";
import { SettingRow, SettingsCard } from "../components/settings-ui.tsx";
import { href } from "../lib/paths.ts";
import { statusOf } from "../lib/status.ts";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

export function loader({ context }: Route.LoaderArgs) {
  return { profiles: statusOf(context).profiles.length };
}

export const meta: Route.MetaFunction = () => [{ title: "About | Settings | darius" }];

export default function SettingsAbout({ loaderData }: Route.ComponentProps): React.ReactNode {
  const root = useRouteLoaderData<typeof rootLoader>("root");
  const profiles = loaderData.profiles;
  return (
    <div className="st-body">
      <SettingsCard title="This machine">
        <SettingRow label="Machine" help="The computer that serves this page.">
          <span className="st-value">{root === undefined ? undefined : <EntityLink kind="machine" name={root.host} to={href({ to: "machine", host: root.host })} />}</span>
        </SettingRow>
        <SettingRow label="Version" help="The darius release on this machine.">
          <span className="st-value st-value-gem">
            <Gem size={20} busy label="Emblem loader, shown as an example" />
            darius {root?.version}
          </span>
        </SettingRow>
        <SettingRow label="Seen by" help="Who this machine thinks you are.">
          <span className="st-value">{root === undefined ? undefined : viewerWord(root.viewer)}</span>
        </SettingRow>
        <SettingRow label="Profiles" help="Named presets for starting an agent harness.">
          <Link to={href({ to: "host", page: "profiles" })} className="st-value st-value-link">
            {profiles === 0 ? "None yet" : `${profiles} ${profiles === 1 ? "profile" : "profiles"}`}
          </Link>
        </SettingRow>
        <SettingRow label="Design" help="Every atom of the app in every state: the reference for a new page.">
          <Link to={href({ to: "host", page: "kit" })} className="st-value st-value-link">
            UI kit
          </Link>
        </SettingRow>
      </SettingsCard>
    </div>
  );
}
