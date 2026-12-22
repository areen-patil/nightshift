import test from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { readdirSync } from 'node:fs';
import { createLogger, logPrefix } from '../src/log.js';
import { resumeNotice } from '../src/resume.js';
import { createScout, WORKFLOW_REASON } from '../src/agents/scout.js';
import { createProcessRunner, minimalEnv } from '../src/clients/exec.js';
import { renderReport } from '../src/agents/reporter.js';
import { issue, memLog, noSleep, storeWith, tmp } from './helpers.js';

const clock = () => new Date('2026-01-02T03:04:05.000Z');

test('every log line is echoed to the console sink as well as the file', () => {
  const echoed = [];
  const log = createLogger({ dir: tmp(), clock, echo: (l) => echoed.push(l) });
  const line = log.event('heartbeat', { queued: 1 });
  assert.deepEqual(echoed, [line]);
});

test('dry-run logs use their own file family, never run-*.log', () => {
  const dir = tmp();
  const dry = createLogger({ dir, clock, prefix: logPrefix(true) });
  dry.event('start');
  assert.match(basename(dry.path), /^dry-run-.*\.log$/);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('run-')), []);
  assert.match(basename(createLogger({ dir, clock, prefix: logPrefix(false) }).path), /^run-/);
});

test('resuming is announced only for a real run with in-flight items in state', () => {
  const inflight = { issues: { a: { key: 'a', stage: 'fixed' } } };
  assert.equal(resumeNotice(inflight, false), 'resuming, 1 items in flight');
  assert.equal(resumeNotice(inflight, true), undefined);
  assert.equal(resumeNotice({ issues: { a: { key: 'a', stage: 'queued' }, b: { key: 'b', stage: 'verified' } } }, false), undefined);
  assert.equal(resumeNotice({ issues: {} }, false), undefined);
});

test('scout flags workflow-file findings as needs_human and never queues them', async () => {
  const store = storeWith();
  const log = memLog();
  const sonar = { openIssues: async () => [issue({ key: 'wf', file: '.github/workflows/ci.yml' }), issue({ key: 'ok' })] };
  const batch = await createScout({ sonar, store, log, batchSize: 5, sleepFn: noSleep }).scan();
  assert.deepEqual(batch.map((i) => i.key), ['ok']);
  assert.equal(store.get('wf').stage, 'needs_human');
  assert.equal(store.get('wf').reason, WORKFLOW_REASON);
  const md = renderReport({ date: 'd', state: store.state, logs: [] });
  assert.match(md, /## Needs you\n- \*\*wf\*\*: .*\.github\/workflows\/ci\.yml.*\n {2}- Why: token has no workflow permission/);
});

test('dry-run scan reports workflow findings without writing state', async () => {
  const store = storeWith();
  const log = memLog();
  const sonar = { openIssues: async () => [issue({ key: 'wf', file: '.github/workflows/ci.yml' })] };
  await createScout({ sonar, store, log, batchSize: 5, sleepFn: noSleep }).scan({ persist: false });
  assert.equal(store.get('wf'), undefined);
  assert.ok(log.lines.some((l) => l.startsWith('would-flag')));
});

test('child env is minimal: parent secrets are dropped, explicit values kept', () => {
  const parent = { PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'g', SONAR_TOKEN: 's', GEMINI_API_KEY: 'k' };
  assert.deepEqual(minimalEnv(parent, { GIT_TERMINAL_PROMPT: '0' }), { PATH: '/bin', HOME: '/h', GIT_TERMINAL_PROMPT: '0' });
});

test('a spawned process does not see the parent secrets', async () => {
  process.env.NS_TEST_SECRET = 'leak';
  try {
    const runProcess = createProcessRunner({ extraCommands: [process.execPath] });
    const res = await runProcess(process.execPath, ['-e', 'process.stdout.write(String(process.env.NS_TEST_SECRET) + "|" + process.env.EXPLICIT)'], { env: { EXPLICIT: 'yes' } });
    assert.equal(res.stdout, 'undefined|yes');
    assert.equal(res.code, 0);
    assert.equal((await runProcess(process.execPath, ['-e', 'process.exit(3)'])).code, 3);
  } finally {
    delete process.env.NS_TEST_SECRET;
  }
});
