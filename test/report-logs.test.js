import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkLiveGate, renderReport } from '../src/agents/reporter.js';
import { buildMorningReport, parseReportArgs } from '../src/report-cli.js';
import { HttpError } from '../src/http.js';
import { createSonarClient, safeGateStatus } from '../src/clients/sonar.js';
import { chainAround, fmtDuration, parseLogLines, parseVerifyArgs, printable, readRunLogs, summarizeLines, verifyCoverage, verifyLog } from '../src/logs.js';
import { tmp } from './helpers.js';

const at = (min, name = 'heartbeat') => `2026-01-01T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00.000Z ${name}`;
const beats = (from, to, step = 5) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => at(from + i * step));

test('parseLogLines skips junk and strips the comma of "resuming,"', () => {
  const ev = parseLogLines(['junk', at(1), '2026-01-01T00:02:00.000Z resuming, 1 items in flight', '2026-99-99T99:99:99.000Z bad']);
  assert.deepEqual(ev.map((e) => e.name), ['heartbeat', 'resuming']);
});

test('summarizeLines counts events and finds the largest gap', () => {
  const s = summarizeLines([at(0, 'start'), at(5), at(10, 'scan'), at(40), at(41, 'stop reason=signal'), at(50, 'resuming, 2 items in flight')]);
  assert.equal(s.heartbeats, 2);
  assert.equal(s.scans, 1);
  assert.equal(s.maxGapMs, 30 * 60000);
  assert.equal(s.durationMs, 50 * 60000);
  assert.equal(s.stops.length, 1);
  assert.equal(s.resumes.length, 1);
  assert.deepEqual(summarizeLines([]), { events: 0, first: undefined, last: undefined, durationMs: 0, heartbeats: 0, scans: 0, maxGapMs: 0, stops: [], resumes: [] });
});

test('fmtDuration and parseVerifyArgs', () => {
  assert.equal(fmtDuration(3723000), '1h 02m 03s');
  assert.deepEqual(parseVerifyArgs(['x.log', '--min-hours', '6', '--max-gap-minutes', '7']), { path: 'x.log', minHours: 6, maxGapMinutes: 7 });
  assert.deepEqual(parseVerifyArgs([]), { path: undefined, minHours: undefined, maxGapMinutes: 10 });
  assert.throws(() => parseVerifyArgs(['--min-hours']), /positive number/);
  assert.throws(() => parseVerifyArgs(['--min-hours', '-1']), /positive number/);
  assert.throws(() => parseVerifyArgs(['--nope']), /unknown option/);
});

test('verifyCoverage checks length and gaps', () => {
  const lim = { minHours: 1, maxGapMs: 10 * 60000 };
  assert.equal(verifyCoverage(beats(0, 120), lim).ok, true);
  assert.match(verifyCoverage(beats(0, 30), lim).problems[0], /covers 0\.50 h/);
  assert.match(verifyCoverage([...beats(0, 30), ...beats(60, 120)], lim).problems[0], /largest gap/);
  assert.match(verifyCoverage([], lim).problems[0], /no timestamped/);
});

const mkLogs = (...sets) => sets.map((lines, i) => ({ name: `run-${i}.log`, path: `runs/run-${i}.log`, lines }));
const resumed = (min) => [at(min, 'start'), at(min, 'resuming, 1 items in flight')];

test('chainAround follows resuming lines both ways and stops at a fresh start', () => {
  const logs = mkLogs([at(0, 'start')], [at(1, 'start')], resumed(2), resumed(3));
  assert.deepEqual(chainAround(logs, 2).map((l) => l.name), ['run-1.log', 'run-2.log', 'run-3.log']);
  assert.deepEqual(chainAround(logs, 0).map((l) => l.name), ['run-0.log']);
});

