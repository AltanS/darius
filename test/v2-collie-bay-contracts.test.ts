import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  candleToFormAsk,
  MAX_AVATAR_BYTES,
  parseOperatorMessageJson,
  validateAccent,
  validateAvatar,
  validateBadge,
  validateCanonicalDjinnId,
  WIRE_PROTOCOL_VERSION,
} from "../src/v2/contracts/collie-wire.ts";

const ROOT = join(import.meta.dirname, "..");

test("Collie Wire v2 canonical IDs, avatars, accents, and badges validate strictly", () => {
  assert.equal(WIRE_PROTOCOL_VERSION, 2);

  assert.equal(validateCanonicalDjinnId("host-1/djinn:ws_demo_master").ok, true);
  assert.equal(validateCanonicalDjinnId("host-1/djinn:../escape").ok, false);
  assert.equal(validateCanonicalDjinnId("bad id/djinn:ok").ok, false);

  assert.equal(validateAvatar({ kind: "emoji", value: "🪔" }).ok, true);
  assert.equal(validateAvatar({ kind: "icon", name: "djinn" }).ok, true);
  assert.equal(validateAvatar({ kind: "icon", name: "custom-svg" }).ok, false);
  assert.equal(
    validateAvatar({ kind: "image", mime: "image/webp", sha256: "a".repeat(64), sizeBytes: MAX_AVATAR_BYTES }).ok,
    true,
  );
  assert.equal(
    validateAvatar({ kind: "image", mime: "image/png", sha256: "a".repeat(64), sizeBytes: MAX_AVATAR_BYTES + 1 }).ok,
    false,
  );

  assert.equal(validateAccent("violet").ok, true);
  assert.equal(validateAccent("#7c3aed").ok, true);
  assert.equal(validateAccent("purple-ish").ok, false);

  assert.equal(validateBadge("demo-ws").ok, true);
  assert.equal(validateBadge("a".repeat(25)).ok, false);
  assert.equal(validateBadge("bad\nline").ok, false);
});

test("candleToFormAsk and parseOperatorMessageJson round-trip cleanly", () => {
  const ask = candleToFormAsk({
    candleId: "c_01",
    workspaceSlug: "demo-ws",
    key: "vigil:daily",
    title: "Daily check failed",
    body: "Step 1 returned exit 1.",
    severity: "high",
    owningDjinnId: "dj_master",
    options: [],
  });
  assert.equal(ask.askId, "candle:c_01");
  assert.equal(ask.kind, "candle");
  assert.equal(ask.allowFreeText, true);
  assert.equal(ask.options.length, 2);

  const msg = parseOperatorMessageJson(
    JSON.stringify({
      requestId: "req_1",
      canonicalId: "host-1/djinn:demo_master",
      operatorDevice: "phone-1",
      body: "Check why step 1 failed before changing config.",
      sentAt: "2026-12-14T10:20:00Z",
    }),
  );
  assert.equal(msg.ok, true);
});

test("Bay deploy template and guide include required sections and zero private leaks", () => {
  const toml = readFileSync(join(ROOT, "deploy/bay.toml.example"), "utf8");
  const guide = readFileSync(join(ROOT, "docs/v2/bay-deploy.md"), "utf8");

  assert.match(toml, /\[needs\.postgres\]/);
  assert.match(toml, /release\s*=/);
  assert.match(toml, /mode\s*=\s*"tailnet"/);
  assert.match(guide, /X-Tailnet-Device/);
  assert.match(guide, /25 seconds/);

  for (const text of [toml, guide]) {
    assert.doesNotMatch(text, /sk-ant-|sk-or-v1-/i);
  }
});
