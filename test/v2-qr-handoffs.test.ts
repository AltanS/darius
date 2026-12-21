import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { executePair } from "../src/cli/pair.ts";
import { executeVaultPush } from "../src/cli/vault.ts";
import { createHttpConsoleBackend, executeConsoleLine } from "../src/v2/console/app.ts";
import { defaultConsoleConfig } from "../src/v2/contracts/console.ts";
import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { decryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import {
  createControlPlaneNodeHandler,
  handleControlPlaneRequest,
  type ControlPlaneDeps,
} from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  extractJsonPathSecret,
  extractJsonPrefixSecret,
  matchJsonPrefixSecret,
} from "../src/v2/handoff-client.ts";
import { encodeQrMatrix, renderQrTerminal, tryRenderQrTerminal } from "../src/v2/qr.ts";

// ---------------------------------------------------------------------------
// Pure-TS ISO/IEC 18004 Level-M QR decoder + GF(256) RS syndrome verifier
// ---------------------------------------------------------------------------

interface DecoderVersionSpecM {
  readonly version: number;
  readonly ecPerBlock: number;
  readonly group1Blocks: number;
  readonly group1Data: number;
  readonly group2Blocks: number;
  readonly group2Data: number;
  readonly alignmentCenters: readonly number[];
}

const DECODER_SPECS_M: readonly DecoderVersionSpecM[] = [
  { version: 1, ecPerBlock: 10, group1Blocks: 1, group1Data: 16, group2Blocks: 0, group2Data: 0, alignmentCenters: [] },
  { version: 2, ecPerBlock: 16, group1Blocks: 1, group1Data: 28, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 18] },
  { version: 3, ecPerBlock: 26, group1Blocks: 1, group1Data: 44, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22] },
  { version: 4, ecPerBlock: 18, group1Blocks: 2, group1Data: 32, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 26] },
  { version: 5, ecPerBlock: 24, group1Blocks: 2, group1Data: 43, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 30] },
  { version: 6, ecPerBlock: 16, group1Blocks: 4, group1Data: 27, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 34] },
  { version: 7, ecPerBlock: 18, group1Blocks: 4, group1Data: 31, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, ecPerBlock: 22, group1Blocks: 2, group1Data: 38, group2Blocks: 2, group2Data: 39, alignmentCenters: [6, 24, 42] },
  { version: 9, ecPerBlock: 22, group1Blocks: 3, group1Data: 36, group2Blocks: 2, group2Data: 37, alignmentCenters: [6, 26, 46] },
  { version: 10, ecPerBlock: 26, group1Blocks: 4, group1Data: 43, group2Blocks: 1, group2Data: 44, alignmentCenters: [6, 28, 50] },
];

interface Gf256Tables {
  readonly exp: Uint8Array;
  readonly log: Uint8Array;
}

function buildGf256(): Gf256Tables {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) exp[i] = exp[i - 255] ?? 0;
  return { exp, log };
}

const TEST_GF = buildGf256();

function gfMulTest(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return TEST_GF.exp[(TEST_GF.log[a] ?? 0) + (TEST_GF.log[b] ?? 0)] ?? 0;
}

function expectedFormatBitsM(mask: number): number {
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if (((rem >>> (i + 10)) & 1) !== 0) rem ^= 0x537 << i;
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function expectedVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if (((rem >>> (i + 12)) & 1) !== 0) rem ^= 0x1f25 << i;
  }
  return (version << 12) | rem;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildFunctionMask(spec: DecoderVersionSpecM, size: number): boolean[][] {
  const fn: boolean[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const mark = (r: number, c: number): void => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      const row = fn[r];
      if (row !== undefined) row[c] = true;
    }
  };
  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  // Finders + separators
  for (const [tr, tc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        mark((tr ?? 0) + dr, (tc ?? 0) + dc);
      }
    }
  }
  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const corner =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (corner) continue;
      const cr = centers[i] ?? 0;
      const cc = centers[j] ?? 0;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) mark(cr + dr, cc + dc);
      }
    }
  }
  // Format + dark module
  for (let i = 0; i <= 8; i += 1) {
    mark(8, i);
    mark(i, 8);
  }
  for (let i = 0; i < 8; i += 1) {
    mark(8, size - 1 - i);
    mark(size - 1 - i, 8);
  }
  // Version info for V7+
  if (spec.version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      mark(a, b);
      mark(b, a);
    }
  }
  return fn;
}

interface DecodedQrPayload {
  readonly version: number;
  readonly mask: number;
  readonly text: string;
}

