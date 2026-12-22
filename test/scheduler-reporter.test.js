import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScheduler, nightOf } from '../src/scheduler.js';
import { readLogs, renderReport, restartsFromLogs, writeReport } from '../src/agents/reporter.js';
import { createPipeline, factsFor } from '../src/pipeline.js';
import { sleep } from '../src/throttle.js';
import { issue, memLog, storeWith, tmp } from './helpers.js';

const cfg = { heartbeatMs: 10, pollMs: 20, maxPrsPerNight: 1, dryRun: false };

function sched({ dryRun = false, run, scan, signal } = {}) {
  let t = 0;
  const log = memLog();
  const store = storeWith(issue({ key: 'a' }), issue({ key: 'b' }));
  const scheduler = createScheduler({
    scout: { scan: scan ?? (async () => []) }, runIssue: run ?? (async () => ({ status: 'succeeded' })), noteFailure: (k, e) => log.event('failed', { k, e }),
    store, log, config: { ...cfg, dryRun }, sleepFn: async (ms) => { t += ms; }, clock: () => t, signal,
  });
  return { scheduler, log, store };
}

test('night rolls over at noon so after-midnight work belongs to the evening before', () => {
  assert.equal(nightOf(Date.parse('2026-01-02T03:00:00Z')), '2026-01-01');
  assert.equal(nightOf(Date.parse('2026-01-02T13:00:00Z')), '2026-01-02');
});

test('a cycle works every queued issue and reports failures', async () => {
  const ran = [];
  const { scheduler, log } = sched({ run: async (k) => { ran.push(k); return { status: k === 'b' ? 'failed' : 'succeeded' }; } });
  await scheduler.cycle();
  assert.deepEqual(ran.sort(), ['a', 'b']);
  assert.ok(log.lines.some((l) => l.startsWith('failed')));
});

test('the nightly PR cap stops new work', async () => {
  const { scheduler, log, store } = sched();
  store.countPr(nightOf(0));
  await scheduler.cycle();
  assert.ok(log.lines.some((l) => l.startsWith('pr-cap-reached')));
});

test('an API error backs off and the loop survives', async () => {
  const { scheduler, log } = sched({ scan: async () => { throw new Error('503'); } });
  await scheduler.cycle();
  assert.ok(log.lines.some((l) => l.startsWith('cycle-error')));
});

test('dry-run only scans', async () => {
  let ran = 0;
  const { scheduler } = sched({ dryRun: true, run: async () => { ran++; return { status: 'succeeded' }; } });
  await scheduler.run();
  assert.equal(ran, 0);
});

test('the loop idles with heartbeats and stops on signal instead of exiting when empty', async () => {
  const abort = new AbortController();
  let scans = 0;
  const { scheduler, log } = sched({ signal: abort.signal, scan: async () => { if (++scans === 3) abort.abort(); return []; } });
  await scheduler.run();
  assert.equal(scans, 3);
  assert.ok(log.lines.some((l) => l.startsWith('heartbeat')));
  assert.ok(log.lines.at(-1).startsWith('stop'));
});

test('an abort during an idle nap stops the loop promptly using the real sleep', async () => {
  const abort = new AbortController();
  const log = memLog();
  const scheduler = createScheduler({
    scout: { scan: async () => [] }, runIssue: async () => ({ status: 'succeeded' }), noteFailure: () => {},
    store: storeWith(), log, config: { heartbeatMs: 300000, pollMs: 300000, maxPrsPerNight: 1, dryRun: false },
    sleepFn: sleep, clock: () => Date.now(), signal: abort.signal,
  });
  setTimeout(() => abort.abort(), 20);
  const started = Date.now();
  await scheduler.run();
  assert.ok(Date.now() - started < 5000);
  assert.ok(log.lines.at(-1).startsWith('stop'));
});

const LOG1 = ['2026-01-01T01:00:00.000Z start pid=1', '2026-01-01T03:12:00.000Z heartbeat'];
const LOG2 = ['2026-01-01T03:13:00.000Z start pid=2', '2026-01-01T03:13:00.001Z resuming, 1 items in flight'];

