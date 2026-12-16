import { AREAS, AREA_LABELS } from '../checks.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** Escape, then turn `code` spans into <code>. */
const md = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

const safeUrl = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? esc(u) : null);

const tone = (v) => (v >= 80 ? 'good' : v >= 55 ? 'warn' : 'bad');

function ring(value) {
  const r = 52;
  const circ = 2 * Math.PI * r;
  const dash = (value / 100) * circ;
  return `<svg class="ring ${tone(value)}" viewBox="0 0 120 120" role="img" aria-label="Health score ${value} out of 100">
  <circle cx="60" cy="60" r="${r}" class="track"/>
  <circle cx="60" cy="60" r="${r}" class="value" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 60 60)"/>
  <text x="60" y="58" class="num">${value}</text><text x="60" y="80" class="of">/ 100</text>
</svg>`;
}

export function renderHtml(report) {
  const { target: t, score: s } = report;
  const date = report.generatedAt.slice(0, 10);
  const sevCount = (k) => report.findings.filter((f) => f.severity === k).length;

  const areaCards = AREAS.map((a) => {
    const area = s.areas[a];
    const cov = report.coverage[a];
    if (area.skipped) {
      return `<div class="area skipped"><div class="area-name">${esc(AREA_LABELS[a])}</div><div class="area-score">n/a</div><div class="area-note">Skipped: ${esc(cov.skipped[0]?.reason ?? 'no data')}</div></div>`;
    }
    const note = area.count ? `${area.count} finding${area.count === 1 ? '' : 's'}${area.high ? `, ${area.high} high` : ''}` : 'Clean';
    const partial = cov.skipped.length ? `<div class="area-note">Partial: ${cov.skipped.length} skipped</div>` : '';
    return `<a class="area ${tone(area.score)}" href="#area-${a}"><div class="area-name">${esc(AREA_LABELS[a])}</div><div class="area-score">${area.score}</div><div class="meter"><span style="width:${area.score}%"></span></div><div class="area-note">${note}</div>${partial}</a>`;
  }).join('\n');

  const sections = AREAS.map((a) => {
    const list = report.findings.filter((f) => f.area === a);
    const cov = report.coverage[a];
    const skippedNote = cov.skipped.length
      ? `<details class="coverage"><summary>${cov.skipped.length} ${cov.skipped.length === 1 ? 'place' : 'places'} could not be checked</summary><ul>${cov.skipped
          .map((x) => `<li>${x.repo ? `<b>${esc(x.repo)}</b>: ` : ''}${esc(x.reason)}</li>`)
          .join('')}</ul></details>`
      : '';
    const items = list.length
      ? `<ul class="findings">${list
          .map((f) => {
            const url = safeUrl(f.url);
            const title = url ? `<a href="${url}">${md(f.title)}</a>` : md(f.title);
            return `<li class="finding" data-sev="${f.severity}"><span class="sev ${f.severity}">${f.severity}</span><div><div class="f-title">${title}${f.repo ? ` <span class="repo">${esc(f.repo)}</span>` : ''}</div>${f.detail ? `<div class="f-detail">${md(f.detail)}</div>` : ''}${f.fix ? `<div class="f-fix">${md(f.fix)}</div>` : ''}</div></li>`;
          })
          .join('\n')}</ul>`
      : s.areas[a].skipped
        ? '<p class="empty">Not checked.</p>'
        : '<p class="empty">Nothing found.</p>';
    return `<section id="area-${a}"><h2>${esc(AREA_LABELS[a])} <span class="count">${list.length}</span></h2>${items}${skippedNote}</section>`;
  }).join('\n');

  const repoRows = report.repos
    .slice()
    .sort((a, b) => b.findings - a.findings)
    .map(
      (r) =>
        `<tr><td><a href="${safeUrl(r.url) ?? '#'}">${esc(r.name)}</a>${r.private ? ' <span class="tag">private</span>' : ''}</td><td>${esc(r.defaultBranch)}</td><td>${esc((r.pushedAt ?? '').slice(0, 10))}</td><td class="num">${r.findings}</td></tr>`,
    )
    .join('\n');

  const skipped = t.skippedRepos?.length
    ? `<p class="muted">Not scanned: ${t.skippedRepos.length} repo(s) that are forks or archived. Use <code>--include-forks</code> or <code>--include-archived</code> to include them.</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.name)} · gitkempt health report</title>
<meta name="description" content="GitHub health report for ${esc(t.name)}: score ${s.value}/100.">
<style>
:root{--bg:#f7f7f5;--card:#fff;--text:#1d1d1b;--muted:#6b6b66;--line:#e6e6e1;--good:#1f8a4c;--warn:#b7791f;--bad:#c53030;--accent:#2b59c3;--code:#f0f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--text:#ecece8;--muted:#9b9b94;--line:#2e2e2b;--good:#48bb78;--warn:#ecc94b;--bad:#fc8181;--accent:#7aa2f7;--code:#2a2a27}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1040px;margin:0 auto;padding:40px 20px 64px}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);padding:1px 5px;border-radius:4px}
header.top{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:13px;margin-bottom:24px}
header.top b{color:var(--text);letter-spacing:.02em}
.hero{display:grid;grid-template-columns:160px 1fr;gap:28px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px}
.hero h1{margin:0 0 4px;font-size:28px;line-height:1.2}
.hero .kind{color:var(--muted);font-size:14px}
.diagnosis{font-size:18px;margin:14px 0 10px}
.grade{display:inline-block;font-weight:700;border-radius:8px;padding:2px 10px;margin-right:8px;color:var(--bg)}
.grade.good{background:var(--good)}.grade.warn{background:var(--warn)}.grade.bad{background:var(--bad)}
.pills{display:flex;gap:8px;flex-wrap:wrap;font-size:13px}
.pill{border:1px solid var(--line);border-radius:999px;padding:2px 10px;color:var(--muted)}
.ring{width:150px;height:150px}.ring circle{fill:none;stroke-width:12}.ring .track{stroke:var(--line)}.ring .value{stroke-linecap:round}
.ring.good .value{stroke:var(--good)}.ring.warn .value{stroke:var(--warn)}.ring.bad .value{stroke:var(--bad)}
.ring text{fill:var(--text);text-anchor:middle}.ring .num{font-size:34px;font-weight:700}.ring .of{font-size:12px;fill:var(--muted)}
.areas{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin:20px 0 36px}
.area{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;color:var(--text)}
.area:hover{text-decoration:none;border-color:var(--muted)}
.area-name{font-size:13px;color:var(--muted)}.area-score{font-size:26px;font-weight:700}
.area.good .area-score{color:var(--good)}.area.warn .area-score{color:var(--warn)}.area.bad .area-score{color:var(--bad)}
.area.skipped{opacity:.65}
.meter{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:6px 0}.meter span{display:block;height:100%;background:currentColor}
.area.good .meter{color:var(--good)}.area.warn .meter{color:var(--warn)}.area.bad .meter{color:var(--bad)}
.area-note{font-size:12px;color:var(--muted)}
.filters{display:flex;gap:8px;align-items:center;margin:0 0 8px;font-size:13px;color:var(--muted)}
.filters button{font:inherit;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:999px;padding:3px 12px;cursor:pointer}
.filters button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
section{margin:28px 0}
h2{font-size:18px;margin:0 0 10px;display:flex;align-items:center;gap:8px}
.count{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 8px;font-weight:500}
.findings{list-style:none;margin:0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.finding{display:grid;grid-template-columns:64px 1fr;gap:12px;padding:12px 16px;border-top:1px solid var(--line)}
.finding:first-child{border-top:0}
.sev{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;border-radius:6px;padding:2px 0;text-align:center;height:fit-content}
.sev.high{background:color-mix(in srgb,var(--bad) 18%,transparent);color:var(--bad)}
.sev.medium{background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn)}
.sev.low{background:var(--code);color:var(--muted)}
.f-title{font-weight:600}.f-title a{color:var(--text)}
.repo{font-weight:400;font-size:12px;color:var(--muted);margin-left:6px}
.f-detail{color:var(--muted);font-size:14px}
.f-fix{font-size:14px;margin-top:2px}.f-fix::before{content:"Suggested: ";font-weight:600}
.empty{color:var(--muted);background:var(--card);border:1px dashed var(--line);border-radius:12px;padding:12px 16px;margin:0}
details.coverage{font-size:13px;color:var(--muted);margin-top:8px}details.coverage ul{margin:6px 0 0;padding-left:18px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:14px}
th,td{text-align:left;padding:8px 14px;border-top:1px solid var(--line)}th{font-size:12px;color:var(--muted);font-weight:600;border-top:0}
td.num,th.num{text-align:right}
.tag{font-size:11px;border:1px solid var(--line);border-radius:4px;padding:0 5px;color:var(--muted)}
.muted{color:var(--muted);font-size:13px}
footer{margin-top:40px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:16px}
@media (max-width:640px){.hero{grid-template-columns:1fr;text-align:center}.ring{margin:0 auto}.pills{justify-content:center}.finding{grid-template-columns:1fr}}
@media print{.filters{display:none}body{background:#fff}}
</style>
</head>
<body>
<main>
<header class="top"><b>gitkempt</b><span>GitHub health report · ${esc(date)}</span></header>

<div class="hero">
  ${ring(s.value)}
  <div>
    <h1>${safeUrl(t.url) ? `<a href="${safeUrl(t.url)}" style="color:inherit">${esc(t.name)}</a>` : esc(t.name)}</h1>
    <div class="kind">${t.kind === 'org' ? 'Organization' : t.kind === 'user' ? 'User account' : 'Repository'} · ${t.repoCount} repo${t.repoCount === 1 ? '' : 's'} scanned${t.peopleCount ? ` · ${t.peopleCount} people with access` : ''}</div>
    <p class="diagnosis"><span class="grade ${tone(s.value)}">${s.grade}</span>${esc(s.diagnosis)}</p>
    <div class="pills"><span class="pill">${sevCount('high')} high</span><span class="pill">${sevCount('medium')} medium</span><span class="pill">${sevCount('low')} low</span></div>
  </div>
</div>

<div class="areas">
${areaCards}
</div>

<div class="filters" role="group" aria-label="Filter by severity">Show:
  <button type="button" data-filter="all" aria-pressed="true">All</button>
  <button type="button" data-filter="high" aria-pressed="false">High</button>
  <button type="button" data-filter="medium" aria-pressed="false">Medium+</button>
</div>

${sections}

<section id="repos">
<h2>Repositories <span class="count">${report.repos.length}</span></h2>
<table><thead><tr><th>Repository</th><th>Default branch</th><th>Last push</th><th class="num">Findings</th></tr></thead><tbody>
${repoRows}
</tbody></table>
${skipped}
</section>

<footer>
Generated by <a href="https://github.com/gitkempt/gitkempt">gitkempt</a> ${esc(report.tool.version)} on ${esc(report.generatedAt.replace('T', ' ').slice(0, 16))} UTC with read-only API calls. Nothing was changed and no data left the machine that ran it.
Thresholds: branches ${report.options.branchStaleDays}d, PRs ${report.options.prStaleDays}d, issues ${report.options.issueStaleDays}d, repos ${report.options.repoStaleDays}d, people ${report.options.inactiveDays}d.
</footer>
</main>
<script>
document.querySelectorAll('.filters button').forEach(function (b) {
  b.addEventListener('click', function () {
    var f = b.dataset.filter;
    document.querySelectorAll('.filters button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    document.querySelectorAll('.finding').forEach(function (li) {
      var s = li.dataset.sev;
      li.hidden = !(f === 'all' || s === 'high' || (f === 'medium' && s === 'medium'));
    });
  });
});
</script>
</body>
</html>
`;
}