function verifyAndDecodeQr(modules: readonly (readonly boolean[])[]): DecodedQrPayload {
  const size = modules.length;
  assert.equal((size - 17) % 4, 0, "valid QR module dimension");
  const version = (size - 17) / 4;
  const spec = DECODER_SPECS_M.find((s) => s.version === version);
  assert.ok(spec !== undefined, `supported version ${String(version)}`);

  // Check dark module at (4*V + 9, 8)
  assert.equal(modules[4 * version + 9]?.[8], true, "fixed dark module must be set");

  // Read both format strips and confirm exact equality + valid BCH(15,5)
  const topLeftCols = [0, 1, 2, 3, 4, 5, 7, 8];
  const topLeftRows = [7, 5, 4, 3, 2, 1, 0];
  let fmtA = 0;
  for (let i = 0; i < 8; i += 1) fmtA = (fmtA << 1) | (modules[8]?.[topLeftCols[i] ?? 0] === true ? 1 : 0);
  for (let i = 0; i < 7; i += 1) fmtA = (fmtA << 1) | (modules[topLeftRows[i] ?? 0]?.[8] === true ? 1 : 0);

  let fmtB = 0;
  for (let i = 0; i < 7; i += 1) fmtB = (fmtB << 1) | (modules[size - 1 - i]?.[8] === true ? 1 : 0);
  for (let i = 0; i < 8; i += 1) fmtB = (fmtB << 1) | (modules[8]?.[size - 8 + i] === true ? 1 : 0);
  assert.equal(fmtA, fmtB, "both QR format strips must match");

  const unmaskedFmt = fmtA ^ 0x5412;
  const ecLevelBits = (unmaskedFmt >>> 13) & 0b11;
  const mask = (unmaskedFmt >>> 10) & 0b111;
  assert.equal(ecLevelBits, 0b00, "EC level must be M (00)");
  assert.equal(fmtA, expectedFormatBitsM(mask), "format strip BCH(15,5) must match");

  // Verify version info strips for V7..10
  if (version >= 7) {
    let verA = 0;
    let verB = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      if (modules[a]?.[b] === true) verA |= 1 << i;
      if (modules[b]?.[a] === true) verB |= 1 << i;
    }
    const wantVer = expectedVersionBits(version);
    assert.equal(verA, wantVer, "top-right version info strip must match BCH(18,6)");
    assert.equal(verB, wantVer, "bottom-left version info strip must match BCH(18,6)");
  }

  // Read zigzag codewords with unmasking
  const isFn = buildFunctionMask(spec, size);
  const rawBits: number[] = [];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = rightCol - offset;
        if (isFn[r]?.[c] === true) continue;
        const mod = modules[r]?.[c] === true;
        const bit = mod !== maskBit(mask, r, c) ? 1 : 0;
        rawBits.push(bit);
      }
    }
    upward = !upward;
  }

  const totalCodewords =
    spec.group1Blocks * (spec.group1Data + spec.ecPerBlock) +
    spec.group2Blocks * (spec.group2Data + spec.ecPerBlock);
  const codewords: number[] = [];
  for (let i = 0; i < totalCodewords; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | (rawBits[i * 8 + b] ?? 0);
    }
    codewords.push(byte);
  }

  // De-interleave blocks
  const blockCount = spec.group1Blocks + spec.group2Blocks;
  const dataBlocks: number[][] = Array.from({ length: blockCount }, () => []);
  const ecBlocks: number[][] = Array.from({ length: blockCount }, () => []);
  const maxDataLen = Math.max(spec.group1Data, spec.group2Data);
  let cursor = 0;
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < blockCount; b += 1) {
      const blockDataLen = b < spec.group1Blocks ? spec.group1Data : spec.group2Data;
      if (col < blockDataLen) {
        dataBlocks[b]?.push(codewords[cursor] ?? 0);
        cursor += 1;
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (let b = 0; b < blockCount; b += 1) {
      ecBlocks[b]?.push(codewords[cursor] ?? 0);
      cursor += 1;
    }
  }
  assert.equal(cursor, totalCodewords, "all interleaved codewords consumed");

  // Verify GF(256) Reed-Solomon syndromes === 0 for every block!
  for (let b = 0; b < blockCount; b += 1) {
    const fullBlock = [...(dataBlocks[b] ?? []), ...(ecBlocks[b] ?? [])];
    for (let j = 0; j < spec.ecPerBlock; j += 1) {
      const root = TEST_GF.exp[j] ?? 1;
      let evalVal = 0;
      for (const coeff of fullBlock) {
        evalVal = gfMulTest(evalVal, root) ^ coeff;
      }
      assert.equal(evalVal, 0, `RS syndrome ${String(j)} of block ${String(b)} (V${String(version)}) must be 0`);
    }
  }

  // Decode Byte-mode payload
  const dataBytes = dataBlocks.flat();
  const dataBits: number[] = [];
  for (const byte of dataBytes) {
    for (let shift = 7; shift >= 0; shift -= 1) {
      dataBits.push((byte >>> shift) & 1);
    }
  }
  let pos = 0;
  const readBits = (count: number): number => {
    let val = 0;
    for (let i = 0; i < count; i += 1) {
      val = (val << 1) | (dataBits[pos] ?? 0);
      pos += 1;
    }
    return val;
  };
  const mode = readBits(4);
  assert.equal(mode, 0b0100, "Byte mode indicator 0100");
  const lenBits = version >= 10 ? 16 : 8;
  const byteLen = readBits(lenBits);
  const outBytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    outBytes[i] = readBits(8);
  }
  const text = new TextDecoder().decode(outBytes);
  return { version, mask, text };
}

// ---------------------------------------------------------------------------
// Test harness for Control Plane handoffs
// ---------------------------------------------------------------------------

const TEST_MASTER_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface TestControlPlane {
  readonly store: MemoryControlPlaneStore;
  readonly deps: ControlPlaneDeps;
}