test('verifyLog prints facts for the newest log by default and exits 0 without --min-hours', () => {
  const logs = mkLogs([at(0, 'start'), at(5)], [at(100, 'start'), at(105), at(106, 'stop reason=signal')]);
  const r = verifyLog({ logs });
  assert.equal(r.code, 0);
  const text = r.out.join('\n');
  assert.match(text, /run-1\.log/);
  assert.match(text, /heartbeats: 1/);
  assert.match(text, /stop: .*stop reason=signal/);
  assert.match(text, /largest gap: 0h 05m 00s/);
});

test('verifyLog --min-hours passes on a chain and fails on a long restart gap', () => {
  const good = mkLogs([...beats(0, 180)], [at(185, 'start'), at(185, 'resuming, 1 items in flight'), ...beats(190, 400)]);
  const ok = verifyLog({ logs: good, path: 'runs/run-0.log', minHours: 6 });
  assert.equal(ok.code, 0, ok.out.join('\n'));
  assert.match(ok.out.join('\n'), /OK: 6 h covered/);
  assert.match(ok.out.join('\n'), /resuming:/);
  const bad = mkLogs([...beats(0, 180)], [at(300, 'start'), at(300, 'resuming, 1 items in flight'), ...beats(305, 400)]);
  const r = verifyLog({ logs: bad, minHours: 6 });
  assert.equal(r.code, 1);
  assert.match(r.out.join('\n'), /FAIL/);
  const alone = verifyLog({ logs: mkLogs(beats(0, 400)), minHours: 6, maxGapMinutes: 2 });
  assert.equal(alone.code, 1);
});

test('verifyLog reports a missing log or an empty directory with code 2', () => {
  assert.equal(verifyLog({ logs: [] }).code, 2);
  assert.equal(verifyLog({ logs: mkLogs([at(0)]), path: 'nope.log' }).code, 2);
  assert.equal(verifyLog({ logs: mkLogs([at(0)]), path: 'run-0.log' }).code, 0);
});

test('readRunLogs reads only run-*.log, oldest first', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'run-b.log'), `${at(2)}\r\n`);
  writeFileSync(join(dir, 'run-a.log'), `${at(1)}\n`);
  writeFileSync(join(dir, 'dry-run-c.log'), at(3));
  const logs = readRunLogs(dir);
  assert.deepEqual(logs.map((l) => l.name), ['run-a.log', 'run-b.log']);
  assert.equal(logs[1].lines[0], at(2));
});

const sample = {
  issues: {
    a: { key: 'a', rule: 'js:S1', message: 'Remove this unused import', file: 'x.js', stage: 'merged', prUrl: 'http://pr/1', gate: 'OK', verdict: { ok: true }, tests: { passed: true } },
    b: { key: 'b', rule: 'js:S2', file: 'y.js', stage: 'needs_human', reason: 'tests failed', verdict: { ok: false }, tests: { passed: false } },
    c: { key: 'c', rule: 'js:S3', stage: 'rejected', reason: 'no change' },
    d: { key: 'd', rule: 'js:S4', stage: 'merged', prNumber: 9 },
  },
};

test('report shows description, file, PR, gate and reviewer result per item, and a log summary', () => {
  const logs = [{ lines: [at(0, 'start pid=1'), at(5), at(6, 'scan open=1'), at(7, 'stop reason=signal')] }, { lines: [at(9, 'start pid=2'), at(9, 'resuming, 1 items in flight')] }];
  const md = renderReport({ date: 'D', state: sample, logs, liveGate: { error: 'HTTP 401' } });
  for (const part of [
    '- First start: 2026-01-01T00:00:00.000Z', '- Last event: 2026-01-01T00:09:00.000Z', '- Heartbeats in the logs: 1', '- Scans in the logs: 1',
    '- Fixes merged: 2', '- Rejected: 1', '- Needs you: 1', '- Stops: 1', '- Resumes: 1',
    'Remove this unused import (rule js:S1) in `x.js`', 'PR: http://pr/1', 'Quality gate on the PR: OK', 'Reviewer approved, tests passed',
    '- d: PR #9, gate not recorded', 'Reviewer no verdict recorded, tests not recorded', 'js:S2 (rule js:S2)', 'Reviewer not approved, tests failed',
    'could not be checked: HTTP 401',
  ]) assert.ok(md.includes(part), part);
  assert.match(renderReport({ date: 'D', state: { issues: {} }, logs: [] }), /First start: not in the logs/);
});

