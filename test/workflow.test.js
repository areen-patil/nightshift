import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { checkpointSaver, createIssueRunner, issueWorkflow, loadCheckpoint } from '../src/workflow.js';
import { memLog, tmp } from './helpers.js';

const model = () => scriptedModel({ id: 'scripted-summarizer', turns: [() => ({ content: 'A tidy two sentence summary.' })] });

function fakePipeline(calls, { crashAt } = {}) {
  const step = (name) => async (key, extra) => {
    if (name === crashAt) throw new Error(`crash in ${name}`);
    calls.push(name);
    return name === 'review' ? { stage: 'reviewed', facts: `facts ${key}` } : extra === undefined ? name : name;
  };
  return { fix: step('fix'), review: step('review'), throttle: async () => { calls.push('throttle'); return { stage: 'reviewed' }; }, openPr: step('openPr'), gate: step('gate'), merge: step('merge'), verify: step('verify') };
}

test('the workflow runs every step in order through Omega', async () => {
  const calls = [];
  const dir = join(tmp(), 'cp');
  const runner = createIssueRunner({ pipeline: fakePipeline(calls), model: model(), checkpointDir: dir, log: memLog() });
  const result = await runner.run('K-1');
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls, ['fix', 'review', 'throttle', 'openPr', 'gate', 'merge', 'verify']);
  assert.ok(loadCheckpoint(dir, 'K-1'));
});

test('after a failure the next run resumes from the saved checkpoint without redoing finished steps', async () => {
  const dir = join(tmp(), 'cp');
  const first = [];
  const failed = await createIssueRunner({ pipeline: fakePipeline(first, { crashAt: 'merge' }), model: model(), checkpointDir: dir, log: memLog() }).run('K-1');
  assert.notEqual(failed.status, 'succeeded');
  assert.ok(!first.includes('merge'));
  const second = [];
  const resumed = await createIssueRunner({ pipeline: fakePipeline(second), model: model(), checkpointDir: dir, log: memLog() }).run('K-1');
  assert.equal(resumed.status, 'succeeded');
  assert.ok(!second.includes('fix'));
  assert.ok(!second.includes('openPr'));
  assert.ok(second.includes('merge'));
});

test('checkpoint saver ignores other events and the workflow is well formed', () => {
  const dir = join(tmp(), 'cp');
  checkpointSaver(dir, 'K')({ kind: 'other' });
  assert.equal(loadCheckpoint(dir, 'K'), undefined);
  assert.ok(issueWorkflow(model()));
});

test('a failed workflow logs why, and returns the reason to the scheduler', async () => {
  const log = memLog();
  const runner = createIssueRunner({ pipeline: fakePipeline([], { crashAt: 'verify' }), model: model(), checkpointDir: join(tmp(), 'cp'), log });
  const result = await runner.run('K-1');
  assert.notEqual(result.status, 'succeeded');
  assert.match(String(result.error), /crash in verify/);
  assert.ok(log.lines.some((l) => l.startsWith('workflow-end') && l.includes('crash in verify')));
});