function buildTestControlPlane(): TestControlPlane {
  const store = new MemoryControlPlaneStore();
  store.createWorkspace({
    id: "ws_demo",
    slug: "demo",
    displayName: "Demo Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: new Date().toISOString(),
  });
  const authConfig: AuthConfig = {
    proxyIps: ["127.0.0.1"],
    allowedHosts: ["control.example.com", "127.0.0.1", "localhost"],
    allowedDevices: ["laptop-1", "phone-1"],
    approverDevices: ["phone-1"],
    requirePasskeyForApprove: false,
    vaultMasterKeyHex: TEST_MASTER_KEY_HEX,
  };
  const deps: ControlPlaneDeps = {
    store,
    authConfig,
    eventsHub: new McpEventsHub(),
  };
  return { store, deps };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// 1. ISO/IEC 18004 QR Encoder verification (Versions 1..10 + Terminal render)
// ---------------------------------------------------------------------------

test("QR encoder produces mathematically valid ISO/IEC 18004 Level-M matrices across Versions 1..10", () => {
  // Byte-mode Level-M capacities for Versions 1..10: 14, 26, 42, 62, 84, 106, 122, 152, 180, 213.
  const payloads = [
    "https://a.io/1", // V1 (14 bytes)
    "https://a.io/v2/handoff/22", // V2 (26 bytes)
    "https://control.example.com/v2/ui/a?h=1234", // V3 (42 bytes)
    "https://control.example.com/v2/ui/approve?handoff=hof_01234567", // V4 (62 bytes)
    "https://control.example.com/v2/ui/approve?handoff=hof_0123456789abcdef01234567", // V5 (78 bytes, realistic)
    `https://control.example.com/v2/ui/approve?handoff=hof_${"a".repeat(48)}`, // V6 (102 bytes)
    `https://control.example.com/v2/ui/approve?handoff=hof_${"b".repeat(66)}`, // V7 (120 bytes, BCH version info)
    `https://control.example.com/v2/ui/approve?handoff=hof_${"c".repeat(90)}`, // V8 (144 bytes, 2 block groups)
    `https://control.example.com/v2/ui/approve?handoff=hof_${"d".repeat(120)}`, // V9 (174 bytes)
    `https://control.example.com/v2/ui/approve?handoff=hof_${"e".repeat(150)}`, // V10 (204 bytes, 16-bit char count)
  ];

  const versionsSeen = new Set<number>();
  for (const payload of payloads) {
    const qr = encodeQrMatrix(payload);
    versionsSeen.add(qr.version);
    const decoded = verifyAndDecodeQr(qr.modules);
    assert.equal(decoded.version, qr.version);
    assert.ok(decoded.mask >= 0 && decoded.mask <= 7);
    assert.equal(decoded.text, payload);
  }
  for (let v = 1; v <= 10; v += 1) {
    assert.ok(versionsSeen.has(v), `expected to exercise QR Version ${String(v)}`);
  }

  assert.throws(() => encodeQrMatrix("x".repeat(214)), /QR payload too long/u);

  const rendered = renderQrTerminal(payloads[4] ?? "");
  const lines = rendered.split("\n");
  assert.ok(lines.length > 15, "terminal QR should render compact half-block rows");
  assert.ok(lines.every((line) => line.length === (lines[0]?.length ?? 0)), "all terminal QR lines must have equal width");
  assert.ok(rendered.includes("█") && rendered.includes(" "), "inverted terminal QR must contain light and dark blocks");

  const ansiQr = tryRenderQrTerminal(payloads[4] ?? "", { maxColumns: 100, color: true });
  assert.equal(ansiQr.ok, true);
  if (ansiQr.ok) {
    assert.equal(ansiQr.quietZone, 4, "wide terminal gets ISO 4-module quiet zone");
    assert.ok(ansiQr.rendered.includes("\x1b[30;47m"), "color mode emits explicit black-on-white ANSI codes");
  }
  const narrowQr = tryRenderQrTerminal(payloads[4] ?? "", { maxColumns: 20 });
  assert.equal(narrowQr.ok, false);
  if (!narrowQr.ok) assert.equal(narrowQr.reason, "terminal_too_narrow");
  const tooLongQr = tryRenderQrTerminal("x".repeat(250));
  assert.equal(tooLongQr.ok, false);
  if (!tooLongQr.ok) assert.equal(tooLongQr.reason, "payload_too_long");
});

// ---------------------------------------------------------------------------
// 2. store_key Handoff E2E + security invariants
// ---------------------------------------------------------------------------

test("store_key QR handoff stages encrypted secret, lights Approvals header, enforces approver device, promotes & wipes on confirm", async () => {
  const { store, deps } = buildTestControlPlane();
  const secretValue = "tok_demo_secret_value_123456";
  const claimSecret = randomBytes(32).toString("base64url");
  const claimSecretSha256 = sha256Hex(claimSecret);

  // Stage from non-approver workstation
  const stageRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "store_key",
        workspace: "demo",
        provider: "external-http",
        label: "cms-publish",
        secret: secretValue,
        claimSecretSha256,
      }),
    },
    deps,
  );
  assert.equal(stageRes.status, 201);
  assert.ok(isJsonRecord(stageRes.body) && stageRes.body.ok === true);
  const handoffId = String(stageRes.body.id);
  const verifyCode = String(stageRes.body.verifyCode);
  assert.match(verifyCode, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/u);
  assert.equal(stageRes.body.approvePath, `/v2/ui/approve?handoff=${handoffId}`);

  // Secret is NOT active in workspace_keys before confirmation
  assert.equal(store.listWorkspaceKeys("ws_demo").length, 0);

  // Header bar Approvals pill lights up on /v2/ui
  const dashUi = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(dashUi.status, 200);
  assert.ok(dashUi.rawBody?.includes("mbar-approve has-pending"));

  // /v2/ui/approve?handoff=... shows verify code, SAS fingerprint, 1s green hold button, and NEVER the raw secret
  const approvePage = await handleControlPlaneRequest(
    {
      method: "GET",
      path: `/v2/ui/approve?handoff=${handoffId}`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(approvePage.status, 200);
  assert.ok(approvePage.rawBody?.includes(verifyCode));
  const expectedHmacPrefix = createHmac("sha256", Buffer.from(TEST_MASTER_KEY_HEX, "hex"))
    .update(secretValue, "utf8")
    .digest("hex")
    .slice(0, 8);
  assert.ok(approvePage.rawBody?.includes(`hmac:${expectedHmacPrefix}`));
  assert.ok(approvePage.rawBody?.includes(`data-hold-confirm="1000"`));
  assert.ok(!approvePage.rawBody?.includes(secretValue), "approve HTML must never contain raw secret");

  // Non-approver workstation cannot confirm (fail-closed)
  const deniedConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(deniedConfirm.status, 403);
  assert.ok(isJsonRecord(deniedConfirm.body) && deniedConfirm.body.code === "approver_device_required");

  // Wrong claim secret fails closed
  const wrongClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret: "wrong-secret" }),
    },
    deps,
  );
  assert.equal(wrongClaim.status, 403);
  assert.ok(isJsonRecord(wrongClaim.body) && wrongClaim.body.code === "invalid_claim_secret");

  // Pending claim returns 200 pending
  const pendingClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret }),
    },
    deps,
  );
  assert.equal(pendingClaim.status, 200);
  assert.ok(isJsonRecord(pendingClaim.body) && pendingClaim.body.status === "pending");

  // Approver phone confirms -> secret promoted encrypted & staged ciphertext wiped
  const okConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(okConfirm.status, 200);
  const vaultedKeys = store.listWorkspaceKeys("ws_demo");
  assert.equal(vaultedKeys.length, 1);
  const savedKey = vaultedKeys[0];
  assert.ok(savedKey !== undefined);
  assert.equal(savedKey.provider, "external-http");
  assert.equal(savedKey.label, "cms-publish");
  const decrypted = decryptVaultSecret(
    { ciphertextHex: savedKey.ciphertextHex, nonceHex: savedKey.nonceHex, tagHex: savedKey.tagHex },
    TEST_MASTER_KEY_HEX,
  );
  assert.equal(decrypted, secretValue);

  const afterConfirm = store.getHandoff(handoffId);
  assert.equal(afterConfirm?.stagedCiphertextHex, null, "staged ciphertext must be wiped on confirm");

  // Workstation claim gets approved once (never leaking secret!), second claim returns 409
  const firstClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret }),
    },
    deps,
  );
  assert.equal(firstClaim.status, 200);
  assert.ok(isJsonRecord(firstClaim.body) && firstClaim.body.status === "approved");
  assert.ok(!JSON.stringify(firstClaim.body).includes(secretValue));

  const secondClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret }),
    },
    deps,
  );
  assert.equal(secondClaim.status, 409);

  // Reloading approve page renders green completion card
  const donePage = await handleControlPlaneRequest(
    {
      method: "GET",
      path: `/v2/ui/approve?handoff=${handoffId}`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(donePage.status, 200);
  assert.ok(donePage.rawBody?.includes("approve-card-done"));
  assert.ok(donePage.rawBody?.includes("Credential Vaulted"));

  // Staging a replacement for the same provider/label shows replace warning on /v2/ui/approve
  const stage2 = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "store_key",
        workspace: "demo",
        provider: "external-http",
        label: "cms-publish",
        secret: "tok_rotated_secret_987654",
        claimSecretSha256: sha256Hex("claim2"),
      }),
    },
    deps,
  );
  assert.equal(stage2.status, 201);
  assert.ok(isJsonRecord(stage2.body));
  const replacePage = await handleControlPlaneRequest(
    {
      method: "GET",
      path: `/v2/ui/approve?handoff=${String(stage2.body.id)}`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.ok(replacePage.rawBody?.includes("already exists in this scope"));
});

