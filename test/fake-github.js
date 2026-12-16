// An in-memory GitHub used by the tests and the demo report. It answers the
// same paths the real client calls, so the whole scan runs offline.

import { GitHubError } from '../src/github.js';

export const NOW = Date.parse('2026-06-01T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
const b64 = (s) => Buffer.from(s).toString('base64');

const repo = (name, extra = {}) => ({
  full_name: `acme/${name}`,
  name,
  owner: { login: 'acme' },
  html_url: `https://github.com/acme/${name}`,
  default_branch: 'main',
  private: false,
  archived: false,
  fork: false,
  pushed_at: daysAgo(2),
  ...extra,
});

const CI_YML = `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-20.04
    steps:
      - uses: actions/checkout@v3
      - uses: actions/setup-node@v4
      - uses: actions/upload-artifact@v3 # old
      - run: echo "::set-output name=x::1"
      - run: npm test
        env:
          NPM_TOKEN: \${{ secrets.NPM_TOKEN }}
`;

const DEPLOY_YML = `name: Deploy
on:
  schedule:
    - cron: '0 3 * * *'
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions-rs/toolchain@v1
      - run: ./deploy.sh
        env:
          KEY: \${{ secrets['DEPLOY_KEY'] }}
          ORG: \${{ secrets.ORG_SHARED }}
`;

export function fixtures() {
  const api = repo('api');
  const web = repo('web', { private: true });
  const legacy = repo('legacy', { pushed_at: daysAgo(700) });
  const fork = repo('some-fork', { fork: true });
  const old = repo('old-site', { archived: true });

  return {
    '/users/acme': { login: 'acme', type: 'Organization', html_url: 'https://github.com/acme', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
    '/users/octo': { login: 'octo', type: 'User', html_url: 'https://github.com/octo' },
    '/orgs/acme/repos': [api, web, legacy, fork, old],
    '/repos/acme/api': api,

    // api: one merged, one squash-merged, one stale, one fresh with open PR.
    '/repos/acme/api/branches': [
      { name: 'main', commit: { sha: 'm1' }, protected: true },
      { name: 'feature/done', commit: { sha: 'a1' }, protected: false },
      { name: 'feature/squashed', commit: { sha: 'a2' }, protected: false },
      { name: 'spike/old-idea', commit: { sha: 'a3' }, protected: false },
      { name: 'feature/wip', commit: { sha: 'a4' }, protected: false },
      { name: 'feature/just-created', commit: { sha: 'm1' }, protected: false },
    ],
    '/repos/acme/api/compare/main...feature%2Fjust-created': { ahead_by: 0, behind_by: 0, status: 'identical', commits: [] },
    '/repos/acme/api/branches/feature/done': { name: 'feature/done', commit: { sha: 'a1' }, protected: false },
    '/repos/acme/api/branches/feature/moved': { name: 'feature/moved', commit: { sha: 'new-sha' }, protected: false },
    '/repos/acme/api/compare/main...feature%2Fdone': { ahead_by: 0, behind_by: 4, status: 'behind', commits: [] },
    '/repos/acme/api/compare/main...feature%2Fsquashed': { ahead_by: 3, behind_by: 1, status: 'diverged', commits: [{ sha: 'x', commit: { committer: { date: daysAgo(20) } } }] },
    '/repos/acme/api/commits/a2': { commit: { committer: { date: daysAgo(20) } } },
    '/repos/acme/api/compare/main...spike%2Fold-idea': { ahead_by: 1, behind_by: 80, status: 'diverged', commits: [{ sha: 'a3', commit: { committer: { date: daysAgo(400) } } }] },
    '/repos/acme/api/compare/main...feature%2Fwip': { ahead_by: 2, behind_by: 0, status: 'ahead', commits: [{ sha: 'z', commit: {} }] },
    '/repos/acme/api/commits/a4': { commit: { committer: { date: daysAgo(200) } } },
    '/repos/acme/api/pulls?state=open': [
      { number: 12, title: 'Add caching layer', user: { login: 'dana', type: 'User' }, updated_at: daysAgo(45), created_at: daysAgo(60), html_url: 'https://github.com/acme/api/pull/12', head: { ref: 'feature/wip' } },
      { number: 15, title: 'Bump lodash', user: { login: 'dependabot[bot]', type: 'Bot' }, updated_at: daysAgo(120), created_at: daysAgo(120), html_url: 'https://github.com/acme/api/pull/15', head: { ref: 'dependabot/npm/lodash' } },
      { number: 18, title: 'Fresh work', user: { login: 'dana', type: 'User' }, updated_at: daysAgo(1), created_at: daysAgo(2), html_url: 'https://github.com/acme/api/pull/18', head: { ref: 'x' } },
    ],
    '/repos/acme/api/pulls?state=closed': [
      { number: 9, merged_at: daysAgo(30), created_at: daysAgo(35), user: { login: 'dana' }, merged_by: { login: 'lee' }, head: { ref: 'feature/squashed', sha: 'a2', repo: { full_name: 'acme/api' } } },
    ],
    '/repos/acme/api/issues?state=open': [
      ...Array.from({ length: 7 }, (_, i) => ({ number: 100 + i, title: `Old idea ${i}`, updated_at: daysAgo(300 + i), created_at: daysAgo(400), user: { login: 'sam' }, html_url: `https://github.com/acme/api/issues/${100 + i}` })),
      { number: 120, title: 'PR shows up as issue', pull_request: {}, updated_at: daysAgo(500) },
      { number: 121, title: 'Recent bug', updated_at: daysAgo(3), created_at: daysAgo(3), user: { login: 'sam' } },
    ],
    '/repos/acme/api/actions/workflows': {
      workflows: [
        { id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active', html_url: 'https://github.com/acme/api/actions/workflows/ci.yml' },
        { id: 2, name: 'Deploy', path: '.github/workflows/deploy.yml', state: 'active', html_url: 'https://github.com/acme/api/actions/workflows/deploy.yml' },
        { id: 3, name: 'Nightly', path: '.github/workflows/nightly.yml', state: 'disabled_inactivity', html_url: 'https://github.com/acme/api/actions/workflows/nightly.yml' },
      ],
    },
    '/repos/acme/api/actions/runs': {
      workflow_runs: [
        { workflow_id: 2, status: 'completed', conclusion: 'failure', created_at: daysAgo(1), html_url: 'https://github.com/acme/api/actions/runs/1' },
        { workflow_id: 2, status: 'completed', conclusion: 'cancelled', created_at: daysAgo(2) },
        { workflow_id: 2, status: 'completed', conclusion: 'failure', created_at: daysAgo(3) },
        { workflow_id: 2, status: 'completed', conclusion: 'failure', created_at: daysAgo(4) },
        { workflow_id: 2, status: 'completed', conclusion: 'failure', created_at: daysAgo(5) },
        { workflow_id: 2, status: 'completed', conclusion: 'success', created_at: daysAgo(6) },
        { workflow_id: 1, status: 'completed', conclusion: 'success', created_at: daysAgo(1) },
        { workflow_id: 1, status: 'completed', conclusion: 'failure', created_at: daysAgo(2) },
      ],
    },
    '/repos/acme/api/contents/.github/workflows/ci.yml': { content: b64(CI_YML) },
    '/repos/acme/api/contents/.github/workflows/deploy.yml': { content: b64(DEPLOY_YML) },
    '/repos/acme/api/contents/.github/workflows/nightly.yml': { content: b64('name: Nightly\non: schedule\n') },
    '/repos/acme/api/actions/secrets': {
      secrets: [
        { name: 'NPM_TOKEN', updated_at: daysAgo(500) },
        { name: 'DEPLOY_KEY', updated_at: daysAgo(10) },
        { name: 'OLD_AWS_KEY', updated_at: daysAgo(900) },
      ],
    },
    '/repos/acme/api/commits': [
      { author: { login: 'dana' }, committer: { login: 'web-flow' } },
      { author: { login: 'lee' }, committer: { login: 'lee' } },
    ],

    // web: clean, but the token can't see secrets.
    '/repos/acme/web/branches': [{ name: 'main', commit: { sha: 'w1' }, protected: true }],
    '/repos/acme/web/pulls?state=open': [],
    '/repos/acme/web/pulls?state=closed': [],
    '/repos/acme/web/issues?state=open': [],
    '/repos/acme/web/actions/workflows': { workflows: [] },
    '/repos/acme/web/actions/runs': { workflow_runs: [] },
    '/repos/acme/web/actions/secrets': new GitHubError('GET secrets: 403 Resource not accessible by integration', 403),
    '/repos/acme/web/commits': [],

    // legacy: untouched for ages, empty.
    '/repos/acme/legacy/branches': new GitHubError('409 Git Repository is empty', 409),
    '/repos/acme/legacy/pulls?state=open': [],
    '/repos/acme/legacy/pulls?state=closed': [],
    '/repos/acme/legacy/issues?state=open': [],
    '/repos/acme/legacy/actions/workflows': { workflows: [] },
    '/repos/acme/legacy/actions/runs': { workflow_runs: [] },
    '/repos/acme/legacy/actions/secrets': { secrets: [] },
    '/repos/acme/legacy/commits': new GitHubError('409 Git Repository is empty', 409),

    // org
    '/orgs/acme/members': [
      { login: 'dana', html_url: 'https://github.com/dana' },
      { login: 'lee', html_url: 'https://github.com/lee' },
      { login: 'ghost-admin', html_url: 'https://github.com/ghost-admin' },
      { login: 'quiet', html_url: 'https://github.com/quiet' },
    ],
    '/orgs/acme/members?role=admin': [{ login: 'ghost-admin' }, { login: 'lee' }],
    '/orgs/acme/outside_collaborators': [{ login: 'contractor', html_url: 'https://github.com/contractor' }],
    '/orgs/acme/actions/secrets': {
      secrets: [
        { name: 'ORG_SHARED', visibility: 'all', updated_at: daysAgo(30) },
        { name: 'SLACK_WEBHOOK', visibility: 'selected', updated_at: daysAgo(30) },
      ],
    },
    '/orgs/acme/actions/secrets/SLACK_WEBHOOK/repositories': { repositories: [{ full_name: 'acme/api' }, { full_name: 'acme/web' }] },
  };
}

export class FakeGitHub {
  constructor(data = fixtures()) {
    this.data = data;
    this.requests = 0;
    this.calls = [];
    this.deleted = [];
  }

  lookup(path, params = {}) {
    const p = path.replace(/^https:\/\/api\.github\.com/, '');
    const keys = [];
    if (params.state) keys.push(`${p}?state=${params.state}`);
    if (params.role) keys.push(`${p}?role=${params.role}`);
    keys.push(p);
    for (const k of keys) {
      if (k in this.data) {
        const v = this.data[k];
        if (v instanceof Error) throw v;
        return structuredClone(v);
      }
    }
    throw new GitHubError(`GET ${p}: 404 Not Found`, 404, p);
  }

  async get(path, params) {
    this.requests++;
    this.calls.push(['GET', path]);
    return this.lookup(path, params);
  }

  async paginate(path, params, { key } = {}) {
    const data = await this.get(path, params);
    return key ? data[key] ?? [] : data;
  }

  async delete(path) {
    this.requests++;
    this.calls.push(['DELETE', path]);
    this.deleted.push(path);
    return null;
  }
}
