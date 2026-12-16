// Pure checks: data in, findings out. No network access here, so they are easy
// to test and to reason about.

import { ACTION_MINIMUMS, ARCHIVED_ACTIONS, RETIRED_RUNNERS, DEPRECATED_COMMANDS } from './data/deprecations.js';
import { findUses, majorOf, findRunners, findSecretRefs, inheritsSecrets, hasDynamicSecretAccess } from './workflow-parse.js';

const DAY = 86_400_000;
export const AREAS = ['repos', 'branches', 'pulls', 'issues', 'workflows', 'secrets', 'people'];
export const AREA_LABELS = {
  repos: 'Repositories',
  branches: 'Branches',
  pulls: 'Pull requests',
  issues: 'Issues',
  workflows: 'Workflows',
  secrets: 'Secrets',
  people: 'People & access',
};

export const daysSince = (iso, now) => (iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null);

function finding(area, severity, repo, title, extra = {}) {
  return { area, severity, repo, title, ...extra };
}

export function checkRepo(repo, opts, now) {
  const age = daysSince(repo.pushed_at, now);
  if (age === null || age < opts.repoStaleDays) return [];
  return [
    finding('repos', 'medium', repo.full_name, `No pushes in ${age} days`, {
      detail: `Last push ${repo.pushed_at.slice(0, 10)}. Unused repos still cost attention, Actions minutes and security alerts.`,
      fix: 'Archive it if nobody needs it, so it becomes read-only and drops out of searches.',
      url: repo.html_url,
      age,
    }),
  ];
}

export function checkBranches(data, opts, now) {
  const { repo, parts } = data;
  if (!parts.branchDetails?.ok) return [];
  const out = [];

  // Squash/rebase merges leave the branch "ahead" even though the work landed.
  // A merged PR whose head sha equals the branch tip means it's safe to delete.
  const mergedHeads = new Map();
  if (parts.closedPulls?.ok) {
    for (const pr of parts.closedPulls.value) {
      if (pr.merged_at && pr.head?.repo?.full_name === repo.full_name) mergedHeads.set(`${pr.head.ref}@${pr.head.sha}`, pr);
    }
  }
  const openHeads = new Set(parts.openPulls?.ok ? parts.openPulls.value.map((pr) => pr.head?.ref) : []);

  for (const b of parts.branchDetails.value) {
    if (b.error || b.protected) continue;
    const url = `${repo.html_url}/tree/${encodeURIComponent(b.name)}`;
    const viaPr = mergedHeads.get(`${b.name}@${b.sha}`);
    // Same commit as the default branch: most likely a branch someone just
    // created and hasn't committed to yet. Never call that "merged".
    if (!viaPr && b.aheadBy === 0 && b.behindBy === 0) continue;
    if (b.aheadBy === 0 || viaPr) {
      if (openHeads.has(b.name)) continue;
      out.push(
        finding('branches', 'low', repo.full_name, `Branch \`${b.name}\` is already merged`, {
          detail: viaPr
            ? `Its work landed through #${viaPr.number} on ${viaPr.merged_at.slice(0, 10)}.`
            : `Every commit is already in \`${repo.default_branch}\`.`,
          fix: 'Delete it. Enable "Automatically delete head branches" in repo settings to stop this coming back.',
          url,
          branch: b.name,
          sha: b.sha,
          merged: true,
          prunable: true,
        }),
      );
      continue;
    }
    const age = daysSince(b.lastCommitAt, now);
    if (age !== null && age >= opts.branchStaleDays && !openHeads.has(b.name)) {
      out.push(
        finding('branches', age >= opts.branchStaleDays * 3 ? 'medium' : 'low', repo.full_name, `Branch \`${b.name}\` untouched for ${age} days`, {
          detail: `${b.aheadBy} commit(s) not in \`${repo.default_branch}\`, ${b.behindBy} behind. No open PR.`,
          fix: 'Open a PR if the work still matters, otherwise delete it (it can be restored from the commit sha).',
          url,
          branch: b.name,
          age,
        }),
      );
    }
  }
  return out;
}

