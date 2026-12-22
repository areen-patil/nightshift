import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, createThrottle, sleep, withRetry } from '../src/throttle.js';

test('sleep resolves normally when no abort happens', async () => {
  const started = performance.now();
  const first = await sleep(5);
  const abort = new AbortController();
  const second = await sleep(5, abort.signal);
  const elapsed = performance.now() - started;
  assert.equal(first, undefined);
  assert.equal(second, undefined);
  assert.equal(abort.signal.aborted, false);
  // two 5ms sleeps actually waited (tolerate timer slack) and did not hang
  assert.ok(elapsed >= 8, `elapsed ${elapsed}ms`);
  assert.ok(elapsed < 5000, `elapsed ${elapsed}ms`);
});

test('sleep resolves early when the signal aborts, and immediately if already aborted', async () => {
  const abort = new AbortController();
  const started = Date.now();
  const p = sleep(60000, abort.signal);
  setTimeout(() => abort.abort(), 10);
  await p;
  assert.ok(Date.now() - started < 5000);
  const t2 = Date.now();
  await sleep(60000, abort.signal);
  assert.ok(Date.now() - t2 < 1000);
});

test('backoff doubles and caps', () => {
  assert.deepEqual([0, 1, 2, 10].map((n) => backoffMs(n, 100, 500)), [100, 200, 400, 500]);
});

test('withRetry retries then succeeds, honouring retryAfterMs', async () => {
  const waits = [];
  let n = 0;
  const result = await withRetry(async () => {
    if (++n < 3) throw Object.assign(new Error('x'), { retryAfterMs: 7 });
    return 'ok';
  }, { sleepFn: async (ms) => waits.push(ms) });
  assert.equal(result, 'ok');
  assert.deepEqual(waits, [7, 7]);
});

test('withRetry gives up after the limit or when not retryable', async () => {
  await assert.rejects(withRetry(async () => { throw new Error('a'); }, { retries: 1, sleepFn: async () => {} }), /a/);
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error('b'); }, { shouldRetry: () => false }), /b/);
  assert.equal(n, 1);
});

test('throttle spaces calls and enforces the hourly cap on a fake clock', async () => {
  let t = 0;
  const sleeps = [];
  const th = createThrottle({ delayMs: 10, maxPerHour: 2, now: () => t, sleepFn: async (ms) => { sleeps.push(ms); t += ms; } });
  await th.acquire();
  await th.acquire();
  assert.deepEqual(sleeps, [10]);
  await th.acquire();
  assert.equal(t, 3600000);
  assert.equal(th.used, 2);
});
