/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1..10)
 * and Unicode half-block terminal renderer for `darius pair` and `darius vault push`.
 */

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

export interface RenderQrTerminalOptions {
  /** Quiet zone width in modules on every side (default 2 for monochrome, 4 in tryRenderQrTerminal). */
  readonly quietZone?: number;
  /**
   * When true (default for monochrome mode), renders light modules with foreground
   * blocks and dark modules with spaces for dark terminals. Ignored when `color: true`.
   */
  readonly invert?: boolean;
  /**
   * When true, wraps each row in explicit ANSI black-on-white (`\x1b[30;47m...\x1b[0m`)
   * so both light and dark terminal themes display crisp black modules on a white quiet zone.
   */
  readonly color?: boolean;
}

export type TryRenderQrResult =
  | { readonly ok: true; readonly rendered: string; readonly width: number; readonly quietZone: number }
  | { readonly ok: false; readonly reason: "payload_too_long" | "terminal_too_narrow"; readonly requiredColumns?: number };

interface VersionSpecM {
  readonly version: number;
  readonly totalCodewords: number;
  readonly ecPerBlock: number;
  readonly group1Blocks: number;
  readonly group1Data: number;
  readonly group2Blocks: number;
  readonly group2Data: number;
  readonly alignmentCenters: readonly number[];
}

// ISO/IEC 18004 Table 9 & Annex E for Error Correction Level M (Versions 1..10).
const VERSION_SPECS_M: readonly VersionSpecM[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, group1Blocks: 1, group1Data: 16, group2Blocks: 0, group2Data: 0, alignmentCenters: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, group1Blocks: 1, group1Data: 28, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, group1Blocks: 1, group1Data: 44, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, group1Blocks: 2, group1Data: 32, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, group1Blocks: 2, group1Data: 43, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, group1Blocks: 4, group1Data: 27, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, group1Blocks: 4, group1Data: 31, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, group1Blocks: 2, group1Data: 38, group2Blocks: 2, group2Data: 39, alignmentCenters: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, group1Blocks: 3, group1Data: 36, group2Blocks: 2, group2Data: 37, alignmentCenters: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, group1Blocks: 4, group1Data: 43, group2Blocks: 1, group2Data: 44, alignmentCenters: [6, 28, 50] },
];

const TEXT_ENCODER = new TextEncoder();

interface GfTables {
  readonly exp: Uint8Array;
  readonly log: Uint8Array;
}

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1).
function buildGfTables(): GfTables {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let val = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = val;
    log[val] = i;
    val <<= 1;
    if ((val & 0x100) !== 0) val ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    exp[i] = exp[i - 255] ?? 0;
  }
  return { exp, log };
}

const GF = buildGfTables();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF.exp[(GF.log[a] ?? 0) + (GF.log[b] ?? 0)] ?? 0;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF.exp[i] ?? 1;
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

/** Compute Reed-Solomon error correction codewords for a single block (exported for verification tests). */
export function computeReedSolomonEc(data: readonly number[], ecCount: number): readonly number[] {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = (rem[j + 1] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
    }
    rem[ecCount - 1] = gfMul(gen[ecCount] ?? 0, factor);
  }
  return [...rem];
}

function totalDataCodewords(spec: VersionSpecM): number {
  return spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;
}

function selectVersionM(byteLen: number): VersionSpecM {
  for (const spec of VERSION_SPECS_M) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const capacityBits = totalDataCodewords(spec) * 8;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= capacityBits) return spec;
  }
  throw new Error(`QR payload too long (${String(byteLen)} bytes; max 213 UTF-8 bytes for Version 10-M)`);
}

function pushBits(bits: number[], value: number, width: number): void {
  for (let i = width - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1);
  }
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpecM): number[] {
  const dataCap = totalDataCodewords(spec);
  const capBits = dataCap * 8;
  const bits: number[] = [];
  // Byte mode indicator (0100) + character count (8 bits for V1..9, 16 bits for V10).
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, spec.version <= 9 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(bits, byte, 8);
  }
  const terminatorLen = Math.min(4, capBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let cw = 0;
    for (let b = 0; b < 8; b += 1) {
      cw = (cw << 1) | (bits[i + b] ?? 0);
    }
    codewords.push(cw);
  }
  let padToggle = true;
  while (codewords.length < dataCap) {
    codewords.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }
  return codewords;
}