export function checkPulls(data, opts, now) {
  const { repo, parts } = data;
  if (!parts.openPulls?.ok) return [];
  const out = [];
  for (const pr of parts.openPulls.value) {
    const age = daysSince(pr.updated_at, now);
    if (age < opts.prStaleDays) continue;
    const bot = pr.user?.type === 'Bot';
    out.push(
      finding('pulls', age >= opts.prStaleDays * 3 ? 'medium' : 'low', repo.full_name, `PR #${pr.number} idle for ${age} days`, {
        detail: `"${pr.title}" by @${pr.user?.login ?? 'unknown'}${pr.draft ? ' (draft)' : ''}${bot ? ', opened by a bot' : ''}.`,
        fix: bot ? 'Bot PRs pile up: merge, close, or tune the bot config.' : 'Ping the author, merge it, or close it with a note.',
        url: pr.html_url,
        age,
      }),
    );
  }
  return out;
}

export function checkIssues(data, opts, now) {
  const { repo, parts } = data;
  if (!parts.issues?.ok) return [];
  const stale = parts.issues.value
    .map((i) => ({ i, age: daysSince(i.updated_at, now) }))
    .filter((x) => x.age >= opts.issueStaleDays)
    .sort((a, b) => b.age - a.age);
  if (!stale.length) return [];
  // Many zombie issues in one repo is one problem, not fifty.
  if (stale.length > 5) {
    return [
      finding('issues', stale.length >= 25 ? 'medium' : 'low', repo.full_name, `${stale.length} issues with no activity in ${opts.issueStaleDays}+ days`, {
        detail: `Oldest: #${stale[0].i.number} "${stale[0].i.title}" (${stale[0].age} days).`,
        fix: 'Triage in one sitting: close what is done or won\'t happen, label the rest.',
        url: `${repo.html_url}/issues?q=is%3Aissue+is%3Aopen+sort%3Aupdated-asc`,
        count: stale.length,
      }),
    ];
  }
  return stale.map(({ i, age }) =>
    finding('issues', 'low', repo.full_name, `Issue #${i.number} idle for ${age} days`, {
      detail: `"${i.title}"`,
      fix: 'Close it if it is done or won\'t happen, or label it so it can be found.',
      url: i.html_url,
      age,
    }),
  );
}

