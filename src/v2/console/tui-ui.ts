/**
 * Zero-dependency interactive TTY widgets for `darius console`:
 * - Pure ANSI styling (automatically disabled when stdout is not a TTY or NO_COLOR is set)
 * - Rounded status header banner
 * - Searchable arrow-key select picker (`promptSelect`) backed by a pure testable state machine
 * - Inline spinner (`withSpinner`) and text prompt (`promptText`)
 *
 * Non-TTY / agent callers never emit raw ANSI control sequences.
 */

export interface AnsiStyle {
  readonly enabled: boolean;
  bold(text: string): string;
  dim(text: string): string;
  cyan(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  red(text: string): string;
  magenta(text: string): string;
}

export function isTtyColorEnabled(): boolean {
  if (!process.stdout.isTTY) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR.length > 0) return false;
  return true;
}

export function createAnsiStyle(enabled: boolean = isTtyColorEnabled()): AnsiStyle {
  const wrap = (open: string, text: string): string => (enabled ? `\u001b[${open}m${text}\u001b[0m` : text);
  return {
    enabled,
    bold: (t) => wrap("1", t),
    dim: (t) => wrap("2", t),
    cyan: (t) => wrap("36", t),
    green: (t) => wrap("32", t),
    yellow: (t) => wrap("33", t),
    red: (t) => wrap("31", t),
    magenta: (t) => wrap("35", t),
  };
}

export function stripAnsi(text: string): string {
  let out = "";
  let inEsc = false;
  let inCsi = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    const code = ch.charCodeAt(0);
    if (inEsc) {
      if (!inCsi) {
        if (ch === "[") {
          inCsi = true;
        } else {
          inEsc = false;
        }
        continue;
      }
      if (code >= 0x40 && code <= 0x7e) {
        inEsc = false;
        inCsi = false;
      }
      continue;
    }
    if (code === 0x1b) {
      inEsc = true;
      inCsi = false;
      continue;
    }
    out += ch;
  }
  return out;
}

export function formatTokenCount(tokens: number | null): string {
  if (tokens === null || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const formatted = Number.isInteger(millions) ? String(millions) : millions.toFixed(1);
    return `${formatted}M ctx`;
  }
  if (tokens >= 1_000) {
    return `${String(Math.round(tokens / 1_000))}k ctx`;
  }
  return `${String(tokens)} ctx`;
}

export interface BannerRow {
  readonly label: string;
  readonly value: string;
}

/** Render a clean rounded Unicode status card for interactive terminals. */
export function renderBoxCard(title: string, rows: readonly BannerRow[], style: AnsiStyle = createAnsiStyle()): readonly string[] {
  const maxLabel = rows.reduce((acc, r) => Math.max(acc, r.label.length), 0);
  const contentLines = rows.map((row) => {
    const paddedLabel = row.label.padEnd(maxLabel + 2);
    return `  ${style.dim(paddedLabel)}${row.value}`;
  });
  const widestRow = contentLines.reduce((acc, line) => Math.max(acc, stripAnsi(line).length), 0);
  const minWidth = Math.max(58, stripAnsi(title).length + 6, widestRow + 2);
  const maxWidth = process.stdout.isTTY && process.stdout.columns > 40 ? Math.min(process.stdout.columns - 2, 92) : 84;
  const innerWidth = Math.min(minWidth, Math.max(44, maxWidth - 2));

  const titleChunk = `${style.dim("╭─")} ${style.bold(style.cyan(title))} `;
  const topDashes = Math.max(1, innerWidth + 1 - stripAnsi(titleChunk).length);
  const top = `${titleChunk}${style.dim(`${"─".repeat(topDashes)}╮`)}`;
  const bottom = style.dim(`╰${"─".repeat(innerWidth)}╯`);

  const body = contentLines.map((line) => {
    const visLen = stripAnsi(line).length;
    const pad = Math.max(0, innerWidth - visLen);
    return `${style.dim("│")}${line}${" ".repeat(pad)}${style.dim("│")}`;
  });

  return [top, ...body, bottom];
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly hint?: string;
  readonly badge?: string;
}

