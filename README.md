# gitkempt

Keep your GitHub tidy. Find stale branches, abandoned PRs, broken workflows and unused secrets in one report.

gitkempt gives a repository, a user account or a whole organization a health
check: a 0-100 score, a grade, and a list of what to clean up and why. It is
**read-only, always**: it never deletes, changes or creates anything on
GitHub. It only reports, and you decide what to do. It has **zero
dependencies** and talks to **nobody but the GitHub API**.

```
gitkempt health check for acme (org, 3 repos)

  67/100  Grade D  Unhealthy. Plan a cleanup session.

  Repositories     ██████████████████░░  88  1 finding
  Branches         ████████████████░░░░  81  3 findings
  Pull requests    █████████████████░░░  85  2 findings
  Issues           ███████████████████░  96  1 finding
  Workflows        ░░░░░░░░░░░░░░░░░░░░   0  7 findings
  Secrets          ████████████░░░░░░░░  58  4 findings (partial, 1 skipped)
  People & access  ███████████████░░░░░  73  3 findings

Top findings
  HIGH  acme/api  Workflow "Deploy" failed its last 4 runs
        → Fix it or disable it. If it only fails on schedule, check expired credentials or retired runners.
  HIGH  acme/api  Outdated actions/upload-artifact@v3
        → Upgrade to actions/upload-artifact@v4 or later.
  ...
```

It also writes a self-contained HTML report you can open locally or publish
on GitHub Pages. See the sample in [`docs/demo/index.html`](docs/demo/index.html).

## What it checks

| Area | Finds |
| --- | --- |
| Repositories | Repos with no pushes in a year that should probably be archived |
| Branches | Branches already merged (including squash merges), and stale unmerged ones |
| Pull requests | Open PRs with no activity, including forgotten bot PRs |
| Issues | Zombie issues nobody has touched in months |
| Workflows | Workflows failing over and over, outdated or archived actions, retired runner images, deprecated `::set-output` |
| Secrets | Repo and org secrets no workflow references, secrets not rotated, org secrets shared with every repo |
| People & access | Members, outside collaborators and collaborators with no visible activity |

All thresholds are flags. Run `gitkempt --help` for the list.

## Run it as a GitHub Action (recommended)

No personal token needed. This uses the short-lived `GITHUB_TOKEN` GitHub
creates for each run, limited to read permissions you declare:

```yaml
# .github/workflows/gitkempt.yml
name: gitkempt
on:
  schedule:
    - cron: '0 8 * * 1'
  workflow_dispatch:

permissions:
  contents: read
  actions: read
  issues: read
  pull-requests: read

jobs:
  health:
    runs-on: ubuntu-latest
    steps:
      - uses: gitkempt/gitkempt@main
      - uses: actions/upload-artifact@v4
        with:
          name: gitkempt-report
          path: gitkempt-report
```

The score and top findings show up in the job summary. To scan a whole org
and publish the report to Pages, see
[`examples/org-health-pages.yml`](examples/org-health-pages.yml).

Inputs: `target`, `token`, `out`, `fail-under`, `args`. Outputs: `score`,
`grade`, `findings`, `report-path`.

## Run it locally

Requires Node 18+.

```sh
npx github:gitkempt/gitkempt my-org          # an organization
npx github:gitkempt/gitkempt octocat         # a user's repos
npx github:gitkempt/gitkempt my-org/api      # one repository
```

Or clone and run `node bin/gitkempt.js <target>`.

No token to copy around: if you don't have `GITHUB_TOKEN`/`GH_TOKEN` set or
a `gh` CLI login, gitkempt offers **Log in with GitHub**. You enter a short
code at github.com/login/device and approve the read-only gitkempt app. The
token stays in memory for that run and is never saved. For an org, the app
must be installed on it first. Details in
[`docs/GITHUB_APP.md`](docs/GITHUB_APP.md).

Public repos also work without any login (with GitHub's low anonymous limits).

Useful flags:

```
--out <dir>          HTML report folder (default gitkempt-report)
--json <file>        Full report as JSON ("-" for stdout)
--fail-under <n>     Exit 2 if the score is below n, for CI
--pr-days <n>        and friends: change the thresholds
--include-forks      Also scan forks (and --include-archived)
```

## Your token, your machine

People are rightly careful about giving tools a token, especially at work.
You shouldn't have to trust a promise, so gitkempt is built to be checked:

**Don't trust us, let GitHub enforce it.** Give gitkempt a token that *can't*
write. In the Action, declare `permissions:` with only `read` values; with a
local run, use a fine-grained token with only read permissions
([`docs/PERMISSIONS.md`](docs/PERMISSIONS.md) lists which one each check
needs). Then even a bug, or a malicious version, would get a 403 from GitHub if
it tried to change something.

**Watch every request.** `--log-requests` prints each call (method and URL)
as it happens:

```
$ gitkempt my-org/api --log-requests
GET https://api.github.com/repos/my-org/api
GET https://api.github.com/repos/my-org/api/branches?per_page=100
...
```

**Read-only in the code, not just by convention.**

- All API traffic goes through one small file, [`src/github.js`](src/github.js).
  The optional GitHub login lives in [`src/device-login.js`](src/device-login.js)
  and only talks to GitHub's two login endpoints.
- The API client can only send `GET` requests. There is no delete, post or
  update method, no flag to enable one, and it refuses any host other than
  `api.github.com`.
- There is no cleanup feature at all. gitkempt tells you what to clean up;
  you do it yourself, in GitHub, when you decide to.
- Tests check that the client has no write methods, that the source code
  contains no write calls, and that a full scan only sends `GET` requests to
  `api.github.com`.

**Log in without handing over a token.** The gitkempt GitHub App only has
read permissions, so tokens from it can't write even if gitkempt tried. It
only sees orgs where it was installed, and the token is never saved.

**Nothing leaves your machine.** No telemetry, no backend, no analytics in
the HTML report (it loads nothing from the internet). Zero dependencies, so
there is no supply chain to audit beyond this repo.

## Org vs user vs repo

The same command works for all three, but they see different things:

| | Org | User | Repo |
| --- | --- | --- | --- |
| Repos scanned | all org repos | repos the user owns | one |
| Stale repos | yes | yes | yes |
| Branches, PRs, issues, workflows | yes | yes | yes |
| Repo secrets | yes | yes | yes |
| Org secrets | yes | - | - |
| People | members + outside collaborators | direct collaborators | direct collaborators |

The report always says which checks ran and which were skipped.

## Development

```sh
npm test        # offline tests against a fake GitHub
npm run demo    # rebuild docs/demo/index.html from the fixtures
```

See [`docs/PLAN.md`](docs/PLAN.md) for the MVP scope and what's next.

## License

MIT
