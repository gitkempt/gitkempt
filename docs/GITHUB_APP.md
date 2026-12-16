# The gitkempt GitHub App

`gitkempt` can log you in with GitHub instead of asking for a token. It uses
the [device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token)
of a GitHub App that only has **read** permissions.

## What happens when you log in

1. gitkempt asks github.com for a one-time code and shows it:
   ```
   Log in with GitHub (read-only gitkempt app):
     1. Open https://github.com/login/device
     2. Enter the code WXYZ-9876
   ```
2. You open that page, check that the app is **gitkempt** and that it only
   asks to *read*, and approve.
3. gitkempt receives a token, keeps it **in memory for this run only**, and
   starts the scan. It is never written to disk, printed, or sent anywhere but
   `api.github.com`. Close the terminal and it is gone.

There is no client secret and no gitkempt server involved: the CLI talks
directly to GitHub. The only non-GET requests gitkempt ever makes are the two
POSTs to `github.com/login/device/code` and `github.com/login/oauth/access_token`
that this flow requires. See [`src/device-login.js`](../src/device-login.js).

## Why this is safe for work orgs

- **GitHub enforces read-only.** The app's permissions are all *read*. Even a
  buggy or malicious build couldn't change anything with that token: GitHub
  would reject it.
- **It only sees what you allow.** A GitHub App token can only reach orgs and
  repos where the app is installed *and* you have access. An org admin
  installs it, and can pick specific repos or uninstall it at any time.
- **Short-lived.** User tokens of GitHub Apps expire after 8 hours.

To scan an org, an org owner installs the app once from its GitHub page
("Install" → choose the org → all or selected repos). Then anyone in the org
who runs `gitkempt <org>` and logs in gets a report limited to what they can
already see.

## When it is used

Token order: `GITHUB_TOKEN` / `GH_TOKEN`, then your `gh` CLI login, then the
GitHub App login (only in an interactive terminal). Use `--login` to force the
app login, or `--no-login` to never start it. In CI, use the Action with the
built-in `GITHUB_TOKEN` instead.

## For maintainers: creating the app

Done once, in the `gitkempt` organization: **Settings → Developer settings →
GitHub Apps → New GitHub App**.

| Setting | Value |
| --- | --- |
| Name | gitkempt |
| Homepage URL | https://github.com/gitkempt/gitkempt |
| Callback URL | leave empty |
| Expire user authorization tokens | on |
| Request user authorization during installation | off |
| Enable Device Flow | **on** |
| Webhook → Active | **off** |
| Where can this app be installed | Any account |

Permissions, all **Read-only**:

| Repository | Organization |
| --- | --- |
| Actions, Contents, Issues, Metadata, Pull requests, Secrets | Members, Secrets |

No write permissions, no events. After creating it, copy the **Client ID**
(starts with `Iv`) into `GITKEMPT_CLIENT_ID` in `src/device-login.js`. The
client ID is public; do **not** generate a client secret or private key, the
CLI doesn't need them. Until it is set, `GITKEMPT_CLIENT_ID` can be passed as
an environment variable for testing.
