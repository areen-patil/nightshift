import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatekeeper, prBody } from '../src/agents/gatekeeper.js';
import { createProbe } from '../src/agents/probe.js';
import { issue, memLog, storeWith } from './helpers.js';

const reviewed = () => ({ ...issue(), stage: 'reviewed', branch: 'nightshift/K-1', diffSummary: '1 file', tests: { passed: true }, verdict: { ok: true } });

function setup({ gate = 'OK', prs = {}, fresh = { ok: true }, existing, store = storeWith(reviewed()) } = {}) {
  const calls = [];
  const github = {
    findPr: async () => existing,
    createPr: async (a) => { calls.push(['createPr', a.base]); return { number: 7, url: 'u7' }; },
    getPr: async () => ({ merged: false, ...prs }),
    merge: async () => { calls.push(['merge']); return { sha: 'abc' }; },
    close: async (n) => calls.push(['close', n]),
  };
  const git = { push: async (b) => calls.push(['push', b]), revertCommit: async () => calls.push(['revert']) };
  const sonar = { prGate: async () => ({ status: gate }), branchGate: async () => ({ status: gate }) };
  const reviewer = { checkNoNewIssues: async () => fresh };
  let t = 0;
  const keeper = createGatekeeper({ git, github, sonar, reviewer, store, log: memLog(), base: async () => 'main', night: 'n', maxPrs: 1, gateTimeoutMs: 100, pollMs: 50, sleepFn: async (ms) => { t += ms; }, clock: () => t });
  return { keeper, store, calls };
}

test('full happy path: PR, gate, merge, verify, with the PR cap counted', async () => {
  const { keeper, store, calls } = setup();
  assert.equal((await keeper.openPr('K-1', 'summary')).stage, 'pr_opened');
  assert.equal((await keeper.awaitGate('K-1')).stage, 'gate_passed');
  assert.equal((await keeper.merge('K-1')).stage, 'merged');
  assert.equal((await keeper.verify('K-1')).stage, 'verified');
  assert.deepEqual(calls.map((c) => c[0]), ['push', 'createPr', 'merge']);
  assert.equal(store.state.prsOpened.n, 1);
});

test('restart reuses the existing PR instead of opening a duplicate', async () => {
  const { keeper, calls, store } = setup({ existing: { number: 3, url: 'u3' } });
  const out = await keeper.openPr('K-1');
  assert.equal(out.prNumber, 3);
  assert.deepEqual(calls, []);
  assert.equal(store.state.prsOpened.n, undefined);
});

test('an already merged PR is not merged twice', async () => {
  const { keeper, calls } = setup({ prs: { merged: true, mergeSha: 'zzz' } });
  await keeper.openPr('K-1');
  await keeper.awaitGate('K-1');
  const out = await keeper.merge('K-1');
  assert.equal(out.mergeSha, 'zzz');
  assert.ok(!calls.some((c) => c[0] === 'merge'));
});

test('the nightly cap stops new PRs', async () => {
  const store = storeWith(reviewed());
  store.countPr('n');
  const { keeper } = setup({ store });
  assert.equal((await keeper.openPr('K-1')).stage, 'reviewed');
});

test('a failing gate or new issues close the PR and need a human', async () => {
  const failed = setup({ gate: 'ERROR' });
  await failed.keeper.openPr('K-1');
  const out = await failed.keeper.awaitGate('K-1');
  assert.equal(out.stage, 'needs_human');
  assert.match(out.reason, /ERROR/);
  assert.ok(failed.calls.some((c) => c[0] === 'close'));
  const dirty = setup({ fresh: { ok: false, count: 2 } });
  await dirty.keeper.openPr('K-1');
  assert.match((await dirty.keeper.awaitGate('K-1')).reason, /2 new Sonar/);
});

test('a gate that never reports times out to a human', async () => {
  const { keeper } = setup({ gate: 'NONE' });
  await keeper.openPr('K-1');
  assert.match((await keeper.awaitGate('K-1')).reason, /TIMEOUT/);
});

test('no merge without reviewer approval', async () => {
  const store = storeWith({ ...reviewed(), stage: 'gate_passed', prNumber: 7, verdict: { ok: false } });
  const out = await setup({ store }).keeper.merge('K-1');
  assert.equal(out.stage, 'needs_human');
});

test('a merge that breaks the default-branch gate is reverted with a revert PR', async () => {
  const store = storeWith({ ...reviewed(), stage: 'merged', prNumber: 7, mergeSha: 'abc' });
  const { keeper, calls } = setup({ store, gate: 'ERROR' });
  const out = await keeper.verify('K-1');
  assert.equal(out.stage, 'reverted');
  assert.equal(out.revertPr, 7);
  assert.deepEqual(calls.map((c) => c[0]), ['revert', 'push', 'createPr']);
});

test('verify ignores issues that are not merged', async () => {
  assert.equal((await setup().keeper.verify('K-1')).stage, 'reviewed');
});

test('PR body carries the evidence', () => {
  const body = prBody({ ...reviewed(), gate: 'OK' }, 'Does a thing.');
  for (const part of ['K-1', 'js:S1', 'MAJOR', '1 file', 'passed', 'approved', 'OK', 'Does a thing.']) assert.ok(body.includes(part), part);
});

function probeWith({ status = 'OK', prior, existing } = {}) {
  const calls = [];
  let t = 0;
  const store = storeWith();
  if (prior) store.setProbe(prior);
  const git = { cleanClone: async () => calls.push('clone'), checkout: async () => {}, writeProbeFile: async () => {}, commitAll: async () => {}, push: async () => calls.push('push') };
  const github = { findPr: async () => existing, createPr: async () => { calls.push('createPr'); return { number: 9 }; }, close: async () => calls.push('close') };
  const sonar = { prGate: async () => ({ status }) };
  const probe = createProbe({ git, github, sonar, store, log: memLog(), base: async () => 'main', gateTimeoutMs: 100, pollMs: 50, sleepFn: async (ms) => { t += ms; }, clock: () => t, night: 'n' });
  return { probe, store, calls };
}

test('gate probe opens a PR, sees a gate, closes it and records the result', async () => {
  const { probe, store, calls } = probeWith();
  assert.deepEqual(await probe.run(), { ok: true, pr: 9, status: 'OK' });
  assert.deepEqual(calls, ['clone', 'push', 'createPr', 'close']);
  assert.ok(store.state.probe.ok);
});

test('gate probe fails when Sonar never reports a gate, and is skipped once passed', async () => {
  assert.equal((await probeWith({ status: 'NONE' }).probe.run()).ok, false);
  const { probe, calls } = probeWith({ prior: { ok: true, pr: 1 } });
  assert.equal((await probe.run()).pr, 1);
  assert.deepEqual(calls, []);
  const reuse = probeWith({ existing: { number: 4 } });
  assert.equal((await reuse.probe.run()).pr, 4);
});
