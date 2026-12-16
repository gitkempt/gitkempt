import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUses, majorOf, findRunners, findSecretRefs, inheritsSecrets, hasDynamicSecretAccess } from '../src/workflow-parse.js';
import { parseNextLink, mapLimit, GitHubClient } from '../src/github.js';
import { score, grade } from '../src/score.js';
import { findToken, main, pruneMerged } from '../src/cli.js';
import { colors } from '../src/report/terminal.js';
import { FakeGitHub } from './fake-github.js';

test('findUses parses refs and ignores local and docker actions', () => {
  const uses = findUses(`
steps:
  - uses: actions/checkout@v4
  - uses: "github/codeql-action/init@v3"
  - uses: ./local-action
  - uses: docker://alpine:3
  # - uses: actions/checkout@v1
  - name: x
    uses: org/action@0123456789abcdef
`);
  assert.deepEqual(uses.map((u) => [u.action, u.version]), [
    ['actions/checkout', 'v4'],
    ['github/codeql-action', 'v3'],
    ['org/action', '0123456789abcdef'],
  ]);
});

test('majorOf', () => {
  assert.equal(majorOf('v3'), 3);
  assert.equal(majorOf('v3.1.2'), 3);
  assert.equal(majorOf('4'), 4);
  assert.equal(majorOf('main'), null);
  assert.equal(majorOf('8f4b7f84864484a7bf31766abe9204da3cbe65b3'), null);
});

test('findRunners handles lists and quotes', () => {
  assert.deepEqual(findRunners("runs-on: [self-hosted, 'ubuntu-20.04']\n  runs-on: macos-12").map((r) => r.label), ['self-hosted', 'ubuntu-20.04', 'macos-12']);
});

test('findSecretRefs, inherit and dynamic access', () => {
  const refs = findSecretRefs('a: ${{ secrets.Foo }}\nb: ${{ secrets["BAR"] }}\n# c: ${{ secrets.COMMENTED }}');
  assert.deepEqual([...refs].sort(), ['BAR', 'FOO']);
  assert.ok(inheritsSecrets('jobs:\n  x:\n    uses: o/r/.github/workflows/w.yml@main\n    secrets: inherit\n'));
  assert.ok(hasDynamicSecretAccess('${{ secrets[matrix.name] }}'));
  assert.ok(hasDynamicSecretAccess('${{ toJSON(secrets) }}'));
  assert.ok(!hasDynamicSecretAccess('${{ secrets["X"] }}'));
});

test('parseNextLink', () => {
  const link = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"';
  assert.equal(parseNextLink(link), 'https://api.github.com/x?page=2');
  assert.equal(parseNextLink(null), null);
});

test('mapLimit keeps order and limits concurrency', async () => {
  let inFlight = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 3, 2], 2, async (x) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, x));
    inFlight--;
    return x * 2;
  });
  assert.deepEqual(out, [10, 2, 6, 4]);
  assert.equal(peak, 2);
});

test('client paginates and surfaces errors with status', async () => {
  const pages = {
    'https://api.github.com/items?per_page=100': { body: [1, 2], link: '<https://api.github.com/items?page=2>; rel="next"' },
    'https://api.github.com/items?page=2': { body: [3], link: null },
  };
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.authorization, 'Bearer t0k');
    const p = pages[url];
    if (!p) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    return new Response(JSON.stringify(p.body), { status: 200, headers: p.link ? { link: p.link } : {} });
  };
  const c = new GitHubClient({ token: 't0k', fetchImpl });
  assert.deepEqual(await c.paginate('/items'), [1, 2, 3]);
  await assert.rejects(c.get('/nope'), (e) => e.status === 404);
});

test('score caps each area and scales with repo count', () => {
  const many = Array.from({ length: 50 }, () => ({ area: 'issues', severity: 'high' }));
  const s = score(many);
  assert.equal(s.value, 85, 'one area can cost at most 15 points');
  assert.equal(s.areas.issues.score, 0);
  const few = [{ area: 'branches', severity: 'medium' }];
  assert.ok(score(few, { repoCount: 100 }).value >= score(few, { repoCount: 1 }).value);
  assert.equal(grade(95), 'A');
  assert.equal(grade(10), 'F');
});

