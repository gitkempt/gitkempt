// "Log in with GitHub" for the terminal, using the OAuth device flow of the
// gitkempt GitHub App. No client secret, no server of ours: the CLI talks
// straight to github.com, you approve in your browser, and the token lives in
// memory for this run only. It is never written to disk.
//
// The app only has read permissions, so GitHub itself rejects any write made
// with this token, and it only sees orgs and repos where the app is installed.
//
// This file and src/github.js are the only places that make network calls.
// The two POSTs below go to GitHub's login endpoints to obtain a token; they
// can't change anything in your repos. All API calls stay GET-only.

/** Public client ID of the gitkempt GitHub App. Not a secret. */
export const GITKEMPT_CLIENT_ID = '';

const LOGIN_HOST = 'https://github.com';
const DEVICE_CODE_URL = `${LOGIN_HOST}/login/device/code`;
const TOKEN_URL = `${LOGIN_HOST}/login/oauth/access_token`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(fetchImpl, url, form) {
  if (url !== DEVICE_CODE_URL && url !== TOKEN_URL) throw new Error(`refusing to call ${url}`);
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'gitkempt' },
    body: new URLSearchParams(form).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.error) throw new Error(`GitHub login failed: ${res.status}`);
  return data;
}

/**
 * Run the device flow. `prompt` is called once with { userCode, verificationUri }
 * so the caller can show it. Resolves to an access token string.
 */
export async function deviceLogin({ clientId = GITKEMPT_CLIENT_ID, fetchImpl = globalThis.fetch, prompt, wait = sleep, now = () => Date.now() } = {}) {
  if (!clientId) throw new Error('GitHub login is not configured in this build (no client ID)');

  const code = await post(fetchImpl, DEVICE_CODE_URL, { client_id: clientId });
  if (code.error) throw new Error(loginError(code.error, code.error_description));
  await prompt({ userCode: code.user_code, verificationUri: code.verification_uri });

  let interval = (code.interval ?? 5) * 1000;
  const deadline = now() + (code.expires_in ?? 900) * 1000;
  while (now() < deadline) {
    await wait(interval);
    const t = await post(fetchImpl, TOKEN_URL, {
      client_id: clientId,
      device_code: code.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (t.access_token) return t.access_token;
    if (t.error === 'authorization_pending') continue;
    if (t.error === 'slow_down') {
      interval = (t.interval ?? interval / 1000 + 5) * 1000;
      continue;
    }
    throw new Error(loginError(t.error, t.error_description));
  }
  throw new Error('the login code expired; run gitkempt again');
}

function loginError(error, description) {
  if (error === 'access_denied') return 'login was cancelled in the browser';
  if (error === 'expired_token') return 'the login code expired; run gitkempt again';
  if (error === 'device_flow_disabled') return 'device login is disabled for this GitHub App';
  return `GitHub login failed: ${description || error}`;
}
