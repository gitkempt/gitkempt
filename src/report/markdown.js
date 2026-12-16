import { AREAS, AREA_LABELS } from '../checks.js';

const icon = { high: '🔴', medium: '🟠', low: '⚪' };

/** Markdown summary, used for the GitHub Actions job summary. */
export function renderMarkdown(report, { limit = 25 } = {}) {
  const s = report.score;
  const t = report.target;
  const out = [];
  out.push(`## gitkempt: ${t.name} scored ${s.value}/100 (grade ${s.grade})`);
  out.push('');
  out.push(`${s.diagnosis} Scanned ${t.repoCount} repo${t.repoCount === 1 ? '' : 's'}.`);
  out.push('');
  out.push('| Area | Score | Findings |');
  out.push('| --- | ---: | ---: |');
  for (const a of AREAS) {
    const area = s.areas[a];
    out.push(`| ${AREA_LABELS[a]} | ${area.skipped ? 'skipped' : area.score} | ${area.skipped ? '-' : area.count} |`);
  }
  const shown = report.findings.slice(0, limit);
  if (shown.length) {
    out.push('');
    out.push(`### Top findings${report.findings.length > limit ? ` (${limit} of ${report.findings.length})` : ''}`);
    out.push('');
    for (const f of shown) {
      const title = f.url ? `[${f.title}](${f.url})` : f.title;
      out.push(`- ${icon[f.severity]} ${title}${f.repo && t.kind !== 'repo' ? ` · ${f.repo}` : ''}`);
    }
  }
  const skipped = AREAS.filter((a) => report.coverage[a].skipped.length);
  if (skipped.length) {
    out.push('');
    out.push('<details><summary>Checks that could not run with this token</summary>');
    out.push('');
    for (const a of skipped) {
      const reasons = [...new Set(report.coverage[a].skipped.map((x) => x.reason))];
      out.push(`- **${AREA_LABELS[a]}**: ${reasons.join('; ')}`);
    }
    out.push('');
    out.push('See [permissions](https://github.com/gitkempt/gitkempt/blob/main/docs/PERMISSIONS.md).');
    out.push('</details>');
  }
  out.push('');
  return out.join('\n');
}