function interleaveCodewords(dataCodewords: readonly number[], spec: VersionSpecM): number[] {
  const dataBlocks: number[][] = [];
  const ecBlocks: (readonly number[])[] = [];
  let offset = 0;

  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const slice = dataCodewords.slice(offset, offset + spec.group1Data);
    offset += spec.group1Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const slice = dataCodewords.slice(offset, offset + spec.group2Data);
    offset += spec.group2Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
  }

  const out: number[] = [];
  const maxDataLen = Math.max(spec.group1Data, spec.group2Data);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i] ?? 0);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      if (i < block.length) out.push(block[i] ?? 0);
    }
  }
  return out;
}

function computeFormatBitsM(mask: number): number {
  // Error Correction Level M indicator is 0b00 (ISO/IEC 18004 Table 25).
  const data = (0b00 << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x1f25 << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function createGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array.from({ length: size }, () => false));
}

function setFunctionModule(
  modules: boolean[][],
  isFunction: boolean[][],
  row: number,
  col: number,
  dark: boolean,
): void {
  const mRow = modules[row];
  const fRow = isFunction[row];
  if (mRow === undefined || fRow === undefined) return;
  mRow[col] = dark;
  fRow[col] = true;
}

function drawFinderPattern(modules: boolean[][], isFunction: boolean[][], topRow: number, leftCol: number, size: number): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = topRow + dr;
      const c = leftCol + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunctionModule(modules, isFunction, r, c, inOuter && (onBorder || inCenter));
    }
  }
}

function drawAlignmentPattern(modules: boolean[][], isFunction: boolean[][], centerRow: number, centerCol: number): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(modules, isFunction, centerRow + dr, centerCol + dc, dist !== 1);
    }
  }
}

function drawFormatInfo(modules: boolean[][], isFunction: boolean[][], size: number, mask: number): void {
  const bits = computeFormatBitsM(mask);
  const topLeftCols = [0, 1, 2, 3, 4, 5, 7, 8];
  const topLeftRows = [7, 5, 4, 3, 2, 1, 0];

  for (let i = 0; i < 8; i += 1) {
    const bit = ((bits >>> (14 - i)) & 1) === 1;
    setFunctionModule(modules, isFunction, 8, topLeftCols[i] ?? 0, bit);
  }
  for (let i = 0; i < 7; i += 1) {
    const bit = ((bits >>> (6 - i)) & 1) === 1;
    setFunctionModule(modules, isFunction, topLeftRows[i] ?? 0, 8, bit);
  }
  for (let i = 0; i < 7; i += 1) {
    const bit = ((bits >>> (14 - i)) & 1) === 1;
    setFunctionModule(modules, isFunction, size - 1 - i, 8, bit);
  }
  for (let i = 0; i < 8; i += 1) {
    const bit = ((bits >>> (7 - i)) & 1) === 1;
    setFunctionModule(modules, isFunction, 8, size - 8 + i, bit);
  }
}

function drawVersionInfo(modules: boolean[][], isFunction: boolean[][], size: number, version: number): void {
  if (version < 7) return;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    setFunctionModule(modules, isFunction, a, b, dark);
    setFunctionModule(modules, isFunction, b, a, dark);
  }
}

interface FunctionPatternGrid {
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
}