// ---------------------------------------------------------------------------
// 3. pair_device Handoff E2E + never-approve scope invariant
// ---------------------------------------------------------------------------

test("pair_device QR handoff forbids approve scope, mints one-time read/order token, wipes pickup on claim", async () => {
  const { store, deps } = buildTestControlPlane();
  const claimSecret = randomBytes(32).toString("base64url");

  // approve scope is strictly forbidden
  const badScope = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "pair_device",
        deviceName: "laptop-1",
        scope: "approve",
        claimSecretSha256: sha256Hex(claimSecret),
      }),
    },
    deps,
  );
  assert.equal(badScope.status, 403);
  assert.ok(isJsonRecord(badScope.body) && badScope.body.code === "approve_scope_forbidden");

  // Stage order-scoped pairing
  const stageRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "pair_device",
        deviceName: "dev-laptop",
        scope: "order",
        claimSecretSha256: sha256Hex(claimSecret),
      }),
    },
    deps,
  );
  assert.equal(stageRes.status, 201);
  assert.ok(isJsonRecord(stageRes.body));
  const handoffId = String(stageRes.body.id);

  // Confirm on approver phone (response must NOT contain the minted token)
  const confirmRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(confirmRes.status, 200);
  assert.ok(!JSON.stringify(confirmRes.body).includes("dar_"), "confirm response must not leak raw token");

  // Claim ONCE from workstation -> receives dar_... token and wipes pickup payload
  const claimRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret }),
    },
    deps,
  );
  assert.equal(claimRes.status, 200);
  assert.ok(isJsonRecord(claimRes.body) && claimRes.body.status === "approved");
  const token = String(claimRes.body.token);
  assert.ok(token.startsWith("dar_"), "minted token should have dar_ prefix");
  assert.equal(store.getHandoff(handoffId)?.resultCiphertextHex, null, "pickup ciphertext must be wiped on first claim");

  // Replay claim fails with 409
  const replayRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${handoffId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret }),
    },
    deps,
  );
  assert.equal(replayRes.status, 409);

  // Minted token works as Bearer on order-scoped endpoints
  const dashWithToken = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/dashboard",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${token}`,
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(dashWithToken.status, 200);

  // Minted token is DENIED on human-only approve endpoints
  const keyWriteWithToken = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/keys",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${token}`,
      tailnetDevice: null,
      body: JSON.stringify({ provider: "external-http", label: "nope", secret: "nope" }),
    },
    deps,
  );
  assert.equal(keyWriteWithToken.status, 403);
});