export function checkWorkflows(data, opts) {
  const { repo, parts } = data;
  const out = [];

  // Failing workflows on the default branch.
  if (parts.workflows?.ok && parts.runs?.ok) {
    const byWf = new Map();
    for (const run of parts.runs.value) {
      if (run.status !== 'completed') continue;
      if (!byWf.has(run.workflow_id)) byWf.set(run.workflow_id, []);
      byWf.get(run.workflow_id).push(run);
    }
    for (const wf of parts.workflows.value) {
      if (wf.state !== 'active') {
        if (wf.state === 'disabled_inactivity') {
          out.push(
            finding('workflows', 'low', repo.full_name, `Workflow "${wf.name}" was disabled for inactivity`, {
              detail: 'GitHub turns off scheduled workflows after 60 days without repo activity.',
              fix: 'Delete the file if it is no longer needed, or re-enable it.',
              url: wf.html_url,
            }),
          );
        }
        continue;
      }
      const runs = (byWf.get(wf.id) ?? []).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      let streak = 0;
      for (const r of runs) {
        if (['failure', 'timed_out', 'startup_failure'].includes(r.conclusion)) streak++;
        else if (r.conclusion === 'cancelled' || r.conclusion === 'skipped') continue;
        else break;
      }
      if (streak >= opts.failStreak) {
        out.push(
          finding('workflows', 'high', repo.full_name, `Workflow "${wf.name}" failed its last ${streak} runs`, {
            detail: `On \`${repo.default_branch}\`. Last failure ${runs[0].created_at.slice(0, 10)}. A red build people ignore hides real breakage.`,
            fix: 'Fix it or disable it. If it only fails on schedule, check expired credentials or retired runners.',
            url: runs[0].html_url,
            streak,
          }),
        );
      }
    }
  }

  // Deprecated actions, runners and commands in workflow files.
  if (parts.workflowFiles?.ok) {
    for (const f of parts.workflowFiles.value) {
      if (!f.text) continue;
      const fileUrl = `${repo.html_url}/blob/${repo.default_branch}/${f.path}`;
      for (const u of findUses(f.text)) {
        const archived = ARCHIVED_ACTIONS.find((a) => a.match.test(u.action));
        if (archived) {
          out.push(
            finding('workflows', 'medium', repo.full_name, `\`${u.ref}\` is archived`, {
              detail: `${f.path}:${u.line}. ${archived.note}.`,
              fix: 'Replace it with a maintained alternative.',
              url: `${fileUrl}#L${u.line}`,
            }),
          );
          continue;
        }
        const rule = ACTION_MINIMUMS[u.action];
        const major = majorOf(u.version);
        if (rule && major !== null && major < rule.min) {
          out.push(
            finding('workflows', rule.severity, repo.full_name, `Outdated \`${u.ref}\``, {
              detail: `${f.path}:${u.line}. ${rule.note}.`,
              fix: `Upgrade to \`${u.action}@v${rule.min}\` or later.`,
              url: `${fileUrl}#L${u.line}`,
            }),
          );
        }
      }
      for (const r of findRunners(f.text)) {
        const status = RETIRED_RUNNERS[r.label];
        if (!status) continue;
        out.push(
          finding('workflows', 'high', repo.full_name, `Runner \`${r.label}\` is ${status}`, {
            detail: `${f.path}:${r.line}. Jobs on retired images never start.`,
            fix: 'Switch to a current image such as `ubuntu-latest`.',
            url: `${fileUrl}#L${r.line}`,
          }),
        );
      }
      for (const c of DEPRECATED_COMMANDS) {
        const idx = f.text.split('\n').findIndex((l) => c.match.test(l));
        if (idx === -1) continue;
        out.push(
          finding('workflows', c.severity, repo.full_name, `Deprecated workflow command in ${f.path}`, {
            detail: `Line ${idx + 1}. ${c.note}.`,
            fix: 'Use the environment files described in the GitHub Actions docs.',
            url: `${fileUrl}#L${idx + 1}`,
          }),
        );
      }
    }
  }
  return out;
}

/** Secret names referenced anywhere in a repo's workflow files. */
export function secretUsage(data) {
  const refs = new Set();
  let inherit = false;
  let dynamic = false;
  const files = data.parts.workflowFiles?.ok ? data.parts.workflowFiles.value : [];
  for (const f of files) {
    if (!f.text) continue;
    for (const n of findSecretRefs(f.text)) refs.add(n);
    inherit ||= inheritsSecrets(f.text);
    dynamic ||= hasDynamicSecretAccess(f.text);
  }
  // Only trust "unused" if every workflow file could actually be read.
  const known = data.parts.workflowFiles?.ok === true && files.every((f) => f.text !== null);
  return { refs, inherit, dynamic, known };
}

export function checkRepoSecrets(data, opts, now) {
  const { repo, parts } = data;
  if (!parts.secrets?.ok) return [];
  const usage = secretUsage(data);
  const out = [];
  for (const s of parts.secrets.value) {
    const name = s.name.toUpperCase();
    if (usage.known && !usage.refs.has(name)) {
      const unsure = usage.inherit || usage.dynamic;
      out.push(
        finding('secrets', unsure ? 'low' : 'medium', repo.full_name, `Secret \`${s.name}\` is not referenced by any workflow`, {
          detail: unsure
            ? 'Workflows here use `secrets: inherit` or dynamic access, so it may still be used indirectly.'
            : 'Unused secrets are credentials nobody watches. Dependabot and environment secrets are listed separately and not checked.',
          fix: 'Delete it, and revoke the credential at its source.',
          url: `${repo.html_url}/settings/secrets/actions`,
        }),
      );
      continue;
    }
    const age = daysSince(s.updated_at, now);
    if (age !== null && age >= opts.secretRotateDays) {
      out.push(
        finding('secrets', 'low', repo.full_name, `Secret \`${s.name}\` not rotated in ${age} days`, {
          detail: `Last updated ${s.updated_at.slice(0, 10)}.`,
          fix: 'Rotate it, or move to OIDC so there is no long-lived secret to rotate.',
          url: `${repo.html_url}/settings/secrets/actions`,
        }),
      );
    }
  }
  return out;
}

