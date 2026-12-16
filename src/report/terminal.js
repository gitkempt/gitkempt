import { AREAS, AREA_LABELS } from '../checks.js';

export function colors(enabled) {
  const wrap = (open, close) => (s) => (enabled ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
    cyan: wrap(36, 39),
  };
}

const bar = (pct, width = 20) => {
  const full = Math.round((pct / 100) * width);
  return '█'.repeat(full) + '░'.repeat(width - full);
};

export function renderTerminal(report, { color = true, limit = 15 } = {}) {
  const c = colors(color);
  const s = report.score;
  const tone = (v) => (v >= 80 ? c.green : v >= 55 ? c.yellow : c.red);
  const sev = { high: c.red('HIGH'), medium: c.yellow('MED '), low: c.dim('LOW ') };
  const lines = [];

  const t = report.target;
  lines.push('');
  lines.push(`${c.bold('gitkempt')} ${c.dim('health check for')} ${c.bold(t.name)} ${c.dim(`(${t.kind}, ${t.repoCount} repo${t.repoCount === 1 ? '' : 's'})`)}`);
  lines.push('');
  lines.push(`  ${tone(s.value)(c.bold(`${s.value}/100`))}  ${c.bold(`Grade ${s.grade}`)}  ${s.diagnosis}`);
  lines.push('');

  for (const a of AREAS) {
    const area = s.areas[a];
    const cov = report.coverage[a];
    const label = AREA_LABELS[a].padEnd(16);
    if (area.skipped) {
      lines.push(`  ${label} ${c.dim('skipped: ' + (cov.skipped[0]?.reason ?? 'no data'))}`);
      continue;
    }
    const partial = cov.skipped.length ? c.dim(` (partial, ${cov.skipped.length} skipped)`) : '';
    const count = area.count ? `${area.count} finding${area.count === 1 ? '' : 's'}` : c.green('clean');
    lines.push(`  ${label} ${tone(area.score)(bar(area.score))} ${String(area.score).padStart(3)}  ${count}${partial}`);
  }

  const shown = report.findings.slice(0, limit);
  if (shown.length) {
    lines.push('');
    lines.push(c.bold(`Top findings${report.findings.length > limit ? ` (${limit} of ${report.findings.length})` : ''}`));
    for (const f of shown) {
      const where = f.repo ? c.dim(`${f.repo}  `) : '';
      lines.push(`  ${sev[f.severity]}  ${where}${f.title.replace(/`/g, '')}`);
      if (f.fix) lines.push(`        ${c.dim('→ ' + f.fix.replace(/`/g, ''))}`);
    }
  } else {
    lines.push('');
    lines.push(c.green('  Nothing to clean up. Nice.'));
  }

  if (t.skippedRepos?.length) {
    const forks = t.skippedRepos.filter((r) => r.reason === 'fork').length;
    const archived = t.skippedRepos.filter((r) => r.reason === 'archived').length;
    lines.push('');
    lines.push(c.dim(`Not scanned: ${[forks && `${forks} fork(s)`, archived && `${archived} archived`].filter(Boolean).join(', ')} (use --include-forks / --include-archived)`));
  }
  lines.push(c.dim(`${report.apiRequests} API requests in ${(report.durationMs / 1000).toFixed(1)}s. Read-only: nothing was changed.`));
  lines.push('');
  return lines.join('\n');
}
