import type { Route } from "./+types/profiles";
import { DefLine } from "../components/atoms/def-line.tsx";
import { EmptyState } from "../components/atoms/empty-state.tsx";
import { StateMark } from "../components/atoms/state-mark.tsx";
import { statusOf } from "../lib/status.ts";

const DEFAULT_PROFILE = "default";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

export function loader({ context }: Route.LoaderArgs) {
  return { profiles: statusOf(context).profiles };
}

export const meta: Route.MetaFunction = () => [{ title: "Profiles | darius" }];

export default function Profiles({ loaderData }: Route.ComponentProps): React.ReactNode {
  const { profiles } = loaderData;
  // With no profile named, darius uses the one called `default` (src/harness/profile.ts, DEFAULT_PROFILE).
  const hasDefault = profiles.some((profile) => profile.name === DEFAULT_PROFILE);
  return (
    <div>
      <header className="page-head page-head-tight">
        <h1 className="page-title">Profiles</h1>
        <p className="lede">
          How darius starts a harness for a ritual. A ritual picks a profile by name.{" "}
          {hasDefault
            ? "A ritual that names none uses the profile named default, unless its repo picks another in .darius.toml."
            : "A ritual that names none, in a repo that picks none, runs with the harness defaults: Claude Code, headless, permissions skipped, so the darius gate alone decides."}
        </p>
        <DefLine terms={["profile", "harness"]} />
      </header>
      <div className="board">
        <div className="board-main">
          {profiles.length === 0 ? (
            <EmptyState noun="ritual" text="No profile yet." command="darius profile add" />
          ) : (
            <div className="panel table-scroll">
              <table className="grid-table">
                <caption className="sr-only">Profiles, in the order they were added</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Harness</th>
                    <th scope="col">Model</th>
                    <th scope="col">Effort</th>
                    <th scope="col">Permissions</th>
                    <th scope="col">Surface</th>
                  </tr>
                </thead>
                <tbody>
                  {profiles.map((profile) => (
                    <tr key={profile.name} id={`profile-${profile.name}`} className="target-row">
                      <td>
                        <span className="font-mono">{profile.name}</span>
                        {profile.name === DEFAULT_PROFILE ? (
                          <>
                            {" "}
                            <StateMark state="quiet" label="default" tint="icon" />
                            <span className="sr-only">: used when a ritual names none</span>
                          </>
                        ) : null}
                      </td>
                      <td>{profile.harness}</td>
                      <td>{profile.model ?? <span className="text-muted">default</span>}</td>
                      <td>{profile.effort ?? <span className="text-muted">default</span>}</td>
                      <td>{profile.permissions}</td>
                      <td>{profile.surface}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
