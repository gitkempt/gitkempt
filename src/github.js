// Minimal GitHub REST client: auth, pagination, rate limits, graceful errors.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(message, status, path) {
    super(message);
    this.status = status;
    this.path = path;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Read-only GitHub client. It can only send GET requests: there is no method,
 * option or flag to send anything else, and it only talks to the API host.
 * gitkempt never creates, changes or deletes anything on GitHub.
 */
export class GitHubClient {
  constructor({ token, baseUrl = API, fetchImpl = globalThis.fetch, userAgent = 'gitkempt', onRequest } = {}) {
    this.token = token;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.userAgent = userAgent;
    this.requests = 0;
    this.rateRemaining = null;
    this.rateReset = null;
    this.onRequest = onRequest;
  }

  url(path, params) {
    const u = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async #getRaw(path, params, retries = 2) {
    const url = this.url(path, params);
    if (new URL(url).origin !== new URL(this.baseUrl).origin) {
      throw new Error(`refusing to call ${new URL(url).origin}: gitkempt only talks to ${this.baseUrl}`);
    }
    const headers = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': this.userAgent,
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;

    this.onRequest?.('GET', url);
    // The method is fixed here and nowhere else. No request body is ever sent.
    const res = await this.fetch(url, { method: 'GET', headers });
    this.requests++;
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining !== null) {
      this.rateRemaining = Number(remaining);
      this.rateReset = Number(res.headers.get('x-ratelimit-reset'));
    }

    // Secondary rate limits: back off and retry a couple of times.
    if ((res.status === 403 || res.status === 429) && retries > 0) {
      const retryAfter = Number(res.headers.get('retry-after'));
      if (retryAfter || remaining === '0') {
        const waitMs = retryAfter ? retryAfter * 1000 : Math.max(0, this.rateReset * 1000 - Date.now()) + 1000;
        if (waitMs <= 60_000) {
          await sleep(waitMs);
          return this.#getRaw(path, params, retries - 1);
        }
      }
    }

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = (data && data.message) || res.statusText || 'request failed';
      throw new GitHubError(`GET ${path}: ${res.status} ${msg}`, res.status, path);
    }
    return { data, headers: res.headers };
  }

  async get(path, params) {
    return (await this.#getRaw(path, params)).data;
  }

  /**
   * Fetch every page of a list endpoint. `key` picks the array out of wrapped
   * responses like { workflows: [...] }. `max` caps the number of items.
   */
  async paginate(path, params = {}, { key, max = Infinity } = {}) {
    const out = [];
    let next = this.url(path, { per_page: 100, ...params });
    while (next && out.length < max) {
      const { data, headers } = await this.#getRaw(next);
      const items = key ? data?.[key] ?? [] : data ?? [];
      out.push(...items);
      next = parseNextLink(headers.get('link'));
    }
    return out.slice(0, max);
  }
}

// Nobody can bolt a write method onto the client at runtime.
Object.freeze(GitHubClient.prototype);

export function parseNextLink(link) {
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = part.match(/<([^>]+)>;\s*rel="next"/);
    if (m) return m[1];
  }
  return null;
}

/** Run `fn` over `items` with at most `limit` in flight. Keeps order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}