function placeFunctionPatterns(spec: VersionSpecM): FunctionPatternGrid {
  const size = 17 + 4 * spec.version;
  const modules = createGrid(size);
  const isFunction = createGrid(size);

  // Timing patterns first (overwritten cleanly by finder/format where they meet).
  for (let i = 0; i < size; i += 1) {
    const dark = i % 2 === 0;
    setFunctionModule(modules, isFunction, 6, i, dark);
    setFunctionModule(modules, isFunction, i, 6, dark);
  }

  // Three finder patterns + white separators.
  drawFinderPattern(modules, isFunction, 0, 0, size);
  drawFinderPattern(modules, isFunction, 0, size - 7, size);
  drawFinderPattern(modules, isFunction, size - 7, 0, size);

  // Alignment patterns (skipping corners occupied by finders).
  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (isCorner) continue;
      drawAlignmentPattern(modules, isFunction, centers[i] ?? 0, centers[j] ?? 0);
    }
  }

  // Dark module and reserved format/version areas.
  setFunctionModule(modules, isFunction, 4 * spec.version + 9, 8, true);
  drawFormatInfo(modules, isFunction, size, 0);
  drawVersionInfo(modules, isFunction, size, spec.version);

  return { modules, isFunction };
}

function placeCodewords(modules: boolean[][], isFunction: boolean[][], codewords: readonly number[]): void {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const col = right - dc;
        if (isFunction[row]?.[col] === true) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const cw = codewords[bitIdx >>> 3] ?? 0;
          dark = ((cw >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        const mRow = modules[row];
        if (mRow !== undefined) mRow[col] = dark;
      }
    }
    upward = !upward;
  }
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function applyMask(base: readonly (readonly boolean[])[], isFunction: readonly (readonly boolean[])[], mask: number): boolean[][] {
  const size = base.length;
  const out = createGrid(size);
  for (let r = 0; r < size; r += 1) {
    const srcRow = base[r];
    const fnRow = isFunction[r];
    const dstRow = out[r];
    if (srcRow === undefined || fnRow === undefined || dstRow === undefined) continue;
    for (let c = 0; c < size; c += 1) {
      const raw = srcRow[c] === true;
      dstRow[c] = fnRow[c] === true ? raw : raw !== maskBit(mask, r, c);
    }
  }
  return out;
}

function penaltyRun(line: readonly boolean[]): number {
  let score = 0;
  let runColor = line[0] === true;
  let runLen = 1;
  for (let i = 1; i < line.length; i += 1) {
    const cur = line[i] === true;
    if (cur === runColor) {
      runLen += 1;
    } else {
      if (runLen >= 5) score += 3 + (runLen - 5);
      runColor = cur;
      runLen = 1;
    }
  }
  if (runLen >= 5) score += 3 + (runLen - 5);
  return score;
}

function penaltyFinderLike(line: readonly boolean[]): number {
  let score = 0;
  for (let i = 0; i <= line.length - 11; i += 1) {
    const a =
      line[i] === true &&
      line[i + 1] === false &&
      line[i + 2] === true &&
      line[i + 3] === true &&
      line[i + 4] === true &&
      line[i + 5] === false &&
      line[i + 6] === true &&
      line[i + 7] === false &&
      line[i + 8] === false &&
      line[i + 9] === false &&
      line[i + 10] === false;
    const b =
      line[i] === false &&
      line[i + 1] === false &&
      line[i + 2] === false &&
      line[i + 3] === false &&
      line[i + 4] === true &&
      line[i + 5] === false &&
      line[i + 6] === true &&
      line[i + 7] === true &&
      line[i + 8] === true &&
      line[i + 9] === false &&
      line[i + 10] === true;
    if (a || b) score += 40;
  }
  return score;
}

