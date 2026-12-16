# gitkempt MVP plan

## Goal

One command that gives a GitHub org, user account or single repository a
health check, and explains what to clean up. Today this takes several
single-purpose tools (stale repo finders, stale branch pruners, stale PR bots,
workflow linters). gitkempt puts them in one read-only report.

```
gitkempt <org>            # every repo in an organization
gitkempt <user>           # every repo a user owns
gitkempt <owner/repo>     # one repository
```

## Principles

- **Read-only by default.** Nothing is changed unless you pass an explicit
  cleanup flag, and even then gitkempt asks before each change.
- **Zero runtime dependencies.** Node 18+ and a GitHub token. Easy to audit,
  easy to run with `npx`.
- **Degrade gracefully.** If the token can't see something (secrets,
  members), that check is marked as skipped with the reason, the rest still runs.
- **Explain, don't just list.** Every finding says why it matters and what to do.

## Targets

| Target | Repos scanned | People checked |
| --- | --- | --- |
| Org | all org repos (forks/archived opt-in) | members + outside collaborators |
| User | repos owned by the user | direct collaborators on those repos |
| Repo | that repo | direct collaborators |

The org vs repo gap is real: org-level things (members, org secrets, outside
collaborators, stale repos) only appear for org targets, and the report says
which checks applied.

## Checks (MVP)

| Area | Finding | Default threshold |
| --- | --- | --- |
| Repos | No push in a long time, not archived | 365 days |
| Branches | Fully merged into default branch (incl. squash-merged PRs) | any age |
| Branches | Stale, unmerged | 90 days |
| Pull requests | Open, no activity | 30 days |
| Issues | Open, no activity (zombie) | 180 days |
| Workflows | Last runs on default branch keep failing | 3 failures in a row |
| Workflows | Deprecated / retired actions and runners, `::set-output` | known list |
| Secrets | Repo or org secret never referenced in a workflow | - |
| Secrets | Not rotated | 365 days |
| People | Member or collaborator with no visible activity in scanned repos | 90 days |

## Output

- Terminal summary with a 0-100 health score, grade (A-F) and the top findings.
- Self-contained static HTML report (`gitkempt-report/index.html`), no
  external assets, ready to publish on GitHub Pages.
- `--json` for scripting and CI.

## Scoring

Start at 100. Each finding subtracts points by severity (high 6, medium 3,
low 1), capped per area so one noisy area can't sink the whole score. The
score is normalised by repo count so big orgs aren't punished for size.

## Cleanup (opt-in)

`--prune-merged` offers to delete branches that are fully merged, one repo at a
time, with a y/N prompt (or `--yes` for CI). Nothing else is deleted in the MVP.

## Trust: run where the data already lives

Many people (rightly) won't paste a work token into a random tool. So the
GitHub Action is a first-class way to run gitkempt, not an extra:

- It runs inside your own repo with the built-in, per-run `GITHUB_TOKEN`,
  limited to read permissions you declare in the workflow.
- The report stays in GitHub (job summary, artifact, or your own Pages site).
- For org scans, a read-only fine-grained token or GitHub App token stored as
  an org secret. `docs/PERMISSIONS.md` lists the exact permission per check.
- No telemetry, no backend, zero dependencies; one file makes all API calls.
- The HTTP client refuses non-GET requests and other hosts unless cleanup is
  explicitly unlocked, `--log-requests` shows every call, and a test asserts a
  full scan is GET-only.

## Out of scope for MVP, next steps

- Publish to npm from CI with provenance, so anyone can verify the package was
  built from this repo.
- GraphQL fast path for large orgs.
- Trend over time (compare with last report).
- Closing stale PRs/issues with a comment, archiving stale repos.
