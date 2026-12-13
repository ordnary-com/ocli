// The small joys: the mark next to whoami, QR codes for previews, the deploy
// summary, and `ocli hoist`.
import { renderUnicodeCompact } from "uqr";
import type { Command } from "../command";
import { c, formatBytes, formatDuration, log, sym } from "../ui";
import { sleep } from "./shared";

const fancy = () => Boolean(process.stderr.isTTY && process.stdout.isTTY) && !process.env.CI && !process.env.ORDNARY_HIDE_BANNER;

/** The Ordnary mark, six dots on a ring, on stderr when there is room for it. */
export function logo() {
  if (!fancy() || (process.stderr.columns ?? 0) < 60) return;
  const d = c.brand("●");
  const lines = [`   ${d}  ${d}`, ` ${d}      ${d}   ${c.bold("Ordnary Cloud")}`, `   ${d}  ${d}`, ""];
  log.info(lines.join("\n"));
}

/** A QR code for a URL, for opening a preview on a phone. */
export function qr(url: string) {
  if (!fancy() || (process.stderr.rows ?? 0) < 24) return;
  const code = renderUnicodeCompact(url, { border: 1 });
  log.blank();
  log.info(code.split("\n").map((l) => "  " + l).join("\n"));
  log.hint("  Scan to open the preview on your phone.");
}

/** The closing lines of a production deploy. */
export function deploySummary(opts: { title: string; urls: string[]; files: number; uploaded: number; bytes: number; ms: number }) {
  log.blank();
  log.info(`${c.brand("●")} ${c.bold(opts.title)}`);
  for (const u of opts.urls) log.info(`  ${c.info(u)}`);
  log.info(
    `  ${c.muted(
      [`${opts.files} file${opts.files === 1 ? "" : "s"}`, `${opts.uploaded} uploaded`, formatBytes(opts.bytes), formatDuration(opts.ms)].join(` ${sym.dot} `),
    )}`,
  );
}

function sail(height: number, sailTop: number): string[] {
  const rows: string[] = [];
  for (let y = 0; y < height; y++) {
    const i = y - sailTop;
    if (i === 0) rows.push(`      |${c.brand("\\")}`);
    else if (i > 0 && i < 4) rows.push(`      |${c.brand(" ".repeat(i) + "\\")}`);
    else if (i === 4) rows.push(`      |${c.brand("____\\")}`);
    else rows.push("      |");
  }
  rows.push(`  ${c.muted("\\___|_______/")}`, `   ${c.info("~~~~~~~~~~~~~")}`);
  return rows;
}

export const hoist: Command = {
  name: "hoist",
  hidden: true,
  summary: "Hoist the sail",
  async run() {
    const height = 10;
    if (fancy()) {
      for (let top = height - 5; top >= 0; top--) {
        const frame = sail(height, top);
        process.stderr.write(frame.join("\n") + "\n");
        await sleep(160);
        if (top) process.stderr.write(`\x1b[${frame.length}A`);
      }
    }
    log.blank();
    log.info(`${c.brand("⚑")} Halyard hoisted. Fair winds.`);
  },
};
