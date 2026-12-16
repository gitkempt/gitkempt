import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { GitHubClient } from './github.js';
import { scan, DEFAULTS } from './scan.js';
import { renderTerminal, colors } from './report/terminal.js';
import { renderHtml } from './report/html.js';
import { renderMarkdown } from './report/markdown.js';

const HELP = `gitkempt - keep your GitHub tidy

Usage
  gitkempt <org | user | owner/repo> [options]

Examples
  gitkempt my-org
  gitkempt octocat --out ./report
  gitkempt my-org/api --json report.json --no-html

Auth
  Reads a token from GITHUB_TOKEN or GH_TOKEN, or from the GitHub CLI
  ("gh auth token") if you are logged in. A read-only fine-grained token is
  enough; see docs/PERMISSIONS.md. Public repos work without a token, but
  GitHub limits anonymous use to 60 requests an hour.

Output
  --out <dir>             Where to write the HTML report (default: gitkempt-report)
  --no-html               Don't write the HTML report
  --json <file>           Also write the full report as JSON ("-" for stdout)
  --quiet                 Only print the score line
  --fail-under <score>    Exit with code 2 if the score is below this (for CI)
  --no-color              Disable colors (also honours NO_COLOR)
  --log-requests          Print every API request (method and URL) to stderr

Thresholds (days)
  --branch-days <n>       Unmerged branch is stale after n days (default ${DEFAULTS.branchStaleDays})
  --pr-days <n>           Open PR is abandoned after n idle days (default ${DEFAULTS.prStaleDays})
  --issue-days <n>        Open issue is a zombie after n idle days (default ${DEFAULTS.issueStaleDays})
  --repo-days <n>         Repo is stale after n days without pushes (default ${DEFAULTS.repoStaleDays})
  --inactive-days <n>     Person is inactive after n days (default ${DEFAULTS.inactiveDays})
  --secret-days <n>       Secret should be rotated after n days (default ${DEFAULTS.secretRotateDays})
  --fail-streak <n>       Workflow is broken after n failed runs in a row (default ${DEFAULTS.failStreak})

Scope
  --include-forks         Also scan forks
  --include-archived      Also scan archived repos
  --max-repos <n>         Scan at most n repos (default ${DEFAULTS.maxRepos})

gitkempt never changes anything on GitHub. It only reads, and writes the
report to your disk.

  -h, --help              Show this help
  -v, --version           Show version
`;

const num = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a non-negative number`);
  return n;
};

export function findToken(env = process.env) {
  if (env.GITHUB_TOKEN) return { token: env.GITHUB_TOKEN, source: 'GITHUB_TOKEN' };
  if (env.GH_TOKEN) return { token: env.GH_TOKEN, source: 'GH_TOKEN' };
  try {
    const t = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    if (t) return { token: t, source: 'gh auth token' };
  } catch {
    /* gh not installed or not logged in */
  }
  return { token: null, source: null };
}

async function version() {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, client } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      out: { type: 'string' },
      'no-html': { type: 'boolean' },
      json: { type: 'string' },
      quiet: { type: 'boolean', short: 'q' },
      'fail-under': { type: 'string' },
      'no-color': { type: 'boolean' },
      'log-requests': { type: 'boolean' },
      'branch-days': { type: 'string' },
      'pr-days': { type: 'string' },
      'issue-days': { type: 'string' },
      'repo-days': { type: 'string' },
      'inactive-days': { type: 'string' },
      'secret-days': { type: 'string' },
      'fail-streak': { type: 'string' },
      'include-forks': { type: 'boolean' },
      'include-archived': { type: 'boolean' },
      'max-repos': { type: 'string' },
    },
  });

  if (values.help) {
    stdout.write(HELP);
    return 0;
  }
  const v = await version();
  if (values.version) {
    stdout.write(`${v}\n`);
    return 0;
  }
  if (positionals.length !== 1) {
    stderr.write(HELP);
    return 1;
  }

  const useColor = !values['no-color'] && !env.NO_COLOR && Boolean(stdout.isTTY);
  const c = colors(useColor);
  const opts = Object.fromEntries(
    Object.entries({
      branchStaleDays: num(values['branch-days'], 'branch-days'),
      prStaleDays: num(values['pr-days'], 'pr-days'),
      issueStaleDays: num(values['issue-days'], 'issue-days'),
      repoStaleDays: num(values['repo-days'], 'repo-days'),
      inactiveDays: num(values['inactive-days'], 'inactive-days'),
      secretRotateDays: num(values['secret-days'], 'secret-days'),
      failStreak: num(values['fail-streak'], 'fail-streak'),
      maxRepos: num(values['max-repos'], 'max-repos'),
      includeForks: values['include-forks'],
      includeArchived: values['include-archived'],
      version: v,
    }).filter(([, x]) => x !== undefined),
  );
  const failUnder = num(values['fail-under'], 'fail-under');

  if (!client) {
    const { token, source } = findToken(env);
    if (!token) stderr.write(c.yellow('No token found: running anonymously (public data only, 60 requests/hour).\n'));
    else if (!values.quiet) stderr.write(c.dim(`Using token from ${source}. Read-only: gitkempt only sends GET requests.\n`));
    const onRequest = values['log-requests'] ? (method, url) => stderr.write(`${method} ${url}\n`) : undefined;
    client = new GitHubClient({ token, userAgent: `gitkempt/${v}`, onRequest });
  }

  const progress = (e) => {
    if (values.quiet || !stderr.isTTY) return;
    if (e.phase === 'repo') stderr.write(`\r${c.dim(`Scanning ${e.done}/${e.total}: ${e.repo}`)}\x1b[K`);
    if (e.phase === 'people') stderr.write(`\r${c.dim('Checking people and org settings...')}\x1b[K`);
  };
  const report = await scan(client, positionals[0], opts, { onProgress: progress });
  if (!values.quiet && stderr.isTTY) stderr.write('\r\x1b[K');

  if (values.json === '-') {
    stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    if (values.quiet) stdout.write(`${report.target.name}: ${report.score.value}/100 (grade ${report.score.grade}), ${report.findings.length} findings\n`);
    else stdout.write(renderTerminal(report, { color: useColor }));
    if (values.json) {
      await writeFile(values.json, JSON.stringify(report, null, 2));
      if (!values.quiet) stdout.write(`JSON report: ${values.json}\n`);
    }
  }

  if (!values['no-html']) {
    const dir = values.out ?? 'gitkempt-report';
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'index.html');
    await writeFile(file, renderHtml(report));
    if (values.json !== '-' && !values.quiet) stdout.write(`HTML report: ${file}\n`);
  }

  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, renderMarkdown(report));
  if (env.GITHUB_OUTPUT) {
    await appendFile(env.GITHUB_OUTPUT, `score=${report.score.value}\ngrade=${report.score.grade}\nfindings=${report.findings.length}\n`);
  }

  if (failUnder !== undefined && report.score.value < failUnder) {
    stderr.write(`Score ${report.score.value} is below --fail-under ${failUnder}.\n`);
    return 2;
  }
  return 0;
}
