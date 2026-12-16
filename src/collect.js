import { mapLimit } from './github.js';

const DAY = 86_400_000;

/**
 * Run `fn`; on a permission or availability error return a "skipped" marker
 * instead of failing the whole scan.
 */
async function soft(fn, what) {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    const status = e.status;
    let reason = e.message;
    if (status === 403) reason = `token can't read ${what} (needs more permissions)`;
    else if (status === 404) reason = `${what} not available (no access or feature disabled)`;
    else if (status === 409) reason = `${what} not available (empty repository)`;
    return { ok: false, reason, status };
  }
}

/**
 * Collect everything the checks need for one repo. Each part is independent,
 * so one missing permission only skips the checks that need it.
 */
export async function collectRepo(client, repo, opts, now = Date.now()) {
  const full = repo.full_name;
  const base = `/repos/${full}`;
  const since = new Date(now - opts.inactiveDays * DAY).toISOString();
  const data = { repo, parts: {} };
  const p = data.parts;

  const [branches, openPulls, closedPulls, issues, workflows, runs, secrets, commits] = await Promise.all([
    soft(() => client.paginate(`${base}/branches`, {}, { max: opts.maxBranches }), 'branches'),
    soft(() => client.paginate(`${base}/pulls`, { state: 'open' }, { max: 500 }), 'pull requests'),
    soft(() => client.paginate(`${base}/pulls`, { state: 'closed', sort: 'updated', direction: 'desc' }, { max: 300 }), 'closed pull requests'),
    soft(() => client.paginate(`${base}/issues`, { state: 'open' }, { max: 1000 }), 'issues'),
    soft(() => client.paginate(`${base}/actions/workflows`, {}, { key: 'workflows', max: 200 }), 'workflows'),
    soft(() => client.paginate(`${base}/actions/runs`, { branch: repo.default_branch, exclude_pull_requests: true }, { key: 'workflow_runs', max: 200 }), 'workflow runs'),
    soft(() => client.paginate(`${base}/actions/secrets`, {}, { key: 'secrets', max: 500 }), 'repository secrets'),
    soft(() => client.paginate(`${base}/commits`, { since }, { max: 500 }), 'commits'),
  ]);
  Object.assign(p, { branches, openPulls, closedPulls, workflows, runs, secrets, commits });
  p.issues = issues.ok ? { ok: true, value: issues.value.filter((i) => !i.pull_request) } : issues;

  // Branch details: one compare call per non-default branch tells us whether it's
  // merged and when it last changed.
  if (branches.ok) {
    const candidates = branches.value.filter((b) => b.name !== repo.default_branch);
    p.branchDetails = await soft(
      () =>
        mapLimit(candidates, opts.concurrency, async (b) => {
          const res = await soft(
            () => client.get(`${base}/compare/${encodeURIComponent(repo.default_branch)}...${encodeURIComponent(b.name)}`, { per_page: 1 }),
            'compare',
          );
          if (!res.ok) return { name: b.name, sha: b.commit.sha, protected: b.protected, error: res.reason };
          const cmp = res.value;
          // Merged branches don't need a date. For the rest, use the listed commit
          // when it is the head, otherwise fetch the head commit.
          let date = null;
          const last = cmp.commits?.[cmp.commits.length - 1];
          if (last && last.sha === b.commit.sha) date = last.commit.committer?.date ?? last.commit.author?.date;
          if (!date && cmp.ahead_by > 0) {
            const c = await soft(() => client.get(`${base}/commits/${b.commit.sha}`), 'commit');
            if (c.ok) date = c.value.commit.committer?.date ?? c.value.commit.author?.date;
          }
          return {
            name: b.name,
            sha: b.commit.sha,
            protected: b.protected,
            aheadBy: cmp.ahead_by,
            behindBy: cmp.behind_by,
            status: cmp.status,
            lastCommitAt: date,
          };
        }),
      'branch details',
    );
  }

  // Workflow file contents, for deprecated actions and secret references.
  if (workflows.ok) {
    const files = workflows.value.filter((w) => w.path && w.path.startsWith('.github/workflows/'));
    p.workflowFiles = await soft(
      () =>
        mapLimit(files, opts.concurrency, async (w) => {
          const res = await soft(() => client.get(`${base}/contents/${w.path}`, { ref: repo.default_branch }), 'workflow file');
          const text = res.ok && res.value?.content ? Buffer.from(res.value.content, 'base64').toString('utf8') : null;
          return { path: w.path, workflowId: w.id, name: w.name, state: w.state, url: w.html_url, text };
        }),
      'workflow files',
    );
  }

  return data;
}

/** Org-level data: members, outside collaborators, org secrets. */
export async function collectOrg(client, org) {
  const [members, admins, outside, secrets] = await Promise.all([
    soft(() => client.paginate(`/orgs/${org}/members`, {}, { max: 5000 }), 'org members'),
    soft(() => client.paginate(`/orgs/${org}/members`, { role: 'admin' }, { max: 5000 }), 'org admins'),
    soft(() => client.paginate(`/orgs/${org}/outside_collaborators`, {}, { max: 5000 }), 'outside collaborators'),
    soft(() => client.paginate(`/orgs/${org}/actions/secrets`, {}, { key: 'secrets', max: 1000 }), 'org secrets'),
  ]);
  if (secrets.ok) {
    // Secrets visible to "selected" repos: find which ones.
    await mapLimit(secrets.value, 4, async (s) => {
      if (s.visibility !== 'selected') return;
      const r = await soft(() => client.paginate(`/orgs/${org}/actions/secrets/${s.name}/repositories`, {}, { key: 'repositories' }), 'secret repos');
      s.selectedRepos = r.ok ? r.value.map((x) => x.full_name) : null;
    });
  }
  return { members, admins, outside, secrets };
}

/** People with direct access to a repo (needs push access to list). */
export async function collectCollaborators(client, repo) {
  return soft(
    () => client.paginate(`/repos/${repo.full_name}/collaborators`, { affiliation: 'direct' }, { max: 1000 }),
    'collaborators',
  );
}
