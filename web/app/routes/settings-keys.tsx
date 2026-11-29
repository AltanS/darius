/**
 * Settings, Keys (0.146.0): the API keys of this machine, with the state of
 * the keys on other machines. The loader reads the key state on this tab
 * only: the root route reloads every loader each minute, and the controls
 * ask for a reload after each write. The page never receives a secret.
 */

import type { Route } from "./+types/settings-keys";
import { Keys } from "../components/keys.tsx";

export { RouteError as ErrorBoundary } from "../components/route-error.tsx";

export function loader({ context }: Route.LoaderArgs) {
  return { keys: context.keys(), canWrite: context.canWrite };
}

export const meta: Route.MetaFunction = () => [{ title: "Keys | Settings | darius" }];

export default function SettingsKeys({ loaderData }: Route.ComponentProps): React.ReactNode {
  return <Keys status={loaderData.keys} canWrite={loaderData.canWrite} />;
}
