// ============================================================================
// Shared UI module — ANSI colors, box-drawing, icons
// Auto-disabled when piped / non-TTY (graceful degradation)
// ============================================================================

const enabled = process.stderr.isTTY ?? false;
const esc = (code: string) => enabled ? code : '';

export const c = {
  reset:   esc('\x1b[0m'),
  bold:    esc('\x1b[1m'),
  dim:     esc('\x1b[2m'),
  green:   esc('\x1b[32m'),
  yellow:  esc('\x1b[33m'),
  red:     esc('\x1b[31m'),
  cyan:    esc('\x1b[36m'),
  magenta: esc('\x1b[35m'),
  white:   esc('\x1b[37m'),
  blue:    esc('\x1b[34m'),
};

export const icon = {
  ok:   `${c.green}✓${c.reset}`,
  fail: `${c.red}✗${c.reset}`,
  warn: `${c.yellow}⚠${c.reset}`,
  info: `${c.cyan}◆${c.reset}`,
  skip: `${c.dim}⏭${c.reset}`,
  dot:  `${c.dim}·${c.reset}`,
};

// ── Section boxes ──────────────────────────────────────────────────────────

export function sectionHeader(title: string): string {
  const pad = 50 - title.length - 4; // 4 = "┌─ " + " "
  const line = '─'.repeat(Math.max(pad, 2));
  return `${c.dim}┌─ ${c.reset}${c.bold}${title}${c.reset} ${c.dim}${line}┐${c.reset}`;
}

export function sectionFooter(): string {
  return `${c.dim}└${'─'.repeat(51)}┘${c.reset}`;
}

export function sectionRow(content: string): string {
  return `${c.dim}│${c.reset} ${content}`;
}

// ── Banner ─────────────────────────────────────────────────────────────────

export function banner(title: string, subtitle?: string): string {
  const inner = subtitle ? `${title} ─── ${subtitle}` : title;
  const pad = Math.max(50 - inner.length - 6, 2); // 6 = "╭─ ◉ " + " ─╮" overhead
  const lines = [
    `${c.bold}${c.cyan}╭─ ◉ ${inner} ${'─'.repeat(pad)}╮${c.reset}`,
  ];
  return lines.join('\n');
}

// ── Summary box (completion banners) ───────────────────────────────────────

export function summaryBox(title: string, rows: [string, string][]): string {
  const lines: string[] = [];
  const width = 50;

  lines.push(`${c.bold}${c.green}${'═'.repeat(width)}${c.reset}`);
  lines.push(`${c.bold}${c.green}  ${title}${c.reset}`);
  lines.push(`${c.bold}${c.green}${'═'.repeat(width)}${c.reset}`);

  for (const [label, value] of rows) {
    lines.push(`  ${c.cyan}${label.padEnd(16)}${c.reset}${value}`);
  }

  lines.push(`${c.bold}${c.green}${'═'.repeat(width)}${c.reset}`);
  return lines.join('\n');
}

// ── Verdict colors ─────────────────────────────────────────────────────────

export function verdictColor(verdict: string): string {
  const v = verdict.toUpperCase();
  if (v === 'CONFIRMED' || v === 'GROUNDED') return c.green;
  if (v === 'PROBABLE') return c.cyan;
  if (v === 'UNKNOWN' || v === 'UNGROUNDED') return c.yellow;
  if (v === 'ERROR' || v === 'ENFORCER_BLOCKED') return c.red;
  if (v === 'NO_VERDICT') return c.dim;
  return c.reset;
}

// ── Time formatting ────────────────────────────────────────────────────────

export function timeAgo(isoDate: string): string {
  const diff = Date.now() - new Date(isoDate).getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (mins < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${days}d ago`;
}