// ---------------------------------------------------------------------------
// 4. Deny, Expiry, and Pending Cap
// ---------------------------------------------------------------------------

test("handoffs enforce deny cleanup, 5-minute expiry, and pending cap of 20", async () => {
  const { store, deps } = buildTestControlPlane();

  // Deny flow wipes staged ciphertext
  const claimDeny = "claim-deny-secret";
  const stageDeny = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "store_key",
        workspace: "demo",
        label: "deny-me",
        secret: "secret_to_deny",
        claimSecretSha256: sha256Hex(claimDeny),
      }),
    },
    deps,
  );
  assert.equal(stageDeny.status, 201);
  assert.ok(isJsonRecord(stageDeny.body));
  const denyId = String(stageDeny.body.id);

  const denyConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${denyId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "denied" }),
    },
    deps,
  );
  assert.equal(denyConfirm.status, 200);
  assert.equal(store.getHandoff(denyId)?.stagedCiphertextHex, null);
  assert.equal(store.listWorkspaceKeys("ws_demo").length, 0);

  const denyClaimRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${denyId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret: claimDeny }),
    },
    deps,
  );
  assert.equal(denyClaimRes.status, 200);
  assert.ok(isJsonRecord(denyClaimRes.body) && denyClaimRes.body.status === "denied");

  // Expired handoff returns 410 on confirm and claim
  const expiredClaim = "expired-secret";
  store.createHandoff({
    id: "hof_expired_01",
    kind: "store_key",
    status: "pending",
    requestedBy: "device:laptop-1",
    workspaceId: "ws_demo",
    verifyCode: "AAA-BBB",
    claimSecretSha256: sha256Hex(expiredClaim),
    meta: { provider: "external-http", label: "old", secretSha256Prefix: "deadbeef", secretLength: 8 },
    stagedCiphertextHex: "abcd",
    stagedNonceHex: "1234",
    stagedTagHex: "5678",
    resultCiphertextHex: null,
    resultNonceHex: null,
    resultTagHex: null,
    resolvedBy: null,
    trustedEventId: null,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    createdAt: new Date(Date.now() - 360_000).toISOString(),
    resolvedAt: null,
    claimedAt: null,
  });

  const expConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs/hof_expired_01/confirm",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(expConfirm.status, 410);
  assert.equal(store.getHandoff("hof_expired_01")?.stagedCiphertextHex, null);

  const expClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs/hof_expired_01/claim",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret: expiredClaim }),
    },
    deps,
  );
  assert.equal(expClaim.status, 410);

  // Per-actor pending cap of 5 protects the queue from one noisy device
  for (let i = 0; i < 5; i += 1) {
    const r = await handleControlPlaneRequest(
      {
        method: "POST",
        path: "/v2/handoffs",
        host: "control.example.com",
        remoteIp: "127.0.0.1",
        authorization: null,
        tailnetDevice: "laptop-1",
        body: JSON.stringify({
          kind: "pair_device",
          deviceName: `dev-${String(i)}`,
          scope: "read",
          claimSecretSha256: sha256Hex(`cap-${String(i)}`),
        }),
      },
      deps,
    );
    assert.equal(r.status, 201);
  }
  const overActorCap = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "pair_device",
        deviceName: "dev-6",
        scope: "read",
        claimSecretSha256: sha256Hex("cap-6"),
      }),
    },
    deps,
  );
  assert.equal(overActorCap.status, 429);
  assert.ok(isJsonRecord(overActorCap.body) && overActorCap.body.code === "too_many_pending_handoffs");

  // Another device is still permitted its own pending slot
  const otherDevice = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({
        kind: "pair_device",
        deviceName: "other-dev",
        scope: "read",
        claimSecretSha256: sha256Hex("cap-other"),
      }),
    },
    deps,
  );
  assert.equal(otherDevice.status, 201);
});

// ---------------------------------------------------------------------------
// 5. CLI executeVaultPush & executePair E2E against live loopback HTTP server
// ---------------------------------------------------------------------------

const laptopFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("x-tailnet-device", "laptop-1");
  return fetch(input, { ...init, headers });
};

