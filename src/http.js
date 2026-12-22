/** Thin JSON-over-fetch helper. HTTP errors carry status and retryAfterMs so callers can back off. */
export class HttpError extends Error {
  constructor(status, url, retryAfterMs) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export const isRetryable = (err) => err instanceof HttpError && (err.status === 429 || err.status >= 500);

export const ALLOWED_HOSTS = ['api.github.com', 'sonarcloud.io'];

/** Parse and vet a URL before any request: https only, known host, no credentials or port. */
export function assertAllowedUrl(raw, hosts = ALLOWED_HOSTS) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error('blocked URL: not a valid URL');
  }
  if (url.protocol !== 'https:') throw new Error(`blocked URL: scheme ${url.protocol} is not allowed, https: is required`);
  if (!hosts.includes(url.hostname)) throw new Error(`blocked URL: host ${url.hostname} is not in the allow-list`);
  if (url.username || url.password || url.port) throw new Error('blocked URL: credentials and ports are not allowed');
  return url;
}

/** Build a URL with every path segment and query value encoded. Dot segments are refused. */
export function buildUrl(origin, segments, params = {}) {
  const encoded = segments.map((segment) => {
    const text = String(segment);
    if (text === '' || text === '.' || text === '..') throw new Error(`blocked URL: bad path segment "${text}"`);
    return encodeURIComponent(text);
  });
  const url = new URL(`/${encoded.join('/')}`, origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

export async function requestJson(fetchFn, rawUrl, { method = 'GET', headers = {}, body } = {}) {
  const url = assertAllowedUrl(rawUrl);
  const res = await fetchFn(url.href, { method, headers: { accept: 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new HttpError(res.status, `${url.origin}${url.pathname}`, retryAfterMs(res));
  return res.status === 204 ? {} : res.json();
}

function retryAfterMs(res) {
  const seconds = Number(res.headers?.get?.('retry-after'));
  return seconds > 0 ? seconds * 1000 : undefined;
}