test('findToken prefers GITHUB_TOKEN then GH_TOKEN', () => {
  assert.equal(findToken({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' }).token, 'a');
  assert.equal(findToken({ GH_TOKEN: 'b' }).token, 'b');
});

const sink = () => {
  let text = '';
  return { write: (s) => (text += s), get text() { return text; }, isTTY: false };
};

test('cli prints a report, writes files and honours --fail-under', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(`${tmpdir()}/gk-`);
  const stdout = sink();
  const stderr = sink();
  const code = await main(['acme', '--out', dir, '--json', `${dir}/r.json`, '--fail-under', '99'], {
    env: { GITHUB_STEP_SUMMARY: `${dir}/summary.md` },
    stdout,
    stderr,
    client: new FakeGitHub(),
  });
  assert.equal(code, 2);
  assert.match(stdout.text, /gitkempt health check for acme/);
  assert.match(await readFile(`${dir}/index.html`, 'utf8'), /gitkempt health report/);
  assert.equal(JSON.parse(await readFile(`${dir}/r.json`, 'utf8')).target.name, 'acme');
  assert.match(await readFile(`${dir}/summary.md`, 'utf8'), /## gitkempt/);
});

test('prune refuses without a terminal or --yes, re-checks the branch, and deletes only merged branches', async () => {
  const report = {
    findings: [
      { repo: 'acme/api', branch: 'feature/done', sha: 'a1', prunable: true },
      { repo: 'acme/api', branch: 'feature/moved', sha: 'old-sha', prunable: true },
      { repo: 'acme/api', branch: 'spike/old', prunable: false },
    ],
  };
  const client = new FakeGitHub();
  const c = colors(false);
  const out = sink();
  assert.equal(await pruneMerged(client, report, { yes: false, stdout: out, stderr: out, c, input: { isTTY: false } }), 1);
  assert.equal(client.deleted.length, 0);
  await pruneMerged(client, report, { yes: true, stdout: out, stderr: out, c });
  assert.deepEqual(client.deleted, ['/repos/acme/api/git/refs/heads/feature/done']);
  assert.match(out.text, /kept\s+feature\/moved: it changed since the scan/);
});

test('client refuses writes unless explicitly allowed', async () => {
  const methods = [];
  const fetchImpl = async (url, init) => {
    methods.push(init.method);
    return new Response(null, { status: 204 });
  };
  const c = new GitHubClient({ fetchImpl });
  await assert.rejects(c.delete('/repos/a/b/git/refs/heads/x'), /read-only/);
  await assert.rejects(c.request('POST', '/repos/a/b/issues'), /read-only/);
  await assert.rejects(c.request('PATCH', '/repos/a/b'), /read-only/);
  assert.deepEqual(methods, [], 'nothing reached the network');
  c.allowWrites();
  await c.delete('/repos/a/b/git/refs/heads/x');
  assert.deepEqual(methods, ['DELETE']);
});

test('client only talks to the GitHub API host', async () => {
  const c = new GitHubClient({ fetchImpl: async () => new Response('[]') });
  await assert.rejects(c.get('https://example.com/steal'), /only talks to/);
});

test('a full CLI scan through the real client sends only GET requests to api.github.com', async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const fake = new FakeGitHub();
  const seen = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    seen.push(`${init.method} ${u.origin}`);
    try {
      const params = Object.fromEntries(u.searchParams);
      const data = fake.lookup(decodeURIComponent(u.pathname).replace(/\/compare\/main\.\.\.(.+)$/, (m, b) => `/compare/main...${encodeURIComponent(b)}`), params);
      return new Response(JSON.stringify(data), { status: 200 });
    } catch (e) {
      return new Response(JSON.stringify({ message: e.message }), { status: e.status ?? 500 });
    }
  };
  const client = new GitHubClient({ token: 't', fetchImpl });
  const dir = await mkdtemp(`${tmpdir()}/gk-`);
  const out = sink();
  const code = await main(['acme', '--out', dir], { env: {}, stdout: out, stderr: out, client });
  assert.equal(code, 0);
  assert.ok(seen.length > 20);
  assert.deepEqual([...new Set(seen)], ['GET https://api.github.com']);
  assert.match(out.text, /Read-only: nothing was changed/);
});
