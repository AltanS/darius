/**
 * The order's `write_root` must survive the trip through policy.json (0.155.0). The gate tests call `decide` with a
 * policy object; the hook reads the file with `parseRunPolicy`. A first end-to-end order run showed the parser dropped
 * the key, so the gate denied every write in the worktree. These tests go through the parser.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { parseRunPolicy } from "../src/cli/policy-check.ts";
import { decide } from "../src/harness/gate.ts";

const ROOT = "/work/orders/demo/o-20261130-abcd";

function policyText(extra: { write_root?: string | number }): string {
  return JSON.stringify({ v: 1, project: "demo", ritual: "order-djinn", run: "r1", mode: "act", may: [], hold: [], gate: "full", ...extra });
}

test("write_root in policy.json reaches the gate: a write inside the worktree is allowed, outside it is denied", () => {
  const policy = parseRunPolicy(policyText({ write_root: ROOT }), "policy.json");
  assert.equal(policy.write_root, ROOT);
  const inside = decide({ class: "write", name: "Write", path: `${ROOT}/NOTES.md`, cwd: ROOT }, { policy, isHeld: false });
  assert.equal(inside.verdict, "allow");
  const outside = decide({ class: "write", name: "Write", path: "/work/other/NOTES.md", cwd: ROOT }, { policy, isHeld: false });
  assert.equal(outside.verdict, "deny");
});

test("a policy.json without write_root keeps today's decision", () => {
  const policy = parseRunPolicy(policyText({}), "policy.json");
  assert.equal(policy.write_root, undefined);
  assert.equal(decide({ class: "write", name: "Write", path: `${ROOT}/NOTES.md`, cwd: ROOT }, { policy, isHeld: false }).verdict, "deny");
});

test("a write_root that is not an absolute path is an error, so the hook denies every call", () => {
  assert.throws(() => parseRunPolicy(policyText({ write_root: "relative/path" }), "policy.json"), /write_root must be an absolute path/u);
  assert.throws(() => parseRunPolicy(policyText({ write_root: 7 }), "policy.json"), /write_root must be an absolute path/u);
});
