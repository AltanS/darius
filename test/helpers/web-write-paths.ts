/**
 * The gate's list of web write paths, as a predicate: the same test the gate makes of a shell line
 * (`callsWebWrite`, src/harness/gate.ts), so a test can ask whether one path is on the list.
 */

import { callsWebWrite } from "../../src/harness/gate.ts";

export function WEB_WRITE_CHECK(path: string): boolean {
  return callsWebWrite(`curl -X POST http://127.0.0.1:4747${path}`);
}
