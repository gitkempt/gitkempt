# Permissions and privacy

gitkempt only reads. It sends requests to `api.github.com` and nowhere else:
no telemetry, no server of ours, no third-party services. The report is
written to a folder on the machine (or runner) that ran it. The source is small
and has zero dependencies, so you can check this yourself in a few minutes:
every network call goes through [`src/github.js`](../src/github.js).

gitkempt never deletes, changes or creates anything. The API client can only
send `GET` requests to `api.github.com`; there is no option to do anything
else. The only other requests are the two POSTs to GitHub's login endpoints
when you use "Log in with GitHub", which obtain a token and change nothing. Run with `--log-requests` to see every call. For extra peace of mind use
a read-only token, so GitHub itself would reject any write.

## Three ways to run it, from least to most access

### 1. GitHub Action with the built-in `GITHUB_TOKEN` (no personal token at all)

The token is created by GitHub for each run, scoped to the one repository and
expires when the job ends. You declare exactly what it can read:

```yaml
permissions:
  contents: read
  actions: read
  issues: read
  pull-requests: read
```

What you get: branches, PRs, issues, workflows. Secrets and people are marked
as **skipped** in the report, because `GITHUB_TOKEN` can't list them. See
[`examples/repo-health.yml`](../examples/repo-health.yml).

### 2. A fine-grained token with read-only permissions

Create one at **Settings → Developer settings → Fine-grained tokens**. Choose
the org (or your account) as resource owner, pick the repositories, and set an
expiry. Tick only the permissions for the checks you want:

| Check | Repository permission | Organization permission |
| --- | --- | --- |
| Repos (stale) | Metadata: read (always included) | |
| Branches (merged, stale) | Contents: read | |
| Pull requests (abandoned) | Pull requests: read | |
| Issues (zombie) | Issues: read | |
| Workflows (failing, deprecated actions, runners) | Actions: read, Contents: read | |
| Repo secrets (unused, not rotated) | Secrets: read | |
| Org secrets (unused, shared with all) | | Secrets: read |
| Org members and outside collaborators (inactive) | | Members: read |
| Repo collaborators (inactive, user and repo targets) | Metadata: read, and the token owner needs write access to the repo | |
| People activity | Contents: read, Pull requests: read, Issues: read | |

Every one is **read**. None says write. If a permission is missing, gitkempt
does not fail: it marks those checks as skipped and tells you why.

A note on secrets: "Secrets: read" lets a token see secret **names and
update dates only**. GitHub's API never returns secret values to anyone.

### 3. Log in with the gitkempt GitHub App

No token to create or paste. gitkempt shows a code, you approve the read-only
app on github.com, and the token stays in memory for that run. The app must be
installed on the org you scan. See [GITHUB_APP.md](GITHUB_APP.md).

### 4. Your local GitHub CLI login

If you already use `gh`, gitkempt picks up `gh auth token`. Convenient, but
that token usually has broad scopes, so prefer option 2 for org scans.

Classic tokens have no read-only scope for private repos (`repo` includes
write), so we recommend fine-grained tokens instead.

## Where tokens are read from

In order: `GITHUB_TOKEN`, `GH_TOKEN`, `gh auth token`, then the GitHub App
login (interactive terminals only; `--login` forces it, `--no-login` disables
it). Tokens are only kept in memory. There is no
`--token` flag on purpose, so tokens don't end up in shell history or CI logs.

## Behind a corporate proxy

Node's built-in `fetch` ignores `HTTPS_PROXY` unless you set
`NODE_USE_ENV_PROXY=1` (Node 22.21+ / 24+).

## Reporting a security issue

Please open a private security advisory on this repository instead of a
public issue.
