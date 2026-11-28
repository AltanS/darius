/**
 * The error boundary of every page: a 404 or a failure, inside the frame, under a still gem (0.98.0).
 * A read that got no answer is no failure of the page: it says "No connection." with a Retry
 * that loads the data again, never "Failed to fetch". The root boundary uses the same block.
 */

import { isRouteErrorResponse, Link, useRevalidator, useRouteError, useRouteLoaderData } from "react-router";

import type { loader as rootLoader } from "../root.tsx";
import { isNetworkError } from "../lib/connection.ts";
import { href } from "../lib/paths.ts";
import type { TermKey } from "../lib/terms.ts";
import { EmptyState } from "./atoms/empty-state.tsx";
import { StateMark } from "./atoms/state-mark.tsx";
import { Gem } from "./nav-icons.tsx";

/** The noun a 404 sentence is about ("No ritual x in workspace y."), for the icon of its empty state. */
function nounOf(text: string): TermKey {
  const found = (["ritual", "vigil", "candle", "milestone", "machine", "run"] as const).find((noun) => new RegExp(`\\b${noun}\\b`, "u").test(text.split(" in ")[0] ?? text));
  return found ?? "workspace";
}

/** "No connection." and a Retry that loads the data of this page again. */
export function NoConnection(): React.ReactNode {
  const revalidator = useRevalidator();
  return (
    <div className="stack">
      <header className="page-head">
        <Gem size={32} />
        <h1 className="page-title">No connection.</h1>
      </header>
      <p>
        <button type="button" className="st-btn st-btn-main" onClick={() => void revalidator.revalidate()} disabled={revalidator.state !== "idle"} aria-busy={revalidator.state !== "idle"}>
          Retry
        </button>
      </p>
    </div>
  );
}

interface BackProps {
  /** The scope to go back to: a workspace name, or null for all workspaces. */
  scope: string | null;
}

/** The way out of an error page: the Overview of the scope you were last in. */
function Back({ scope }: BackProps): React.ReactNode {
  return (
    <Link to={href({ to: "overview", ws: scope })} className="back">
      {`Back to ${scope ?? "All workspaces"}`}
    </Link>
  );
}

export function RouteError(): React.ReactNode {
  const error = useRouteError();
  const revalidator = useRevalidator();
  // A page outside the root loader has no last scope: it goes back to all workspaces.
  const scope = useRouteLoaderData<typeof rootLoader>("root")?.lastScope ?? null;
  if (isNetworkError(error)) return <NoConnection />;
  if (isRouteErrorResponse(error) && error.status === 404) {
    const text = error.data === undefined || error.data === null || error.data === "" ? "No page lives at this address." : String(error.data);
    return (
      <div className="stack">
        <header className="page-head">
          <Gem size={32} />
          <h1 className="page-title">Nothing here</h1>
        </header>
        <EmptyState noun={nounOf(text)} text={text} action={{ text: `Back to ${scope ?? "All workspaces"}`, to: href({ to: "overview", ws: scope }) }} />
      </div>
    );
  }
  const message = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : "Unknown error";
  return (
    <div className="stack">
      <header className="page-head">
        <Gem size={32} />
        <h1 className="page-title">This page failed</h1>
        <p>
          <StateMark state="failed" label="darius could not show this page." />
        </p>
      </header>
      <pre className="code-block">{message}</pre>
      <p className="route-error-acts">
        <button type="button" className="act-btn" onClick={() => void revalidator.revalidate()} disabled={revalidator.state !== "idle"} aria-busy={revalidator.state !== "idle"}>
          Reload
        </button>{" "}
        <Back scope={scope} />
      </p>
    </div>
  );
}
