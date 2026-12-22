import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixer, summarizeDiff, branchName } from '../src/agents/fixer.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReviewer, hunks, installPlan, scopeProblems } from '../src/agents/reviewer.js';
import { fixPrompt } from '../src/clients/tirion.js';
import { issue, memLog, storeWith } from './helpers.js';

const DIFF = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -10,1 +10,2 @@\n-x\n+y\n+z\n';

const fakeGit = (over = {}) => ({
  dir: 'd', calls: [], exists: () => true, currentBranch: async () => 'nightshift/K-1',
  async cleanClone() { this.calls.push('clone'); }, async checkout() { this.calls.push('checkout'); },
  hasChanges: async () => true, async commitAll() { this.calls.push('commit'); }, diff: async () => DIFF, ...over,
});

const fixerWith = (git, exitCode = 0) => {
  const store = storeWith(issue());
  const tirion = { calls: 0, fix: async () => ({ exitCode, timedOut: false }) };
  return { store, fixer: createFixer({ git, tirion, store, log: memLog() }) };
};

test('fix branches, runs tirion, commits and records the diff', async () => {
  const git = fakeGit();
  const { store, fixer } = fixerWith(git);
  const out = await fixer.fix('K-1');
  assert.equal(out.stage, 'fixed');
  assert.equal(out.branch, 'nightshift/K-1');
  assert.match(out.diffSummary, /1 file\(s\) a.js; \+2 -1/);
  assert.deepEqual(git.calls, ['clone', 'checkout', 'commit']);
  assert.equal(store.get('K-1').exitCode, 0);
});

test('a finished fix is not redone', async () => {
  const git = fakeGit();
  const { fixer } = fixerWith(git);
  await fixer.fix('K-1');
  git.calls.length = 0;
  await fixer.fix('K-1');
  assert.deepEqual(git.calls, []);
});

test('lost workspace rewinds and redoes the fix', async () => {
  const git = fakeGit();
  const { fixer } = fixerWith(git);
  await fixer.fix('K-1');
  git.exists = () => false;
  git.calls.length = 0;
  const out = await fixer.fix('K-1');
  assert.equal(out.stage, 'fixed');
  assert.ok(git.calls.includes('clone'));
});

test('tirion failure or no change never reaches a PR', async () => {
  assert.equal((await fixerWith(fakeGit(), 2).fixer.fix('K-1')).stage, 'needs_human');
  assert.equal((await fixerWith(fakeGit({ hasChanges: async () => false })).fixer.fix('K-1')).stage, 'rejected');
});

test('helpers: diff summary, branch name and prompt', () => {
  assert.equal(summarizeDiff(''), '0 file(s) ; +0 -0');
  assert.equal(branchName({ key: 'AX:1/2' }), 'nightshift/AX-1-2');
  assert.match(fixPrompt(issue()), /Only change a.js near line 10/);
});

test('hunks and scope: only the flagged file and lines, plus context', () => {
  assert.deepEqual(hunks(DIFF), [{ file: 'a.js', start: 10, end: 11 }]);
  assert.deepEqual(scopeProblems(issue(), DIFF), []);
  assert.match(scopeProblems(issue({ line: 100, endLine: 100 }), DIFF)[0], /outside/);
  assert.match(scopeProblems(issue({ file: 'b.js' }), DIFF)[0], /touches a.js/);
  assert.deepEqual(scopeProblems(issue(), ''), ['empty diff']);
});

const reviewerFor = (code, diff = DIFF, sonar = {}) => {
  const store = storeWith({ ...issue(), stage: 'fixed', diff });
  const run = async () => ({ code, stdout: 'out', stderr: '' });
  return { store, reviewer: createReviewer({ git: { dir: 'd' }, run, testCommand: 'npm test', store, log: memLog(), sonar }) };
};

test('review approves a scoped fix whose tests pass', async () => {
  const { reviewer } = reviewerFor(0);
  const out = await reviewer.review('K-1');
  assert.equal(out.stage, 'reviewed');
  assert.ok(out.verdict.ok);
  assert.ok(out.tests.passed);
  assert.equal((await reviewer.review('K-1')).stage, 'reviewed');
});

test('review sends failing tests and out-of-scope diffs to a human', async () => {
  const failed = await reviewerFor(1).reviewer.review('K-1');
  assert.equal(failed.stage, 'needs_human');
  assert.equal(failed.reason, 'tests failed');
  const scope = await reviewerFor(0, DIFF.replace('+++ b/a.js', '+++ b/other.js')).reviewer.review('K-1');
  assert.match(scope.reason, /^scope:/);
});

test('new Sonar issues on the PR fail the check', async () => {
  const sonar = { openIssues: async () => [issue({ key: 'new' })] };
  const { reviewer } = reviewerFor(0, DIFF, sonar);
  assert.deepEqual(await reviewer.checkNoNewIssues(issue(), 5), { ok: false, count: 1, keys: ['new'] });
  sonar.openIssues = async () => [];
  assert.equal((await reviewer.checkNoNewIssues(issue(), 5)).ok, true);
});

test('install plan: lockfile uses npm ci, no scripts; skips when deps exist or no package.json', () => {
  const only = (...files) => (path) => files.some((f) => path.endsWith(f));
  assert.deepEqual(installPlan('d', only('package.json', 'package-lock.json')), ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']);
  assert.deepEqual(installPlan('d', only('package.json')), ['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund']);
  assert.equal(installPlan('d', only('package.json', 'node_modules')), null);
  assert.equal(installPlan('d', only()), null);
});

test('review installs dependencies before running tests and escalates if the install fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ns-rev-'));
  writeFileSync(join(dir, 'package.json'), '{}');
  const make = (installCode) => {
    const calls = [];
    const store = storeWith(issue({ stage: 'fixed', diff: DIFF, file: 'a.js', line: 10 }));
    const run = async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: args[0] === 'install' ? installCode : 0, stdout: '', stderr: '' }; };
    return { calls, reviewer: createReviewer({ git: { dir }, run, testCommand: 'npm test', store, log: memLog(), sonar: {} }) };
  };
  const good = make(0);
  assert.equal((await good.reviewer.review('K-1')).stage, 'reviewed');
  assert.deepEqual(good.calls, ['npm install --ignore-scripts --no-audit --no-fund', 'npm test']);
  const bad = make(1);
  const out = await bad.reviewer.review('K-1');
  assert.equal(out.stage, 'needs_human');
  assert.match(out.reason, /dependencies failed to install/);
  assert.deepEqual(bad.calls, ['npm install --ignore-scripts --no-audit --no-fund']);
});