function computePenalty(modules: readonly (readonly boolean[])[]): number {
  const size = modules.length;
  let penalty = 0;
  let darkCount = 0;

  for (let r = 0; r < size; r += 1) {
    const row = modules[r] ?? [];
    penalty += penaltyRun(row) + penaltyFinderLike(row);
    for (let c = 0; c < size; c += 1) {
      if (row[c] === true) darkCount += 1;
    }
  }
  for (let c = 0; c < size; c += 1) {
    const col: boolean[] = [];
    for (let r = 0; r < size; r += 1) col.push(modules[r]?.[c] === true);
    penalty += penaltyRun(col) + penaltyFinderLike(col);
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const cur = modules[r]?.[c] === true;
      if (
        cur === (modules[r]?.[c + 1] === true) &&
        cur === (modules[r + 1]?.[c] === true) &&
        cur === (modules[r + 1]?.[c + 1] === true)
      ) {
        penalty += 3;
      }
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  penalty += k * 10;
  return penalty;
}

/** Encode a UTF-8 string (up to 213 bytes) into an ISO/IEC 18004 Level M QR matrix. */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = TEXT_ENCODER.encode(text);
  const spec = selectVersionM(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const interleaved = interleaveCodewords(dataCodewords, spec);
  const { modules: base, isFunction } = placeFunctionPatterns(spec);
  placeCodewords(base, isFunction, interleaved);

  const size = base.length;
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules: boolean[][] = base;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMask(base, isFunction, mask);
    drawFormatInfo(candidate, isFunction, size, mask);
    const score = computePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }
  drawFormatInfo(bestModules, isFunction, size, bestMask);
  return { version: spec.version, size, modules: bestModules };
}

const ANSI_BLACK_ON_WHITE = "\x1b[30;47m";
const ANSI_RESET = "\x1b[0m";

function renderMatrixLines(matrix: QrMatrix, quiet: number, invert: boolean, color: boolean): string {
  const total = matrix.size + quiet * 2;
  const isFg = (r: number, c: number): boolean => {
    const mr = r - quiet;
    const mc = c - quiet;
    const dark =
      mr >= 0 && mr < matrix.size && mc >= 0 && mc < matrix.size
        ? matrix.modules[mr]?.[mc] === true
        : false;
    if (color) return dark;
    return invert ? !dark : dark;
  };
  const padFg = color ? false : invert;

  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = color ? ANSI_BLACK_ON_WHITE : "";
    for (let c = 0; c < total; c += 1) {
      const top = isFg(r, c);
      const bottom = r + 1 < total ? isFg(r + 1, c) : padFg;
      if (top && bottom) line += "█";
      else if (top && !bottom) line += "▀";
      else if (!top && bottom) line += "▄";
      else line += " ";
    }
    if (color) line += ANSI_RESET;
    lines.push(line);
  }
  return lines.join("\n");
}

/** Render a UTF-8 string as a compact, camera-scannable Unicode half-block terminal QR code. */
export function renderQrTerminal(text: string, opts?: RenderQrTerminalOptions): string {
  const matrix = encodeQrMatrix(text);
  const quiet = Math.max(1, opts?.quietZone ?? 2);
  const invert = opts?.invert !== false;
  const color = opts?.color === true;
  return renderMatrixLines(matrix, quiet, invert, color);
}

/**
 * Width-aware, light/dark-theme-safe terminal QR renderer.
 * Uses a 4-module ISO/IEC 18004 quiet zone when terminal columns allow (falling back to 2),
 * uses explicit ANSI black-on-white unless `NO_COLOR` is set or `color: false`, and returns
 * a structured refusal instead of throwing when the pane is too narrow or URL exceeds 213 bytes.
 */
export function tryRenderQrTerminal(
  text: string,
  opts?: { readonly maxColumns?: number; readonly color?: boolean },
): TryRenderQrResult {
  let matrix: QrMatrix;
  try {
    matrix = encodeQrMatrix(text);
  } catch {
    return { ok: false, reason: "payload_too_long" };
  }

  const maxCols = opts?.maxColumns;
  let quietZone = 4;
  if (maxCols !== undefined && maxCols > 0) {
    if (maxCols >= matrix.size + 8) {
      quietZone = 4;
    } else if (maxCols >= matrix.size + 4) {
      quietZone = 2;
    } else {
      return { ok: false, reason: "terminal_too_narrow", requiredColumns: matrix.size + 4 };
    }
  }

  const noColor = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "";
  const color = opts?.color ?? !noColor;
  const rendered = renderMatrixLines(matrix, quietZone, true, color);
  return {
    ok: true,
    rendered,
    width: matrix.size + quietZone * 2,
    quietZone,
  };
}
