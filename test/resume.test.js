import test from 'node:test';
import assert from 'node:assert/strict';
import { inFlight, planResume, prBudget, resumeMessage, waiting } from '../src/resume.js';

const state = {
  prsOpened: { '2026-01-01': 2 },
  issues: {
    a: { key: 'a', stage: 'fixed' },
    b: { key: 'b', stage: 'queued', rank: 1 },
    c: { key: 'c', stage: 'queued', rank: 0 },
    d: { key: 'd', stage: 'verified' },
    e: { key: 'e', stage: 'needs_human' },
    f: { key: 'f', stage: 'pr_opened' },
  },
};

test('in-flight excludes queued and terminal issues', () => {
  assert.deepEqual(inFlight(state).map((i) => i.key), ['a', 'f']);
});

test('waiting is ordered by rank', () => {
  assert.deepEqual(waiting(state).map((i) => i.key), ['c', 'b']);
});

test('plan finishes in-flight work first and names the next stage', () => {
  const plan = planResume(state);
  assert.deepEqual(plan.work.map((w) => w.key), ['a', 'f', 'c', 'b']);
  assert.equal(plan.work[0].next, 'reviewed');
  assert.equal(resumeMessage(plan), 'resuming, 2 items in flight');
});

test('PR budget counts down per night and never goes negative', () => {
  assert.equal(prBudget(state, '2026-01-01', 5), 3);
  assert.equal(prBudget(state, '2026-01-02', 5), 5);
  assert.equal(prBudget(state, '2026-01-01', 1), 0);
  assert.equal(prBudget({ issues: {} }, 'x', 2), 2);
});
