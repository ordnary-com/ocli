// Terminal output, in the manner of wrangler and cf: results go to stdout,
// everything else (status, warnings, errors, the banner) to stderr, so piping
// a command into jq or a file only ever carries the result.
import { stripVTControlCharacters } from "node:util";

declare const __VERSION__: string;
export const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "0.0.0-dev";

function colorEnabled(stream: NodeJS.WriteStream): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined) return process.env.FORCE_COLOR !== "0";
  return stream.isTTY === true;
}
const errColor = colorEnabled(process.stderr);
const outColor = colorEnabled(process.stdout);

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
};
const paint = (open: string, close: string) => (enabled: boolean) => (s: string) =>
  enabled ? `${open}${s}${close}` : s;

const palette = {
  brand: paint(rgb("#3D7BFF"), "\x1b[39m"),
  success: paint(rgb("#3A8E52"), "\x1b[39m"),
  error: paint(rgb("#D45350"), "\x1b[39m"),
  warning: paint(rgb("#BF8000"), "\x1b[39m"),
  info: paint(rgb("#3D82BB"), "\x1b[39m"),
  muted: paint(rgb("#7F7F7F"), "\x1b[39m"),
  bold: paint("\x1b[1m", "\x1b[22m"),
};
type Painter = (s: string) => string;
type Theme = Record<keyof typeof palette, Painter>;
const theme = (enabled: boolean): Theme =>
  Object.fromEntries(Object.entries(palette).map(([k, p]) => [k, p(enabled)])) as Theme;

/** Colors for text written to stderr. */
export const c = theme(errColor);
/** Colors for text written to stdout. */
export const co = theme(outColor);

const unicode = process.platform !== "win32" || Boolean(process.env.WT_SESSION);
export const sym = unicode
  ? { success: "✓", error: "✘", warning: "▲", info: "ℹ", arrow: "→", dot: "·" }
  : { success: "√", error: "×", warning: "‼", info: "i", arrow: "->", dot: "-" };

let quiet = false;
export function setQuiet(q: boolean) {
  quiet = q;
}

const err = (line = "") => process.stderr.write(line + "\n");

export const log = {
  /** Plain progress line. */
  info(msg: string) {
    if (!quiet) err(msg);
  },
  /** A finished step: "✓ Created site blog". */
  success(msg: string) {
    if (!quiet) err(`${c.success(sym.success)} ${msg}`);
  },
  /** A step that has a caveat but did not fail. */
  warn(msg: string) {
    err(`${c.warning(`${sym.warning} [WARNING]`)} ${msg}`);
  },
  /** Secondary detail under a step: "→ https://blog.site.ordnary.com". */
  step(msg: string) {
    if (!quiet) err(`${c.muted(sym.arrow)} ${msg}`);
  },
  /** A muted hint line. */
  hint(msg: string) {
    if (!quiet) err(c.muted(msg));
  },
  blank() {
    if (!quiet) err();
  },
};

/** The banner, as wrangler and cf print it: name, version, and a rule under it. */
export function banner(extra?: string) {
  if (quiet || process.env.ORDNARY_HIDE_BANNER) return;
  const text = ` ${c.brand(c.bold("ocli"))} ${c.muted(sym.dot)} ${c.muted(`v${VERSION}`)}${extra ? ` ${c.muted(sym.dot)} ${extra}` : ""}`;
  const width = stripVTControlCharacters(text).length;
  err();
  err(text);
  err(c.brand("─".repeat(width)));
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line.length <= width) {
      out.push(line);
      continue;
    }
    let cur = "";
    for (const word of line.split(/\s+/)) {
      if (!cur) cur = word;
      else if (cur.length + 1 + word.length <= width) cur += " " + word;
      else out.push(cur), (cur = word);
    }
    if (cur) out.push(cur);
  }
  return out;
}

/**
 * An error, boxed down the left edge the way cf does it:
 *
 *   ┌ Error
 *   │ No site named blog in this account.
 *   │
 *   │ Run `ocli sites list` to see your sites.
 *   └
 */
export function errorBox(message: string, hint?: string, title = "Error") {
  const bar = c.error("│");
  const width = Math.max(20, (process.stderr.columns || 80) - 2);
  const lines = ["", `${c.error("┌")} ${c.error(c.bold(title))}`];
  for (const l of wrap(message, width)) lines.push(l ? `${bar} ${c.bold(l)}` : bar);
  if (hint) {
    lines.push(bar);
    for (const l of wrap(hint, width)) lines.push(l ? `${bar} ${c.muted(l)}` : bar);
  }
  lines.push(c.error("└"));
  err(lines.join("\n"));
}

