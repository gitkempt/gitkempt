import { GitHubError } from './github.js';

/**
 * Turn "org", "user" or "owner/repo" into a target with the repos to scan.
 */
export async function resolveTarget(client, input, opts = {}) {
  const raw = String(input || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '').replace(/\.git$/, '');
  if (!raw) throw new Error('missing target: pass an org, a user or owner/repo');

  if (raw.includes('/')) {
    const [owner, name, ...rest] = raw.split('/');
    if (!owner || !name || rest.length) throw new Error(`invalid repo "${input}", expected owner/repo`);
    const repo = await client.get(`/repos/${owner}/${name}`).catch((e) => {
      if (e.status === 404) throw new Error(`repo ${owner}/${name} not found (or your token can't see it)`);
      throw e;
    });
    return { kind: 'repo', name: repo.full_name, owner: repo.owner.login, url: repo.html_url, repos: [repo], skippedRepos: [] };
  }

  let account;
  try {
    account = await client.get(`/users/${raw}`);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) throw new Error(`account "${raw}" not found`);
    throw e;
  }

  const kind = account.type === 'Organization' ? 'org' : 'user';
  let all;
  if (kind === 'org') {
    all = await client.paginate(`/orgs/${account.login}/repos`, { type: 'all', sort: 'pushed' }, { max: opts.maxRepos });
  } else {
    // If the token belongs to this user, /user/repos also lists private repos.
    let viewer = null;
    try {
      viewer = await client.get('/user');
    } catch {
      /* unauthenticated or limited token */
    }
    all =
      viewer && viewer.login.toLowerCase() === account.login.toLowerCase()
        ? await client.paginate('/user/repos', { affiliation: 'owner', sort: 'pushed' }, { max: opts.maxRepos })
        : await client.paginate(`/users/${account.login}/repos`, { type: 'owner', sort: 'pushed' }, { max: opts.maxRepos });
  }

  const repos = [];
  const skippedRepos = [];
  for (const r of all) {
    if (r.archived && !opts.includeArchived) skippedRepos.push({ name: r.full_name, reason: 'archived' });
    else if (r.fork && !opts.includeForks) skippedRepos.push({ name: r.full_name, reason: 'fork' });
    else repos.push(r);
  }
  return { kind, name: account.login, owner: account.login, url: account.html_url, avatar: account.avatar_url, repos, skippedRepos };
}
