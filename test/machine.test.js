import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, escalate, isTerminal, markReverted, newIssue, nextStage, reached, reject, rewind, STAGES } from '../src/machine.js';

const base = { key: 'K' };

test('happy path walks every stage in order', () => {
  let i = newIssue(base);
  const seen = [i.stage];
  while (nextStage(i.stage)) {
    i = advance(i);
    seen.push(i.stage);
  }
  assert.deepEqual(seen, STAGES);
  assert.ok(isTerminal(i.stage));
});

test('advance merges facts and refuses terminal issues', () => {
  const i = advance(newIssue(base), { branch: 'b' });
  assert.equal(i.branch, 'b');
  assert.throws(() => advance({ key: 'K', stage: 'verified' }), /already verified/);
});

test('escalate and reject end an issue and never overwrite a finished one', () => {
  assert.equal(escalate(newIssue(base), 'why').stage, 'needs_human');
  assert.equal(reject(newIssue(base), 'why').reason, 'why');
  const done = { key: 'K', stage: 'verified' };
  assert.equal(escalate(done, 'x'), done);
});

test('reached compares positions on the happy path', () => {
  assert.ok(reached('merged', 'fixed'));
  assert.ok(!reached('queued', 'fixed'));
  assert.ok(!reached('needs_human', 'fixed'));
});

test('only a merged issue can be reverted', () => {
  assert.throws(() => markReverted(newIssue(base), 'x'));
  assert.equal(markReverted({ key: 'K', stage: 'merged' }, 'gate').stage, 'reverted');
});

test('rewind returns unfinished work to queued and leaves terminal issues alone', () => {
  const r = rewind({ key: 'K', stage: 'fixed', branch: 'b', diff: 'd' });
  assert.equal(r.stage, 'queued');
  assert.equal(r.branch, undefined);
  const done = { key: 'K', stage: 'rejected' };
  assert.equal(rewind(done), done);
});

test('nextStage is undefined for unknown and last stages', () => {
  assert.equal(nextStage('verified'), undefined);
  assert.equal(nextStage('nope'), undefined);
});