test('restarts come only from the real logs', () => {
  const logs = [{ name: 'run-1.log', lines: LOG1 }, { name: 'run-2.log', lines: LOG2 }];
  assert.deepEqual(restartsFromLogs(logs), [{ stoppedAt: '2026-01-01T03:12:00.000Z', resumedAt: '2026-01-01T03:13:00.001Z', note: 'resuming, 1 items in flight' }]);
  assert.deepEqual(restartsFromLogs([logs[0]]), []);
});

test('the report has every section and only recorded entries', () => {
  const state = { issues: {
    a: { key: 'a', rule: 'r', file: 'f', stage: 'verified', prUrl: 'http://pr/1' },
    b: { key: 'b', rule: 'r', stage: 'rejected', reason: 'no change' },
    c: { key: 'c', rule: 'r', file: 'g', stage: 'needs_human', reason: 'tests failed' },
    d: { key: 'd', rule: 'r', stage: 'fixed' },
  } };
  const md = renderReport({ date: '2026-01-01', state, logs: [{ lines: LOG1 }, { lines: LOG2 }], liveGate: { status: 'OK', checkedAt: 'T0' } });
  for (const part of ['## Fixed', 'http://pr/1', '## Rejected', 'no change', 'stopped at 2026-01-01T03:12:00.000Z', 'default branch: OK (checked T0)', '## Needs you', 'tests failed', 'In progress: 1']) assert.ok(md.includes(part), part);
  assert.match(renderReport({ date: 'x', state: { issues: {} }, logs: [] }), /could not be checked: not requested/);
});

test('writeReport reads logs from disk and writes the dated file', () => {
  const dir = tmp();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'run-1.log'), `${LOG1.join('\n')}\n`);
  writeFileSync(join(dir, 'notes.txt'), 'ignored');
  assert.equal(readLogs(dir).length, 1);
  const path = writeReport({ runsDir: dir, date: '2026-01-01', store: storeWith(issue()) });
  assert.match(readFileSync(path, 'utf8'), /Nightshift morning report, 2026-01-01/);
});

test('pipeline: throttle only for live issues, failures retry then escalate', async () => {
  const store = storeWith(issue());
  let acquired = 0;
  const log = memLog();
  const p = createPipeline({ fixer: { fix: async () => store.get('K-1') }, reviewer: { review: async () => store.get('K-1') }, gatekeeper: {}, throttle: { acquire: async () => { acquired++; } }, store, log });
  await p.throttle('K-1');
  assert.equal(acquired, 1);
  assert.equal((await p.fix('K-1')), 'queued');
  assert.match((await p.review('K-1')).facts, /js:S1/);
  p.noteFailure('K-1', 'boom');
  p.noteFailure('K-1', 'boom');
  assert.equal(store.get('K-1').stage, 'queued');
  p.noteFailure('K-1', 'boom');
  assert.equal(store.get('K-1').stage, 'needs_human');
  await p.throttle('K-1');
  assert.equal(acquired, 1);
  assert.match(factsFor(issue()), /Tests passed/);
});

test('opening a PR first restores local work that was lost, but only before a PR exists', async () => {
  const run = async (stage) => {
    const store = storeWith(issue({ stage }));
    const calls = [];
    const p = createPipeline({
      fixer: { fix: async () => { calls.push('fix'); return store.get('K-1'); } },
      reviewer: { review: async () => { calls.push('review'); return store.get('K-1'); } },
      gatekeeper: { openPr: async () => { calls.push('openPr'); return store.get('K-1'); } },
      throttle: { acquire: async () => {} }, store, log: memLog(),
    });
    await p.openPr('K-1', 'summary');
    return calls;
  };
  assert.deepEqual(await run('reviewed'), ['fix', 'review', 'openPr']);
  assert.deepEqual(await run('fixed'), ['fix', 'review', 'openPr']);
  assert.deepEqual(await run('pr_opened'), ['openPr']);
});