export interface PromptSelectOptions {
  readonly title: string;
  readonly subtitle?: string;
  readonly options: readonly SelectOption[];
  readonly filterable?: boolean;
  readonly maxVisible?: number;
  readonly initialValue?: string;
}

export interface SelectMenuState {
  readonly options: readonly SelectOption[];
  readonly filterable: boolean;
  readonly maxVisible: number;
  filter: string;
  cursor: number;
  done: boolean;
  cancelled: boolean;
  selectedValue: string | null;
}

export function createSelectMenuState(opts: PromptSelectOptions): SelectMenuState {
  const filterable = opts.filterable ?? opts.options.length > 6;
  const maxVisible = opts.maxVisible ?? 10;
  let initialCursor = 0;
  if (opts.initialValue !== undefined) {
    const idx = opts.options.findIndex((o) => o.value === opts.initialValue);
    if (idx >= 0) initialCursor = idx;
  }
  return {
    options: opts.options,
    filterable,
    maxVisible,
    filter: "",
    cursor: initialCursor,
    done: false,
    cancelled: false,
    selectedValue: null,
  };
}

export function getFilteredOptions(state: SelectMenuState): readonly SelectOption[] {
  const query = state.filter.trim().toLowerCase();
  if (query.length === 0) return state.options;
  const terms = query.split(/\s+/u).filter((t) => t.length > 0);
  return state.options.filter((opt) => {
    const hay = `${opt.value} ${opt.label} ${opt.hint ?? ""} ${opt.badge ?? ""}`.toLowerCase();
    return terms.every((term) => hay.includes(term));
  });
}

function clampCursor(state: SelectMenuState, count: number): void {
  if (count <= 0) {
    state.cursor = 0;
    return;
  }
  if (state.cursor < 0) state.cursor = count - 1;
  if (state.cursor >= count) state.cursor = 0;
}

/**
 * Pure input transition for the interactive arrow-key + filter select menu.
 * Handles arrow keys, PageUp/PageDown, vim j/k (when non-filterable),
 * live search filtering, Backspace, Enter, Esc, and Ctrl-C.
 */
export function stepSelectMenu(state: SelectMenuState, rawChunk: string): void {
  if (state.done || rawChunk.length === 0) return;

  // Bare Escape cancels immediately.
  if (rawChunk === "\u001b") {
    state.cancelled = true;
    state.done = true;
    return;
  }

  let idx = 0;
  while (idx < rawChunk.length && !state.done) {
    const rest = rawChunk.slice(idx);

    // Arrow up / down (normal & application mode) and PageUp / PageDown.
    if (rest.startsWith("\u001b[A") || rest.startsWith("\u001bOA")) {
      const count = getFilteredOptions(state).length;
      state.cursor -= 1;
      clampCursor(state, count);
      idx += 3;
      continue;
    }
    if (rest.startsWith("\u001b[B") || rest.startsWith("\u001bOB")) {
      const count = getFilteredOptions(state).length;
      state.cursor += 1;
      clampCursor(state, count);
      idx += 3;
      continue;
    }
    if (rest.startsWith("\u001b[5~")) {
      const count = getFilteredOptions(state).length;
      state.cursor = Math.max(0, state.cursor - Math.max(1, state.maxVisible - 2));
      clampCursor(state, count);
      idx += 4;
      continue;
    }
    if (rest.startsWith("\u001b[6~")) {
      const count = getFilteredOptions(state).length;
      state.cursor = Math.min(Math.max(0, count - 1), state.cursor + Math.max(1, state.maxVisible - 2));
      clampCursor(state, count);
      idx += 4;
      continue;
    }
    // Skip any other CSI escape sequence (e.g. left/right arrow or bracketed paste markers).
    if (rest.startsWith("\u001b[")) {
      let end = 2;
      while (end < rest.length) {
        const code = rest.charCodeAt(end);
        end += 1;
        if (code >= 0x40 && code <= 0x7e) break;
      }
      idx += end;
      continue;
    }

    const ch = rawChunk[idx] ?? "";
    const code = ch.charCodeAt(0);
    idx += 1;

    if (ch === "\u0003" || ch === "\u0004") {
      state.cancelled = true;
      state.done = true;
      return;
    }
    if (ch === "\r" || ch === "\n") {
      const visible = getFilteredOptions(state);
      const picked = visible[state.cursor];
      if (picked === undefined) {
        state.cancelled = true;
      } else {
        state.selectedValue = picked.value;
      }
      state.done = true;
      return;
    }
    if (ch === "\u007f" || ch === "\b") {
      if (state.filterable && state.filter.length > 0) {
        state.filter = state.filter.slice(0, -1);
        state.cursor = 0;
      }
      continue;
    }
    if (!state.filterable) {
      const count = getFilteredOptions(state).length;
      if (ch === "k") {
        state.cursor -= 1;
        clampCursor(state, count);
        continue;
      }
      if (ch === "j") {
        state.cursor += 1;
        clampCursor(state, count);
        continue;
      }
      if (ch >= "1" && ch <= "9") {
        const numIdx = Number(ch) - 1;
        const picked = getFilteredOptions(state)[numIdx];
        if (picked !== undefined) {
          state.cursor = numIdx;
          state.selectedValue = picked.value;
          state.done = true;
          return;
        }
      }
      continue;
    }
    if (code >= 0x20) {
      state.filter += ch;
      state.cursor = 0;
    }
  }
}