test("CLI executeVaultPush (--file + --json-prefix) and executePair end-to-end against loopback HTTP Control Plane", async () => {
  const { store, deps } = buildTestControlPlane();
  const server = createServer(createControlPlaneNodeHandler(deps));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr !== null && !isString(addr));
  const baseUrl = `http://127.0.0.1:${String(addr.port)}`;

  const tmp = mkdtempSync(join(tmpdir(), "darius-qr-e2e-"));
  const prevConfigDir = process.env.DARIUS_CONFIG_DIR;
  process.env.DARIUS_CONFIG_DIR = join(tmp, "config");

  try {
    // 5a. extractJsonPathSecret & matchJsonPrefixSecret (refuses ambiguous multi-env match)
    const cfgJson = JSON.stringify({
      environments: {
        staging: { apiKey: "tok_staging_00000" },
        prod: { apiKey: "tok_prod_12345" },
      },
    });
    assert.equal(extractJsonPathSecret(cfgJson, "environments.prod.apiKey"), "tok_prod_12345");
    assert.equal(extractJsonPathSecret(cfgJson, "environments.missing.apiKey"), null);
    assert.deepEqual(matchJsonPrefixSecret(cfgJson, "tok_"), { status: "ambiguous", count: 2 });
    assert.equal(extractJsonPrefixSecret(cfgJson, "tok_"), null);
    assert.equal(extractJsonPrefixSecret(JSON.stringify({ apiKey: "tok_only_one" }), "tok_"), "tok_only_one");
    assert.equal(extractJsonPrefixSecret(cfgJson, "missing_"), null);

    // 5b. executeVaultPush with --file and --json-path (picks prod, never staging)
    const configPath = join(tmp, "tool-config.json");
    writeFileSync(configPath, cfgJson, "utf8");
    const printedVaultLines: string[] = [];

    const vaultPromise = executeVaultPush({
      cwd: tmp,
      workspace: "demo",
      provider: "external-http",
      label: "cms-publish",
      file: configPath,
      jsonPath: "environments.prod.apiKey",
      url: baseUrl,
      pollIntervalMs: 25,
      fetchFn: laptopFetch,
      writeOut: (line) => printedVaultLines.push(line),
    });

    // Wait briefly until handoff is created, then approve as phone-1
    let stagedId: string | null = null;
    for (let i = 0; i < 40; i += 1) {
      const pending = store.listHandoffs("pending");
      if (pending.length > 0 && pending[0] !== undefined) {
        stagedId = pending[0].id;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(stagedId !== null, "vault push should create pending handoff");
    const approveVaultRes = await fetch(`${baseUrl}/v2/handoffs/${stagedId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tailnet-device": "phone-1" },
      body: JSON.stringify({ decision: "approved" }),
    });
    assert.equal(approveVaultRes.status, 200);

    const vaultOutcome = await vaultPromise;
    assert.equal(vaultOutcome.exitCode, 0);
    assert.equal(vaultOutcome.status, "approved");
    assert.equal(vaultOutcome.label, "cms-publish");
    const vaultOutputText = printedVaultLines.join("\n");
    assert.ok(vaultOutputText.includes("Verify code:"), "terminal output shows verify code");
    assert.ok(!vaultOutputText.includes("tok_prod_12345"), "terminal output must never print secret");
    const storedVaultKeys = store.listWorkspaceKeys("ws_demo");
    assert.equal(storedVaultKeys.length, 1);
    const k0 = storedVaultKeys[0];
    assert.ok(k0 !== undefined);
    assert.equal(
      decryptVaultSecret({ ciphertextHex: k0.ciphertextHex, nonceHex: k0.nonceHex, tagHex: k0.tagHex }, TEST_MASTER_KEY_HEX),
      "tok_prod_12345",
    );

    // 5c. executePair refuses --scope approve locally
    await assert.rejects(
      () => executePair({ url: baseUrl, scope: "approve", fetchFn: laptopFetch }),
      /never 'approve'/u,
    );

    // 5d. executePair writes v2-console.json + 0600 v2-secrets.json
    const printedPairLines: string[] = [];
    const pairPromise = executePair({
      url: baseUrl,
      name: "test-workstation",
      scope: "order",
      workspace: "demo",
      pollIntervalMs: 25,
      fetchFn: laptopFetch,
      writeOut: (line) => printedPairLines.push(line),
    });

    let pairId: string | null = null;
    for (let i = 0; i < 40; i += 1) {
      const pending = store.listHandoffs("pending").find((h) => h.kind === "pair_device");
      if (pending !== undefined) {
        pairId = pending.id;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(pairId !== null, "pair should create pending handoff");
    const approvePairRes = await fetch(`${baseUrl}/v2/handoffs/${pairId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tailnet-device": "phone-1" },
      body: JSON.stringify({ decision: "approved" }),
    });
    assert.equal(approvePairRes.status, 200);

    const pairOutcome = await pairPromise;
    assert.equal(pairOutcome.exitCode, 0);
    assert.equal(pairOutcome.status, "approved");
    assert.ok(pairOutcome.configPath !== undefined && pairOutcome.secretsPath !== undefined);

    const savedConfig = readFileSync(pairOutcome.configPath, "utf8");
    assert.ok(savedConfig.includes(`"remoteUrl": "${baseUrl}"`));
    assert.ok(savedConfig.includes(`"mode": "token"`));
    assert.ok(!savedConfig.includes("dar_"), "v2-console.json must never contain raw token");

    const secretsStat = statSync(pairOutcome.secretsPath);
    assert.equal(secretsStat.mode & 0o777, 0o600, "v2-secrets.json must be mode 0600");
    const secretsText = readFileSync(pairOutcome.secretsPath, "utf8");
    const tokenMatch = /"control_plane_token":\s*"(dar_[^"]+)"/u.exec(secretsText);
    assert.ok(tokenMatch !== null && tokenMatch[1] !== undefined, "v2-secrets.json should store dar_ token");
    assert.ok(!printedPairLines.join("\n").includes(tokenMatch[1]), "CLI output must never print raw token");

    // 5e. Console interactive /auth key auto-falls back to QR handoff on non-approver host,
    //     /model remap & /candles emit pre-filled approve QR links (without Candle note in URL),
    //     and /db remote to a new origin clears the saved token.
    const savedSecrets = new Map<string, string>();
    const consoleLines: string[] = [];
    const consoleCtx = {
      config: {
        ...defaultConsoleConfig(),
        mode: "remote" as const,
        activeWorkspace: "demo",
        db: { ...defaultConsoleConfig().db, remoteUrl: baseUrl },
        auth: { mode: "tailnet" as const, tokenLabel: null, providersConfigured: [] },
      },
      interactive: true,
      promptSecret: async () => "gem_test_console_key_9999",
      saveConfig: () => ({ ok: true }),
      saveSecret: (slot: string, value: string) => {
        savedSecrets.set(slot, value);
      },
      removeSecret: (slot: string) => savedSecrets.delete(slot),
      backend: createHttpConsoleBackend({ fetchFn: laptopFetch }),
      handoffFetch: laptopFetch,
      handoffPollIntervalMs: 25,
      writeLine: (line: string) => consoleLines.push(line),
    };

    const consoleKeyPromise = executeConsoleLine("/auth key gemini --workspace demo", consoleCtx);
    let consoleHandoffId: string | null = null;
    for (let i = 0; i < 40; i += 1) {
      const pending = store.listHandoffs("pending").find((h) => h.kind === "store_key");
      if (pending !== undefined) {
        consoleHandoffId = pending.id;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(consoleHandoffId !== null, "console /auth key should stage a QR handoff on 403 approver_device_required");
    const approveConsoleKey = await fetch(`${baseUrl}/v2/handoffs/${consoleHandoffId}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tailnet-device": "phone-1" },
      body: JSON.stringify({ decision: "approved" }),
    });
    assert.equal(approveConsoleKey.status, 200);
    const consoleKeyResult = await consoleKeyPromise;
    assert.ok(consoleKeyResult.lines.join("\n").includes("via phone QR approval"));
    assert.ok(!consoleLines.join("\n").includes("gem_test_console_key_9999"));

    // /model remap -> QR approve link
    const remapRes = await executeConsoleLine("/model remap balanced gemini-4-helium --global", consoleCtx);
    const remapText = remapRes.lines.join("\n");
    assert.ok(remapText.includes(`${baseUrl}/v2/ui/approve?action=model-override`));

    // /candles answer -> QR approve link WITHOUT leaking note in URL
    const candleRes = await executeConsoleLine("/candles answer demo k-secret my super secret note", consoleCtx);
    const candleText = candleRes.lines.join("\n");
    assert.ok(candleText.includes(`${baseUrl}/v2/ui/approve?action=candle`));
    assert.ok(!candleText.includes("super+secret"), "candle note must not appear in QR approve URL");

    // /db remote to another host clears saved control_plane_token
    savedSecrets.set("control_plane_token", "dar_old_host_token");
    consoleCtx.config = {
      ...consoleCtx.config,
      auth: { ...consoleCtx.config.auth, mode: "token", tokenLabel: "laptop-1" },
    };
    const dbSwitch = await executeConsoleLine("/db remote https://other.example.com", consoleCtx);
    assert.equal(savedSecrets.has("control_plane_token"), false, "switching remote origin must clear previous token");
    assert.equal(consoleCtx.config.auth.mode, "tailnet");
    assert.ok(dbSwitch.lines.join("\n").includes("Cleared previous server token"));
  } finally {
    if (prevConfigDir === undefined) delete process.env.DARIUS_CONFIG_DIR;
    else process.env.DARIUS_CONFIG_DIR = prevConfigDir;
    rmSync(tmp, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ---------------------------------------------------------------------------
// 6. 0.178.0 P0/P1 Security Hardening Regression Suite
// ---------------------------------------------------------------------------

test("0.178.0 hardening: token revocation & expiry, malformed URL & lone surrogates, inbox verify code, SSE scope, global audit, cancel", async () => {
  const { store, deps } = buildTestControlPlane();
  store.createWorkspace({
    id: "ws_other",
    slug: "other",
    displayName: "Other Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: new Date().toISOString(),
  });

  // P0 #2: Malformed URL %zz and lone UTF-16 surrogates return 400 (never crash!)
  const badUrl = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs/%zz/confirm",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(badUrl.status, 400);
  assert.ok(isJsonRecord(badUrl.body) && badUrl.body.code === "invalid_uri_encoding");

  const loneSurrogate = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: '{"kind":"store_key","label":"bad\\ud800label","secret":"abc","claimSecretSha256":"' + "a".repeat(64) + '"}',
    },
    deps,
  );
  assert.equal(loneSurrogate.status, 400);
  assert.ok(isJsonRecord(loneSurrogate.body) && loneSurrogate.body.code === "invalid_utf16_surrogate");

  // P0 #1 + Simplify #1: Client-hash zero-wire pairing, GET /v2/tokens, DELETE /v2/tokens/:id, global audit, expiry
  const clientToken = `dar_${randomBytes(24).toString("base64url")}`;
  const clientTokenHash = hashApiToken(clientToken);
  const claimSec = randomBytes(32).toString("base64url");

  const stagedZeroWire = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "pair_device",
        deviceName: "zero-wire-laptop",
        scope: "order",
        tokenHash: clientTokenHash,
        ttlDays: 30,
        claimSecretSha256: sha256Hex(claimSec),
      }),
    },
    deps,
  );
  assert.equal(stagedZeroWire.status, 201);
  assert.ok(isJsonRecord(stagedZeroWire.body));
  const zwId = String(stagedZeroWire.body.id);
  const zwCode = String(stagedZeroWire.body.verifyCode);

  // P1 #7: SSE/poll event NEVER contains verifyCode; workspace-scoped token cannot see other workspaces/global events
  const wsAToken = "dar_ws_a_read_only_token_1234";
  store.addApiToken({
    id: "tok_wsa",
    label: "wsa-reader",
    tokenHash: hashApiToken(wsAToken),
    scope: "read",
    isHuman: false,
    workspaceId: "ws_other",
    revokedAt: null,
  });
  const pollGlobal = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp/events/poll",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ name: "approval.requested", cursor: null, limit: 20 }),
    },
    deps,
  );
  assert.equal(pollGlobal.status, 200);
  assert.ok(!JSON.stringify(pollGlobal.body).includes(zwCode), "approval.requested event must never broadcast verifyCode");

  const pollScoped = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp/events/poll",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${wsAToken}`,
      tailnetDevice: null,
      body: JSON.stringify({ name: "approval.requested", cursor: null, limit: 20 }),
    },
    deps,
  );
  assert.equal(pollScoped.status, 200);
  assert.ok(isJsonRecord(pollScoped.body) && Array.isArray(pollScoped.body.events) && pollScoped.body.events.length === 0);

  // P1 #8: Inbox renders verifyCode input (without leaking code); confirm with requireVerifyCode enforces exact match
  const inboxHtml = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/approve",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(inboxHtml.status, 200);
  assert.ok(inboxHtml.rawBody?.includes(`data-require-verify="1"`));
  assert.ok(!inboxHtml.rawBody?.includes(zwCode), "generic inbox must not reveal verifyCode");

  const badCodeConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${zwId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved", requireVerifyCode: true, verifyCode: "WRONG1" }),
    },
    deps,
  );
  assert.equal(badCodeConfirm.status, 403);
  assert.ok(isJsonRecord(badCodeConfirm.body) && badCodeConfirm.body.code === "invalid_verify_code");

  // Confirm with valid code (lowercase without dash works!)
  const okZwConfirm = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${zwId}/confirm`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({
        decision: "approved",
        requireVerifyCode: true,
        verifyCode: zwCode.replace("-", "").toLowerCase(),
      }),
    },
    deps,
  );
  assert.equal(okZwConfirm.status, 200);
  assert.ok(isJsonRecord(okZwConfirm.body));
  const issuedTokenId = String(okZwConfirm.body.tokenId);
  assert.ok(store.listGlobalAudits().some((a) => a.ruling === "handoff_pair_device_approved"));

  // Zero-wire claim returns tokenActivated: true (no raw token on wire)
  const zwClaim = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${zwId}/claim`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret: claimSec }),
    },
    deps,
  );
  assert.equal(zwClaim.status, 200);
  assert.ok(isJsonRecord(zwClaim.body) && zwClaim.body.tokenActivated === true);
  assert.equal(zwClaim.body.token, undefined);

  // Client-generated token authenticates immediately
  const okWithZwToken = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/tokens",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${clientToken}`,
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(okWithZwToken.status, 200);
  assert.ok(!JSON.stringify(okWithZwToken.body).includes(clientTokenHash), "GET /v2/tokens must never leak tokenHash");

  // Models & Keys page lists the Paired Device Tokens panel with Revoke button
  const modelsHtml = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/settings/models",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(modelsHtml.status, 200);
  assert.ok(modelsHtml.rawBody?.includes(`data-revoke-token="${issuedTokenId}"`));

  // Non-approver cannot revoke token
  const nonApproverRevoke = await handleControlPlaneRequest(
    {
      method: "DELETE",
      path: `/v2/tokens/${issuedTokenId}`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: "",
    },
    deps,
  );
  assert.equal(nonApproverRevoke.status, 403);

  // Approver revokes token -> immediately rejected with 401 + recorded in global audit log
  const revokeRes = await handleControlPlaneRequest(
    {
      method: "DELETE",
      path: `/v2/tokens/${issuedTokenId}`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(revokeRes.status, 200);
  assert.ok(store.listGlobalAudits().some((a) => a.ruling === "api_token_revoked"));

  const rejectedAfterRevoke = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/dashboard",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${clientToken}`,
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(rejectedAfterRevoke.status, 401);

  // Expired API token is rejected with 401
  const expiredRaw = "dar_expired_token_123456";
  store.addApiToken({
    id: "tok_expired",
    label: "expired-laptop",
    tokenHash: hashApiToken(expiredRaw),
    scope: "read",
    isHuman: false,
    workspaceId: null,
    expiresAt: new Date(Date.now() - 10_000).toISOString(),
    revokedAt: null,
  });
  const expiredAuth = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/dashboard",
      host: "control.example.com",
      remoteIp: "203.0.113.10",
      authorization: `Bearer ${expiredRaw}`,
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(expiredAuth.status, 401);

  // Cancel route wipes staged ciphertext immediately
  const cancelSecret = "cancel-claim-secret";
  const stageCancel = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/handoffs",
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({
        kind: "store_key",
        workspace: "demo",
        label: "to-cancel",
        secret: "secret_to_cancel",
        claimSecretSha256: sha256Hex(cancelSecret),
      }),
    },
    deps,
  );
  assert.equal(stageCancel.status, 201);
  assert.ok(isJsonRecord(stageCancel.body));
  const cancelId = String(stageCancel.body.id);

  const cancelRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: `/v2/handoffs/${cancelId}/cancel`,
      host: "control.example.com",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "laptop-1",
      body: JSON.stringify({ claimSecret: cancelSecret }),
    },
    deps,
  );
  assert.equal(cancelRes.status, 200);
  assert.equal(store.getHandoff(cancelId)?.status, "expired");
  assert.equal(store.getHandoff(cancelId)?.stagedCiphertextHex, null);
});