export function checkOrgSecrets(org, orgData, repoDatas, opts, now) {
  if (!orgData?.secrets?.ok) return [];
  const out = [];
  const usageByRepo = new Map(repoDatas.map((d) => [d.repo.full_name, secretUsage(d)]));
  for (const s of orgData.secrets.value) {
    const name = s.name.toUpperCase();
    let candidates = [...usageByRepo.keys()];
    if (s.visibility === 'private') candidates = repoDatas.filter((d) => d.repo.private).map((d) => d.repo.full_name);
    if (s.visibility === 'selected' && s.selectedRepos) candidates = s.selectedRepos.filter((r) => usageByRepo.has(r));
    const scanned = candidates.filter((r) => usageByRepo.get(r)?.known);
    const used = scanned.some((r) => usageByRepo.get(r).refs.has(name));
    const unsure = scanned.some((r) => usageByRepo.get(r).inherit || usageByRepo.get(r).dynamic);
    const url = `https://github.com/organizations/${org}/settings/secrets/actions`;
    if (!used && scanned.length) {
      out.push(
        finding('secrets', unsure ? 'low' : 'high', null, `Org secret \`${s.name}\` is not used by any repo that can see it`, {
          detail: `Visible to ${s.visibility === 'selected' ? `${candidates.length} selected repo(s)` : `${s.visibility} repos`}; none of the ${scanned.length} scanned reference it.${unsure ? ' Some use `secrets: inherit`, so double check.' : ''}`,
          fix: 'Delete it, and revoke the credential at its source.',
          url,
        }),
      );
    } else if (s.visibility === 'all') {
      out.push(
        finding('secrets', 'low', null, `Org secret \`${s.name}\` is shared with every repo`, {
          detail: 'Any new repo, and any workflow in it, can read this secret.',
          fix: 'Restrict it to the repos that use it.',
          url,
        }),
      );
    }
    const age = daysSince(s.updated_at, now);
    if (age !== null && age >= opts.secretRotateDays && used) {
      out.push(
        finding('secrets', 'low', null, `Org secret \`${s.name}\` not rotated in ${age} days`, {
          detail: `Last updated ${s.updated_at.slice(0, 10)}.`,
          fix: 'Rotate it, or move to OIDC so there is no long-lived secret to rotate.',
          url,
        }),
      );
    }
  }
  return out;
}

/** Logins with visible activity in the scanned repos inside the window. */
export function activeLogins(repoDatas, opts, now) {
  const active = new Set();
  const recent = (iso) => daysSince(iso, now) < opts.inactiveDays;
  for (const d of repoDatas) {
    const p = d.parts;
    if (p.commits?.ok) for (const c of p.commits.value) {
      if (c.author?.login) active.add(c.author.login.toLowerCase());
      if (c.committer?.login && c.committer.login !== 'web-flow') active.add(c.committer.login.toLowerCase());
    }
    for (const list of [p.openPulls, p.closedPulls, p.issues]) {
      if (!list?.ok) continue;
      for (const x of list.value) if (recent(x.created_at) && x.user?.login) active.add(x.user.login.toLowerCase());
      for (const x of list.value) if (recent(x.merged_at) && x.merged_by?.login) active.add(x.merged_by.login.toLowerCase());
    }
  }
  return active;
}

/**
 * People with access but no visible activity. `people` is a list of
 * { login, role, repos?, url } built by the scanner for the target type.
 */
export function checkPeople(people, active, opts) {
  return people
    .filter((p) => !active.has(p.login.toLowerCase()))
    .map((p) =>
      finding('people', p.role === 'admin' || p.role === 'outside collaborator' ? 'medium' : 'low', null, `@${p.login} has no visible activity in ${opts.inactiveDays} days`, {
        detail: `${p.role}${p.repos ? ` on ${p.repos.join(', ')}` : ''}. No commits, PRs or issues in the scanned repos. Activity in private repos the token can't see, reviews and comments are not counted.`,
        fix: 'Confirm they still need access; remove it or lower it to read if not.',
        url: p.url,
        login: p.login,
      }),
    );
}
