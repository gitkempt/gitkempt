import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUses, majorOf, findRunners, findSecretRefs, inheritsSecrets, hasDynamicSecretAccess } from '../src/workflow-parse.js';
import { parseNextLink, mapLimit, GitHubClient } from '../src/github.js';
import { score, grade } from '../src/score.js';
import { findToken, main } from '../src/cli.js';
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

test('client can only send GET: no write methods, no way to add one', async () => {
  const methods = [];
  const fetchImpl = async (url, init) => {
    methods.push(init.method);
    assert.equal(init.body, undefined, 'never sends a body');
    return new Response('[]');
  };
  const c = new GitHubClient({ fetchImpl });
  for (const m of ['request', 'delete', 'post', 'put', 'patch', 'allowWrites']) {
    assert.equal(typeof c[m], 'undefined', `client has no ${m}()`);
  }
  assert.throws(() => {
    'use strict';
    GitHubClient.prototype.delete = () => {};
  }, TypeError);
  await c.get('/repos/a/b');
  await c.paginate('/repos/a/b/branches');
  assert.deepEqual([...new Set(methods)], ['GET']);
});

test('source code contains no write calls to GitHub', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) await walk(p);
      else if (p.endsWith('.js')) files.push(p);
    }
  };
  await walk(new URL('../src', import.meta.url).pathname);
  await walk(new URL('../bin', import.meta.url).pathname);
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    assert.doesNotMatch(src, /['"`](DELETE|PUT|PATCH)['"`]/, `${f} mentions a write method`);
    // The only POSTs are the two GitHub login endpoints of the device flow.
    if (!f.endsWith('device-login.js')) assert.doesNotMatch(src, /['"`]POST['"`]/, `${f} sends a POST`);
    if (!f.endsWith('github.js') && !f.endsWith('device-login.js')) assert.doesNotMatch(src, /\bfetchImpl\(|\bfetch\(/, `${f} makes its own HTTP calls`);
  }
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

// ---- GitHub App login (device flow) ----
import { deviceLogin } from '../src/device-login.js';

const loginFetch = (script) => {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null, auth: init.headers.authorization });
    const next = script(url, calls.length);
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  fn.calls = calls;
  return fn;
};

test('device login: shows the code, waits through pending and slow_down, returns the token', async () => {
  let polls = 0;
  const fetchImpl = loginFetch((url) => {
    if (url.endsWith('/login/device/code')) return { body: { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 } };
    polls++;
    if (polls === 1) return { body: { error: 'authorization_pending' } };
    if (polls === 2) return { body: { error: 'slow_down', interval: 10 } };
    return { body: { access_token: 'ghu_secret', token_type: 'bearer' } };
  });
  const waits = [];
  let shown;
  const token = await deviceLogin({ clientId: 'Iv1.test', fetchImpl, prompt: (p) => (shown = p), wait: async (ms) => waits.push(ms) });
  assert.equal(token, 'ghu_secret');
  assert.deepEqual(shown, { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
  assert.deepEqual(waits, [5000, 5000, 10000]);
  assert.ok(fetchImpl.calls.every((c) => c.url.startsWith('https://github.com/login/')));
  assert.equal(fetchImpl.calls[1].body.grant_type, 'urn:ietf:params:oauth:grant-type:device_code');
  assert.ok(fetchImpl.calls.every((c) => !('client_secret' in (c.body ?? {}))), 'no client secret is ever sent');
});

test('device login: explains a cancelled login, and needs a client ID', async () => {
  const fetchImpl = loginFetch((url) =>
    url.endsWith('/login/device/code') ? { body: { device_code: 'dc', user_code: 'X', verification_uri: 'https://github.com/login/device', interval: 1 } } : { body: { error: 'access_denied' } },
  );
  await assert.rejects(deviceLogin({ clientId: 'Iv1.test', fetchImpl, prompt: () => {}, wait: async () => {} }), /cancelled/);
  await assert.rejects(deviceLogin({ clientId: '', fetchImpl, prompt: () => {} }), /not configured/);
});

test('cli --login: logs in, scans with GET only, and never prints or saves the token', async () => {
  const { mkdtemp, readFile, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const fake = new FakeGitHub();
  const fetchImpl = loginFetch((url) => {
    if (url.endsWith('/login/device/code')) return { body: { device_code: 'dc', user_code: 'WXYZ-9876', verification_uri: 'https://github.com/login/device', interval: 0 } };
    if (url.endsWith('/login/oauth/access_token')) return { body: { access_token: 'ghu_topsecret' } };
    try {
      return { body: fake.lookup(new URL(url).pathname, Object.fromEntries(new URL(url).searchParams)) };
    } catch (e) {
      return { status: e.status ?? 500, body: { message: e.message } };
    }
  });
  const dir = await mkdtemp(`${tmpdir()}/gk-`);
  const out = sink();
  const err = sink();
  const code = await main(['acme/api', '--login', '--out', dir, '--json', `${dir}/r.json`], {
    env: { GITHUB_TOKEN: 'env-token-should-be-ignored', GITKEMPT_CLIENT_ID: 'Iv1.test' },
    stdout: out,
    stderr: err,
    stdin: { isTTY: false },
    fetchImpl,
  });
  assert.equal(code, 0);
  assert.match(err.text, /WXYZ-9876/);
  const api = fetchImpl.calls.filter((c) => c.url.startsWith('https://api.github.com'));
  assert.ok(api.length > 5);
  assert.ok(api.every((c) => c.method === 'GET' && c.auth === 'Bearer ghu_topsecret'));
  for (const f of await readdir(dir)) assert.ok(!(await readFile(`${dir}/${f}`, 'utf8')).includes('ghu_topsecret'), `${f} contains the token`);
  assert.ok(!out.text.includes('ghu_topsecret') && !err.text.includes('ghu_topsecret'));
});

test('cli does not start a login when not interactive or with --no-login', async () => {
  const fetchImpl = loginFetch(() => ({ status: 404, body: { message: 'Not Found' } }));
  const err = sink();
  await main(['acme/api', '--no-html'], { env: { GITKEMPT_CLIENT_ID: 'Iv1.test' }, stdout: sink(), stderr: err, stdin: { isTTY: false }, fetchImpl }).catch(() => {});
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('/login/')));
  await main(['acme/api', '--no-html', '--no-login'], { env: { GITKEMPT_CLIENT_ID: 'Iv1.test' }, stdout: sink(), stderr: { ...err, isTTY: true }, stdin: { isTTY: true }, fetchImpl }).catch(() => {});
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('/login/')));
});