/** JSON on stdout, highlighted when stdout is a terminal (cf's output style). */
export function printJSON(value: unknown) {
  const text = JSON.stringify(value, null, 2);
  if (!outColor || text.length > 50_000) return void process.stdout.write(text + "\n");
  const hi = (hex: string) => (s: string) => `${rgb(hex)}${s}\x1b[39m`;
  const out = text
    .replace(/"((?:[^"\\]|\\.)*)":/g, (_, k) => `${hi("#3D82BB")(`"${k}"`)}:`)
    .replace(/: "((?:[^"\\]|\\.)*)"/g, (_, s) => `: ${hi("#3A8E52")(`"${s}"`)}`)
    .replace(/: (-?\d+\.?\d*(?:e[+-]?\d+)?)/g, (_, n) => `: ${hi("#BF8000")(n)}`)
    .replace(/: (true|false)/g, (_, b) => `: ${hi("#926CC1")(b)}`)
    .replace(/: (null)/g, (_, n) => `: ${co.muted(n)}`);
  process.stdout.write(out + "\n");
}

export type Column<T> = {
  header: string;
  value: (row: T) => string | number | boolean | string[] | null | undefined;
  /** Painter for the cell when stdout is a terminal. */
  color?: (value: string, row: T) => string;
  align?: "left" | "right";
};

/** A borderless table on stdout, like `wrangler d1 list` without the box. */
export function printTable<T>(rows: T[], columns: Column<T>[], empty = "Nothing here yet.") {
  if (!rows.length) {
    log.hint(empty);
    return;
  }
  const cells = rows.map((r) => columns.map((col) => fmtCell(col.value(r))));
  const widths = columns.map((col, i) => Math.max(col.header.length, ...cells.map((row) => row[i].length)));
  const pad = (s: string, i: number, painted = s) =>
    columns[i].align === "right" ? " ".repeat(widths[i] - s.length) + painted : painted + " ".repeat(widths[i] - s.length);
  const gap = "  ";
  process.stdout.write(columns.map((col, i) => pad(col.header.toUpperCase(), i, co.muted(col.header.toUpperCase()))).join(gap).trimEnd() + "\n");
  cells.forEach((row, r) => {
    const line = row.map((cell, i) => {
      const color = columns[i].color;
      return pad(cell, i, color && outColor ? color(cell, rows[r]) : cell);
    });
    process.stdout.write(line.join(gap).trimEnd() + "\n");
  });
}

/** Key/value pairs on stdout for a single resource. */
export function printFields(fields: [string, unknown][]) {
  const shown = fields.filter(([, v]) => v !== undefined && v !== null && v !== "");
  const width = Math.max(...shown.map(([k]) => k.length));
  for (const [k, v] of shown) process.stdout.write(`${co.muted(k.padEnd(width))}  ${fmtCell(v)}\n`);
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined || v === "") return "-";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "-";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Paint a status word: green for good states, yellow for pending, red for bad. */
export function statusColor(s: string): string {
  const v = s.toLowerCase();
  if (/^(live|active|ready|running|ok|healthy|online|enabled|connected|success|succeeded|verified)$/.test(v)) return co.success(s);
  if (/^(failed|error|errored|suspended|disabled|offline|canceled|cancelled|blocked)$/.test(v)) return co.error(s);
  if (/^(pending|queued|building|deploying|waiting|provisioning|initializing|preview|awaiting dns|uploading)$/.test(v)) return co.warning(s);
  return s;
}

export function formatBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

/** "3 minutes ago", for timestamps in lists. */
export function ago(iso: string | undefined | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 0) return new Date(t).toISOString().slice(0, 16).replace("T", " ");
  const units: [number, string][] = [
    [60, "second"],
    [60, "minute"],
    [24, "hour"],
    [30, "day"],
    [12, "month"],
    [Infinity, "year"],
  ];
  let n = s;
  for (const [size, name] of units) {
    if (n < size) return n <= 1 && name === "second" ? "just now" : `${n} ${name}${n === 1 ? "" : "s"} ago`;
    n = Math.floor(n / size);
  }
  return iso;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(2)} sec` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} sec`;
}

/** A one-line spinner on stderr for slow steps; silent when stderr is not a terminal. */
export function spinner(text: string) {
  if (quiet || !process.stderr.isTTY) return { update(_t: string) {}, stop() {} };
  const frames = unicode ? ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] : ["-", "\\", "|", "/"];
  let i = 0;
  let current = text;
  const draw = () => process.stderr.write(`\r\x1b[2K${c.brand(frames[i++ % frames.length])} ${current}`);
  draw();
  const timer = setInterval(draw, 80);
  return {
    update(t: string) {
      current = t;
    },
    stop() {
      clearInterval(timer);
      process.stderr.write("\r\x1b[2K");
    },
  };
}
