/**
 * Shared logger — stderr only (stdout is MCP protocol).
 * Keep this human-readable and side-effect free beyond stderr output.
 *
 * Format:  ◈ oktanaut  ›  ✖ error   message
 *                         ↳ detail (optional)
 */
import chalk from "chalk";

// ── Brand tokens ──────────────────────────────────────────────────────────────
const BRAND = `${chalk.bold.cyanBright("◈")} ${chalk.bold.cyanBright("oktanaut")}`;
const SEP   = chalk.dim("›");
const ARROW = chalk.dim("↳");
const PROGRESS_WIDTH = 20;

function formatProgressBar(current: number, total: number): { bar: string; percent: number; counts: string } {
  const safeTotal = Math.max(total, 0);
  const clampedCurrent = safeTotal > 0 ? Math.min(Math.max(current, 0), safeTotal) : 0;
  const percent = safeTotal === 0 ? 100 : Math.round((clampedCurrent / safeTotal) * 100);
  const filled = Math.round((percent / 100) * PROGRESS_WIDTH);
  const empty = PROGRESS_WIDTH - filled;
  const bar = `[${chalk.cyanBright("█".repeat(filled))}${chalk.dim("░".repeat(empty))}]`;

  return {
    bar,
    percent,
    counts: `${clampedCurrent}/${safeTotal}`,
  };
}

// ── Logger ────────────────────────────────────────────────────────────────────
export const log = {
  error: (msg: string, detail?: string) => {
    console.error(
      `${BRAND}  ${SEP}  ${chalk.red.bold("✖ error")}   ${chalk.white(msg)}` +
        (detail ? `\n              ${ARROW} ${chalk.dim(detail)}` : ""),
    );
  },
  warn: (msg: string, detail?: string) => {
    console.error(
      `${BRAND}  ${SEP}  ${chalk.yellow.bold("⚠ warn")}    ${chalk.white(msg)}` +
        (detail ? `\n              ${ARROW} ${chalk.dim(detail)}` : ""),
    );
  },
  info: (msg: string, detail?: string) => {
    console.error(
      `${BRAND}  ${SEP}  ${chalk.blue.bold("◆ info")}    ${chalk.white(msg)}` +
        (detail ? `\n              ${ARROW} ${chalk.dim(detail)}` : ""),
    );
  },
  success: (msg: string, detail?: string) => {
    console.error(
      `${BRAND}  ${SEP}  ${chalk.green.bold("✔ ok")}      ${chalk.white(msg)}` +
        (detail ? `\n              ${ARROW} ${chalk.dim(detail)}` : ""),
    );
  },
  progress: (current: number, total: number, msg: string, detail?: string) => {
    const { bar, percent, counts } = formatProgressBar(current, total);
    console.error(
      `${BRAND}  ${SEP}  ${chalk.magenta.bold("◌ progress")} ${bar} ${String(percent).padStart(3)}%  ${chalk.dim(`(${counts})`)} ${chalk.white(msg)}` +
        (detail ? `\n              ${ARROW} ${chalk.dim(detail)}` : ""),
    );
  },
};
