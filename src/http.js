/** Thin JSON-over-fetch helper. HTTP errors carry status and retryAfterMs so callers can back off. */
export class HttpError extends Error {
  constructor(status, url, retryAfterMs) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export const isRetryable = (err) => err instanceof HttpError && (err.status === 429 || err.status >= 500);

export async function requestJson(fetchFn, url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetchFn(url, { method, headers: { accept: 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new HttpError(res.status, url.split('?')[0], retryAfterMs(res));
  return res.status === 204 ? {} : res.json();
}

function retryAfterMs(res) {
  const seconds = Number(res.headers?.get?.('retry-after'));
  return seconds > 0 ? seconds * 1000 : undefined;
}
