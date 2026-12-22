/** Sleep for ms; if signal is given, resolve early (and clear the timer) when it aborts. */
export const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

/** Exponential backoff with a cap. attempt starts at 0. */
export const backoffMs = (attempt, base = 1000, cap = 60000) => Math.min(cap, base * 2 ** attempt);

/**
 * Retry fn with backoff. Retries only when shouldRetry(err) is true.
 * deps: { sleepFn, onRetry }.
 */
export async function withRetry(fn, options = {}) {
  const { retries = 3, base = 1000, cap = 60000, shouldRetry = () => true, sleepFn = sleep, onRetry = () => {} } = options;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !shouldRetry(err)) throw err;
      const wait = err.retryAfterMs ?? backoffMs(attempt, base, cap);
      onRetry({ attempt: attempt + 1, wait, error: err });
      await sleepFn(wait);
    }
  }
}

/** Model-call throttle: minimum delay between calls and a max per rolling hour. */
export function createThrottle({ delayMs, maxPerHour, now = () => Date.now(), sleepFn = sleep }) {
  const calls = [];
  return {
    async acquire() {
      for (;;) {
        const t = now();
        while (calls.length > 0 && t - calls[0] >= 3600000) calls.shift();
        const waits = [];
        if (calls.length > 0) waits.push(calls.at(-1) + delayMs - t);
        if (calls.length >= maxPerHour) waits.push(calls[0] + 3600000 - t);
        const wait = Math.max(0, ...waits);
        if (wait === 0) break;
        await sleepFn(wait);
      }
      calls.push(now());
    },
    get used() { return calls.length; },
  };
}
