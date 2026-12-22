import test from 'node:test';
import assert from 'node:assert/strict';
import { createScout, effortMinutes, rank, score } from '../src/agents/scout.js';
import { HttpError } from '../src/http.js';
import { issue, memLog, noSleep, storeWith } from './helpers.js';

test('effort strings become minutes, with a default', () => {
  assert.equal(effortMinutes('1h30min'), 90);
  assert.equal(effortMinutes('2d'), 960);
  assert.equal(effortMinutes(''), 30);
});

test('ranking prefers severity, then cheaper effort, and penalises vulnerabilities', () => {
  const ranked = rank([issue({ key: 'a', severity: 'MINOR' }), issue({ key: 'b', severity: 'CRITICAL', effort: '2h' }), issue({ key: 'c', severity: 'CRITICAL', effort: '5min' })]);
  assert.deepEqual(ranked.map((i) => i.key), ['c', 'b', 'a']);
  assert.ok(score(issue({ type: 'VULNERABILITY' })) < score(issue()));
});

test('scan queues a bounded batch and skips issues already handled', async () => {
  const store = storeWith(issue({ key: 'done' }));
  const sonar = { openIssues: async () => [issue({ key: 'done' }), issue({ key: 'n1', severity: 'BLOCKER' }), issue({ key: 'n2' }), issue({ key: 'n3' }), issue({ key: 'nofile', file: '' })] };
  const batch = await createScout({ sonar, store, log: memLog(), batchSize: 3, sleepFn: noSleep }).scan();
  assert.deepEqual(batch.map((i) => i.key), ['n1', 'n2']);
  assert.equal(store.get('n1').stage, 'queued');
  assert.equal(store.get('n3'), undefined);
});

test('dry-run scan reads and ranks but writes nothing', async () => {
  const store = storeWith();
  const log = memLog();
  const batch = await createScout({ sonar: { openIssues: async () => [issue()] }, store, log, batchSize: 5, sleepFn: noSleep }).scan({ persist: false });
  assert.equal(batch.length, 1);
  assert.equal(store.get('K-1'), undefined);
  assert.ok(log.lines.some((l) => l.startsWith('would-queue')));
});

test('a rate-limited Sonar call is retried', async () => {
  let n = 0;
  const sonar = { openIssues: async () => { if (n++ === 0) throw new HttpError(429, 'u', 1); return []; } };
  await createScout({ sonar, store: storeWith(), log: memLog(), batchSize: 1, sleepFn: noSleep }).scan();
  assert.equal(n, 2);
});