test('checkLiveGate returns the status, or the reason with secrets removed, and never throws', async () => {
  const clock = () => new Date('2026-01-01T00:00:00Z');
  assert.deepEqual(await checkLiveGate({ sonar: { branchGate: async () => ({ status: 'OK' }) }, clock }), { status: 'OK', checkedAt: '2026-01-01T00:00:00.000Z' });
  const failed = await checkLiveGate({ sonar: { branchGate: async () => { throw new Error('bad token sekret-token-1'); } }, secrets: ['sekret-token-1'] });
  assert.equal(failed.error, 'bad token ***');
  assert.deepEqual(await checkLiveGate({ sonar: { branchGate: async () => { throw new HttpError(500, 'https://sonarcloud.io/x'); } } }), { error: 'HTTP 500 for https://sonarcloud.io/x' });
  assert.deepEqual(await checkLiveGate({}), { error: 'no Sonar client available' });
});

test('printable puts any value on one clean, capped line', () => {
  assert.equal(printable('a\nb\r\nc\u001b[31md\u0000e\u2028f'), 'a b c [31md e f');
  assert.equal(printable(undefined), '');
  assert.equal(printable(42), '42');
  assert.equal(printable('x'.repeat(50), 10), 'xxxxxxx...');
  assert.equal(printable('x'.repeat(10), 10), 'xxxxxxxxxx');
  assert.ok(![...printable('\u001b]0;evil\u0007\n')].some((ch) => ch.charCodeAt(0) < 32));
});

test('unexpected gate status becomes UNKNOWN and an injected value prints on one line', async () => {
  const fetchFn = (status) => async () => ({ ok: true, status: 200, headers: { get: () => undefined }, json: async () => ({ projectStatus: { status, conditions: [] } }) });
  for (const s of ['OK', 'WARN', 'ERROR', 'NONE']) assert.equal((await createSonarClient({ token: 't', project: 'p', fetchFn: fetchFn(s) }).branchGate('main')).status, s);
  for (const s of ['OK\nFAKE line', 'ok', 5, {}]) assert.equal((await createSonarClient({ token: 't', project: 'p', fetchFn: fetchFn(s) }).branchGate('main')).status, 'UNKNOWN');
  assert.equal(safeGateStatus(undefined), 'UNKNOWN');
  const md = renderReport({ date: 'D', state: { issues: { k: { key: 'k', rule: 'r', stage: 'needs_human', message: 'bad\n## Fake\u001b[2J', reason: 'why\nnow' } } }, logs: [], liveGate: { error: 'boom\nforged line' } });
  assert.ok(md.includes('bad ## Fake [2J (rule r)'));
  assert.ok(md.includes('Why: why now'));
  assert.ok(md.includes('could not be checked: boom forged line'));
  assert.ok(!md.includes('\u001b'));
  const r = await buildMorningReport({ root: fixture(), argv: ['--date', '2026-01-01'], env: { SONAR_TOKEN: 't', SONAR_PROJECT_KEY: 'p' }, createSonar: () => ({ branchGate: async () => ({ status: 'ERROR\nforged' }) }) });
  assert.equal(r.gate, 'ERROR forged');
});

test('parseReportArgs', () => {
  assert.deepEqual(parseReportArgs([]), { date: undefined, gate: true });
  assert.deepEqual(parseReportArgs(['--date', '2026-02-03', '--no-gate']), { date: '2026-02-03', gate: false });
  assert.throws(() => parseReportArgs(['--date', 'tomorrow']), /--date needs/);
  assert.throws(() => parseReportArgs(['--date']), /--date needs/);
  assert.throws(() => parseReportArgs(['--x']), /unknown option/);
});