/** Render the current frame of a select menu as lines (pure, testable). */
export function renderSelectMenuFrame(
  opts: PromptSelectOptions,
  state: SelectMenuState,
  style: AnsiStyle = createAnsiStyle(),
): readonly string[] {
  const filtered = getFilteredOptions(state);
  const lines: string[] = [];

  lines.push(`${style.cyan("?")} ${style.bold(opts.title)}`);
  if (opts.subtitle !== undefined && opts.subtitle.length > 0) {
    lines.push(`  ${style.dim(opts.subtitle)}`);
  }
  if (state.filterable) {
    const queryDisplay = state.filter.length === 0 ? style.dim("type to filter...") : style.cyan(state.filter);
    const countLabel = style.dim(`(${String(filtered.length)}/${String(state.options.length)})`);
    lines.push(`  ${style.dim("Filter:")} ${queryDisplay} ${countLabel}`);
  }

  if (filtered.length === 0) {
    lines.push(`  ${style.yellow("No matching options. Press Backspace to clear filter or Esc to cancel.")}`);
  } else {
    const half = Math.floor(state.maxVisible / 2);
    let start = Math.max(0, state.cursor - half);
    if (start + state.maxVisible > filtered.length) {
      start = Math.max(0, filtered.length - state.maxVisible);
    }
    const end = Math.min(filtered.length, start + state.maxVisible);

    if (start > 0) {
      lines.push(`  ${style.dim(`↑ ${String(start)} more above`)}`);
    }
    for (let i = start; i < end; i += 1) {
      const item = filtered[i];
      if (item === undefined) continue;
      const active = i === state.cursor;
      const pointer = active ? style.cyan("❯") : " ";
      const badge = item.badge === undefined ? "" : ` ${style.magenta(`[${item.badge}]`)}`;
      const hint = item.hint === undefined ? "" : `  ${style.dim(item.hint)}`;
      const label = active ? style.bold(style.cyan(item.label)) : item.label;
      lines.push(`  ${pointer} ${label}${badge}${hint}`);
    }
    if (end < filtered.length) {
      lines.push(`  ${style.dim(`↓ ${String(filtered.length - end)} more below`)}`);
    }
  }

  const navHint = state.filterable
    ? "↑/↓ move · type to search · Enter select · Esc cancel"
    : "↑/↓ or j/k move · 1-9 quick pick · Enter select · Esc cancel";
  lines.push(`  ${style.dim(navHint)}`);
  return lines;
}

