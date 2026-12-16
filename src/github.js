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

export class ReadOnlyError extends Error {}

/**
 * The client is read-only unless `allowWrites()` is called. Only the opt-in
 * cleanup (--prune-merged, after confirmation) ever calls it, so a normal scan
 * can't change anything even if a bug tried to.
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
    this.writesAllowed = false;
    this.onRequest = onRequest;
  }

  allowWrites() {
    this.writesAllowed = true;
  }

  url(path, params) {
    const u = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async request(method, path, { params, body, retries = 2 } = {}) {
    if (method !== 'GET' && !this.writesAllowed) {
      throw new ReadOnlyError(`refusing ${method} ${path}: gitkempt is read-only unless you opt in to cleanup`);
    }
    const url = this.url(path, params);
    if (new URL(url).origin !== new URL(this.baseUrl).origin) {
      throw new Error(`refusing to call ${new URL(url).origin}: gitkempt only talks to ${this.baseUrl}`);
    }
    this.onRequest?.(method, url);
    const headers = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': this.userAgent,
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body) headers['content-type'] = 'application/json';

    const res = await this.fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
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
          return this.request(method, path, { params, body, retries: retries - 1 });
        }
      }
    }

    if (res.status === 204) return { data: null, headers: res.headers };
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = (data && data.message) || res.statusText || 'request failed';
      throw new GitHubError(`${method} ${path}: ${res.status} ${msg}`, res.status, path);
    }
    return { data, headers: res.headers };
  }

  async get(path, params) {
    return (await this.request('GET', path, { params })).data;
  }

  async delete(path) {
    return (await this.request('DELETE', path)).data;
  }

  /**
   * Fetch every page of a list endpoint. `key` picks the array out of wrapped
   * responses like { workflows: [...] }. `max` caps the number of items.
   */
  async paginate(path, params = {}, { key, max = Infinity } = {}) {
    const out = [];
    let next = this.url(path, { per_page: 100, ...params });
    while (next && out.length < max) {
      const { data, headers } = await this.request('GET', next);
      const items = key ? data?.[key] ?? [] : data ?? [];
      out.push(...items);
      next = parseNextLink(headers.get('link'));
    }
    return out.slice(0, max);
  }
}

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