function fixture() {
  const root = tmp();
  mkdirSync(join(root, 'runs'));
  mkdirSync(join(root, 'state'));
  writeFileSync(join(root, 'state', 'state.json'), JSON.stringify({ version: 1, issues: sample.issues, prsOpened: {}, probe: null }));
  writeFileSync(join(root, 'runs', 'run-1.log'), `${[at(0, 'start pid=1'), at(5)].join('\n')}\n`);
  return root;
}

test('report command writes only the dated report and skips Sonar with --no-gate', async () => {
  const root = fixture();
  const stateBefore = readFileSync(join(root, 'state', 'state.json'), 'utf8');
  const createSonar = () => { throw new Error('must not be called'); };
  const r = await buildMorningReport({ argv: ['--date', '2026-01-01', '--no-gate'], root, env: { SONAR_TOKEN: 't0k3n-secret', SONAR_PROJECT_KEY: 'p' }, createSonar });
  assert.equal(r.path, join(root, 'runs', 'morning-report-2026-01-01.md'));
  assert.match(r.gate, /skipped with --no-gate/);
  assert.deepEqual(readdirSync(join(root, 'runs')).sort(), ['morning-report-2026-01-01.md', 'run-1.log']);
  assert.equal(readFileSync(join(root, 'state', 'state.json'), 'utf8'), stateBefore);
  const md = readFileSync(r.path, 'utf8');
  assert.match(md, /Heartbeats in the logs: 1/);
  assert.ok(!md.includes('t0k3n-secret'));
});

test('report command does a live check through the Sonar client, uses the night by default, and survives a failure', async () => {
  const root = fixture();
  let seen;
  const createSonar = (opts) => { seen = opts; return { branchGate: async () => ({ status: 'ERROR' }) }; };
  const now = Date.parse('2026-01-02T03:00:00Z');
  const r = await buildMorningReport({ root, env: { SONAR_TOKEN: 'tok', SONAR_PROJECT_KEY: 'proj', SONAR_ORG: 'org' }, createSonar, now });
  assert.equal(r.date, '2026-01-01');
  assert.equal(r.gate, 'ERROR');
  assert.deepEqual([seen.token, seen.project, seen.org], ['tok', 'proj', 'org']);
  assert.match(readFileSync(r.path, 'utf8'), /default branch: ERROR \(checked 2026-01-02T03:00:00\.000Z\)/);
  const boom = await buildMorningReport({ root, argv: ['--date', '2026-01-05'], env: { SONAR_TOKEN: 'tok', SONAR_PROJECT_KEY: 'proj' }, createSonar: () => ({ branchGate: async () => { throw new Error('offline'); } }), now });
  assert.equal(boom.gate, 'could not be checked: offline');
  const unset = await buildMorningReport({ root, argv: ['--date', '2026-01-06'], env: {}, now });
  assert.match(unset.gate, /not set/);
});

test('report command passes a fake fetch to the real Sonar client and reads RUNS_DIR/STATE_DIR from env', async () => {
  const root = tmp();
  mkdirSync(join(root, 'r'));
  const fetchFn = async () => ({ ok: true, status: 200, headers: { get: () => undefined }, json: async () => ({ projectStatus: { status: 'OK', conditions: [] } }) });
  const r = await buildMorningReport({ root, argv: ['--date', '2026-01-01'], env: { RUNS_DIR: 'r', STATE_DIR: 's', SONAR_TOKEN: 'tok', SONAR_PROJECT_KEY: 'proj' }, fetchFn });
  assert.equal(r.path, join(root, 'r', 'morning-report-2026-01-01.md'));
  assert.equal(r.gate, 'OK');
  assert.match(readFileSync(r.path, 'utf8'), /Issues tracked: 0/);
});