/** Run an inline searchable arrow-key menu directly on the TTY, returning selected value or null. */
export async function promptSelectOnTty(opts: PromptSelectOptions): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || opts.options.length === 0) {
    return null;
  }

  const style = createAnsiStyle(true);
  const state = createSelectMenuState(opts);
  const wasRaw = process.stdin.isRaw;
  let renderedLines = 0;

  const clearFrame = (): void => {
    if (renderedLines > 0) {
      process.stdout.write(`\u001b[${String(renderedLines)}A\r\u001b[J`);
      renderedLines = 0;
    }
  };

  const draw = (): void => {
    clearFrame();
    const lines = renderSelectMenuFrame(opts, state, style);
    process.stdout.write(`${lines.join("\n")}\n`);
    renderedLines = lines.length;
  };

  process.stdout.write("\u001b[?25l");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  draw();

  return new Promise<string | null>((resolve) => {
    const finish = (value: string | null): void => {
      process.stdin.off("data", onData);
      clearFrame();
      process.stdout.write("\u001b[?25h");
      if (process.stdin.isTTY) process.stdin.setRawMode(wasRaw);
      if (value === null) {
        process.stdout.write(`${style.dim(`· Cancelled ${opts.title}.`)}\n`);
      } else {
        const picked = opts.options.find((o) => o.value === value);
        process.stdout.write(`${style.green("✓")} ${style.bold(opts.title)}: ${style.cyan(picked?.label ?? value)}\n`);
      }
      resolve(value);
    };

    const onData = (chunk: Buffer): void => {
      stepSelectMenu(state, chunk.toString("utf8"));
      if (state.done) {
        finish(state.cancelled ? null : state.selectedValue);
        return;
      }
      draw();
    };

    process.stdin.on("data", onData);
  });
}

/** Run an inline plain-text prompt on a TTY (outside readline), returning entered value or null on cancel. */
export async function promptTextOnTty(label: string, defaultValue?: string): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const style = createAnsiStyle(true);
  const defHint = defaultValue !== undefined && defaultValue.length > 0 ? ` ${style.dim(`[${defaultValue}]`)}` : "";
  process.stdout.write(`${style.cyan("?")} ${style.bold(label)}${defHint}: `);

  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return new Promise<string | null>((resolve) => {
    let buffer = "";
    const cleanup = (): void => {
      process.stdin.off("data", onData);
      if (process.stdin.isTTY) process.stdin.setRawMode(wasRaw);
    };
    const onData = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      if (text === "\u001b") {
        cleanup();
        process.stdout.write("\n");
        resolve(null);
        return;
      }
      let i = 0;
      while (i < text.length) {
        const rest = text.slice(i);
        if (rest.startsWith("\u001b[")) {
          let end = 2;
          while (end < rest.length) {
            const code = rest.charCodeAt(end);
            end += 1;
            if (code >= 0x40 && code <= 0x7e) break;
          }
          i += end;
          continue;
        }
        const ch = text[i] ?? "";
        const code = ch.charCodeAt(0);
        i += 1;
        if (ch === "\u0003" || ch === "\u0004") {
          cleanup();
          process.stdout.write("\n");
          resolve(null);
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stdout.write("\n");
          const trimmed = buffer.trim();
          resolve(trimmed.length > 0 ? trimmed : (defaultValue ?? ""));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (code >= 0x20) {
          buffer += ch;
          process.stdout.write(ch);
        }
      }
    };
    process.stdin.on("data", onData);
  });
}

const SPINNER_FRAMES: readonly string[] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Display an inline Braille spinner on TTY while awaiting an async operation. */
export async function withTtySpinner<T>(message: string, work: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) return work();
  const style = createAnsiStyle(true);
  let frameIdx = 0;
  const render = (): void => {
    const frame = SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length] ?? "⠋";
    frameIdx += 1;
    process.stdout.write(`\r\u001b[2K${style.cyan(frame)} ${style.dim(message)}`);
  };
  render();
  const timer = setInterval(render, 80);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    process.stdout.write("\r\u001b[2K");
  }
}
