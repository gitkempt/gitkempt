import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan } from '../src/scan.js';
import { renderHtml } from '../src/report/html.js';
import { renderTerminal } from '../src/report/terminal.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { FakeGitHub, NOW } from './fake-github.js';

const run = async (target = 'acme', opts = {}) => {
  const client = new FakeGitHub();
  const report = await scan(client, target, opts, { now: NOW });
  return { report, client };
};
const titles = (report, area) => report.findings.filter((f) => f.area === area).map((f) => f.title);

test('resolves an org and skips forks and archived repos', async () => {
  const { report } = await run();
  assert.equal(report.target.kind, 'org');
  assert.deepEqual(report.repos.map((r) => r.name), ['acme/api', 'acme/web', 'acme/legacy']);
  assert.deepEqual(report.target.skippedRepos.map((r) => r.reason).sort(), ['archived', 'fork']);
});

test('flags stale repos', async () => {
  const { report } = await run();
  assert.deepEqual(titles(report, 'repos'), ['No pushes in 700 days']);
});

test('finds merged, squash-merged and stale branches, ignoring ones with open PRs', async () => {
  const { report } = await run();
  const t = titles(report, 'branches');
  assert.ok(t.includes('Branch `feature/done` is already merged'));
  assert.ok(t.includes('Branch `feature/squashed` is already merged'));
  assert.ok(t.some((x) => x.startsWith('Branch `spike/old-idea` untouched for 400 days')));
  assert.ok(!t.some((x) => x.includes('feature/wip')), 'branch with open PR is not flagged');
  assert.ok(!t.some((x) => x.includes('main')));
  assert.ok(!t.some((x) => x.includes('just-created')), 'a fresh branch identical to main is not "merged"');
});

test('finds abandoned PRs and groups zombie issues', async () => {
  const { report } = await run();
  assert.deepEqual(titles(report, 'pulls').sort(), ['PR #12 idle for 45 days', 'PR #15 idle for 120 days']);
  const issues = report.findings.filter((f) => f.area === 'issues');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].count, 7, 'pull requests in the issues list are ignored');
});

test('finds failing workflows, deprecated actions, retired runners and commands', async () => {
  const { report } = await run();
  const t = titles(report, 'workflows');
  assert.ok(t.includes('Workflow "Deploy" failed its last 4 runs'), 'cancelled runs do not break the streak');
  assert.ok(!t.some((x) => x.includes('"CI" failed')), 'CI recovered');
  assert.ok(t.includes('Outdated `actions/checkout@v3`'));
  assert.ok(t.includes('Outdated `actions/upload-artifact@v3`'));
  assert.ok(!t.includes('Outdated `actions/setup-node@v4`'));
  assert.ok(t.includes('`actions-rs/toolchain@v1` is archived'));
  assert.ok(t.includes('Runner `ubuntu-20.04` is retired in April 2025'));
  assert.ok(t.includes('Deprecated workflow command in .github/workflows/ci.yml'));
  assert.ok(t.includes('Workflow "Nightly" was disabled for inactivity'));
});

test('does not call secrets unused when a workflow file could not be read', async () => {
  const client = new FakeGitHub();
  delete client.data['/repos/acme/api/contents/.github/workflows/deploy.yml'];
  const report = await scan(client, 'acme', {}, { now: NOW });
  assert.ok(!titles(report, 'secrets').includes('Secret `OLD_AWS_KEY` is not referenced by any workflow'));
});

test('finds unused and unrotated secrets, repo and org level', async () => {
  const { report } = await run();
  const t = titles(report, 'secrets');
  assert.ok(t.includes('Secret `OLD_AWS_KEY` is not referenced by any workflow'));
  assert.ok(t.includes('Secret `NPM_TOKEN` not rotated in 500 days'));
  assert.ok(!t.some((x) => x.includes('DEPLOY_KEY')), "secrets['X'] syntax counts as a reference");
  assert.ok(t.includes('Org secret `SLACK_WEBHOOK` is not used by any repo that can see it'));
  assert.ok(t.includes('Org secret `ORG_SHARED` is shared with every repo'));
});

test('finds inactive people, admins and outside collaborators rank higher', async () => {
  const { report } = await run();
  const people = report.findings.filter((f) => f.area === 'people');
  assert.deepEqual(people.map((p) => p.login).sort(), ['contractor', 'ghost-admin', 'quiet']);
  assert.equal(people.find((p) => p.login === 'ghost-admin').severity, 'medium');
  assert.equal(people.find((p) => p.login === 'quiet').severity, 'low');
});

test('reports coverage honestly when the token lacks permissions', async () => {
  const { report } = await run();
  const skipped = report.coverage.secrets.skipped.map((s) => s.repo);
  assert.ok(skipped.includes('acme/web'));
  assert.equal(report.score.areas.secrets.skipped, false, 'partial coverage still scores the area');
});

test('single repo target only scans that repo and its collaborators', async () => {
  const client = new FakeGitHub();
  client.data['/repos/acme/api/collaborators'] = [
    { login: 'acme', permissions: { admin: true } },
    { login: 'dana', role_name: 'write' },
    { login: 'old-friend', role_name: 'read' },
  ];
  const report = await scan(client, 'acme/api', {}, { now: NOW });
  assert.equal(report.target.kind, 'repo');
  assert.equal(report.repos.length, 1);
  assert.deepEqual(report.findings.filter((f) => f.area === 'people').map((f) => f.login), ['old-friend']);
  assert.ok(!titles(report, 'secrets').some((t) => t.startsWith('Org secret')));
});

test('accepts github.com URLs as targets', async () => {
  const client = new FakeGitHub();
  const report = await scan(client, 'https://github.com/acme/api/', {}, { now: NOW });
  assert.equal(report.target.name, 'acme/api');
});

test('scores, sorts by severity and never makes write calls', async () => {
  const { report, client } = await run();
  assert.ok(report.score.value > 0 && report.score.value < 100);
  assert.match(report.score.grade, /^[A-F]$/);
  const sev = report.findings.map((f) => f.severity);
  assert.deepEqual(sev, [...sev].sort((a, b) => ['high', 'medium', 'low'].indexOf(a) - ['high', 'medium', 'low'].indexOf(b)));
  assert.ok(client.calls.every(([m]) => m === 'GET'));
});

test('thresholds are configurable', async () => {
  const { report } = await run('acme', { prStaleDays: 100 });
  assert.deepEqual(titles(report, 'pulls'), ['PR #15 idle for 120 days']);
});

test('renders HTML, terminal and markdown reports, escaping untrusted text', async () => {
  const client = new FakeGitHub();
  client.data['/repos/acme/api/pulls?state=open'][0].title = '<img src=x onerror=alert(1)>';
  const report = await scan(client, 'acme', {}, { now: NOW });
  const html = renderHtml(report);
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x'));
  const term = renderTerminal(report, { color: false });
  assert.match(term, /Grade [A-F]/);
  assert.match(renderMarkdown(report), /^## gitkempt: acme scored \d+\/100/);
});
