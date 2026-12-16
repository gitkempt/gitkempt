import { resolveTarget } from './target.js';
import { collectRepo, collectOrg, collectCollaborators } from './collect.js';
import { mapLimit } from './github.js';
import {
  AREAS,
  checkRepo,
  checkBranches,
  checkPulls,
  checkIssues,
  checkWorkflows,
  checkRepoSecrets,
  checkOrgSecrets,
  activeLogins,
  checkPeople,
} from './checks.js';
import { score, WEIGHTS } from './score.js';

export const DEFAULTS = {
  branchStaleDays: 90,
  prStaleDays: 30,
  issueStaleDays: 180,
  repoStaleDays: 365,
  inactiveDays: 90,
  secretRotateDays: 365,
  failStreak: 3,
  maxRepos: 500,
  maxBranches: 300,
  concurrency: 6,
  includeForks: false,
  includeArchived: false,
};

// Which collected parts each area depends on, to report coverage honestly.
const AREA_PARTS = {
  repos: [],
  branches: ['branches', 'branchDetails'],
  pulls: ['openPulls'],
  issues: ['issues'],
  workflows: ['workflows', 'runs', 'workflowFiles'],
  secrets: ['secrets', 'workflowFiles'],
  people: ['commits'],
};

export async function scan(client, input, options = {}, { now = Date.now(), onProgress = () => {} } = {}) {
  const opts = { ...DEFAULTS, ...options };
  const started = Date.now();
  onProgress({ phase: 'target', input });
  const target = await resolveTarget(client, input, opts);

  let done = 0;
  const repoDatas = await mapLimit(target.repos, Math.max(1, Math.floor(opts.concurrency / 2)), async (repo) => {
    const d = await collectRepo(client, repo, opts, now);
    onProgress({ phase: 'repo', repo: repo.full_name, done: ++done, total: target.repos.length });
    return d;
  });

  const findings = [];
  for (const d of repoDatas) {
    findings.push(
      ...checkRepo(d.repo, opts, now),
      ...checkBranches(d, opts, now),
      ...checkPulls(d, opts, now),
      ...checkIssues(d, opts, now),
      ...checkWorkflows(d, opts, now),
      ...checkRepoSecrets(d, opts, now),
    );
  }

  // Coverage: which areas could actually be checked, and why not.
  const coverage = {};
  for (const area of AREAS) coverage[area] = { checked: 0, skipped: [] };
  for (const d of repoDatas) {
    coverage.repos.checked++;
    for (const area of AREAS.slice(1)) {
      const missing = AREA_PARTS[area].map((k) => [k, d.parts[k]]).filter(([, v]) => v && !v.ok);
      if (missing.length) coverage[area].skipped.push({ repo: d.repo.full_name, reason: missing[0][1].reason });
      else coverage[area].checked++;
    }
  }

  // People and org-wide checks.
  onProgress({ phase: 'people' });
  const active = activeLogins(repoDatas, opts, now);
  let people = [];
  coverage.people = { checked: 0, skipped: [] };
  if (target.kind === 'org') {
    const org = await collectOrg(client, target.name);
    findings.push(...checkOrgSecrets(target.name, org, repoDatas, opts, now));
    if (!org.secrets.ok) coverage.secrets.skipped.push({ repo: null, reason: `org secrets: ${org.secrets.reason}` });
    if (org.members.ok) {
      const admins = new Set(org.admins.ok ? org.admins.value.map((m) => m.login) : []);
      people.push(...org.members.value.map((m) => ({ login: m.login, role: admins.has(m.login) ? 'admin' : 'member', url: m.html_url })));
      coverage.people.checked++;
    } else coverage.people.skipped.push({ repo: null, reason: org.members.reason });
    if (org.outside.ok) {
      people.push(...org.outside.value.map((m) => ({ login: m.login, role: 'outside collaborator', url: m.html_url })));
    } else coverage.people.skipped.push({ repo: null, reason: org.outside.reason });
  } else {
    const byLogin = new Map();
    await mapLimit(target.repos, opts.concurrency, async (repo) => {
      const res = await collectCollaborators(client, repo);
      if (!res.ok) {
        coverage.people.skipped.push({ repo: repo.full_name, reason: res.reason });
        return;
      }
      coverage.people.checked++;
      for (const c of res.value) {
        if (c.login.toLowerCase() === repo.owner.login.toLowerCase()) continue;
        const role = c.role_name ?? (c.permissions?.admin ? 'admin' : c.permissions?.push ? 'write' : 'read');
        const p = byLogin.get(c.login) ?? { login: c.login, role: 'collaborator', repos: [], url: c.html_url, admin: false };
        p.repos.push(repo.full_name);
        p.admin ||= role === 'admin';
        byLogin.set(c.login, p);
      }
    });
    people = [...byLogin.values()].map((p) => ({ ...p, role: p.admin ? 'admin' : 'collaborator' }));
  }
  if (coverage.people.checked) findings.push(...checkPeople(people, active, opts));

  const skippedAreas = AREAS.filter((a) => coverage[a].checked === 0 && coverage[a].skipped.length);
  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || WEIGHTS[b.severity] - WEIGHTS[a.severity]);

  return {
    tool: { name: 'gitkempt', version: opts.version ?? '0.0.0' },
    generatedAt: new Date(now).toISOString(),
    durationMs: Date.now() - started,
    apiRequests: client.requests,
    target: {
      kind: target.kind,
      name: target.name,
      url: target.url,
      avatar: target.avatar ?? null,
      repoCount: target.repos.length,
      skippedRepos: target.skippedRepos,
      peopleCount: people.length,
    },
    options: Object.fromEntries(Object.entries(opts).filter(([k]) => k in DEFAULTS)),
    score: score(findings, { repoCount: target.repos.length, skippedAreas }),
    coverage,
    repos: repoDatas.map((d) => ({
      name: d.repo.full_name,
      url: d.repo.html_url,
      private: d.repo.private,
      defaultBranch: d.repo.default_branch,
      pushedAt: d.repo.pushed_at,
      findings: findings.filter((f) => f.repo === d.repo.full_name).length,
    })),
    findings,
  };
}
