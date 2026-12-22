import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createSonarClient, toIssue } from '../src/clients/sonar.js';
import { createGithubClient } from '../src/clients/github.js';
import { createGitClient } from '../src/clients/git.js';
import { createTirionClient } from '../src/clients/tirion.js';
import { HttpError, isRetryable, requestJson } from '../src/http.js';
import { response, tmp } from './helpers.js';

const recorder = (...bodies) => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return bodies.shift() ?? response({}); };
  return { calls, fetchFn };
};

test('http: errors carry status and retry-after, 204 is empty', async () => {
  const { fetchFn } = recorder(response({}, 429, { 'retry-after': '3' }), response({}, 204), response({}, 404));
  await assert.rejects(requestJson(fetchFn, 'https://api.github.com/y?z=1'), (e) => e instanceof HttpError && e.status === 429 && e.retryAfterMs === 3000 && !e.message.includes('z=1'));
  assert.deepEqual(await requestJson(fetchFn, 'https://sonarcloud.io/x'), {});
  await assert.rejects(requestJson(fetchFn, 'https://sonarcloud.io/x'), (e) => e.retryAfterMs === undefined && !isRetryable(e));
  assert.ok(isRetryable(new HttpError(503, 'u')));
});

test('sonar: issues are mapped and PR/branch scopes are passed through', async () => {
  const raw = { key: 'K', rule: 'r', severity: 'MAJOR', type: 'BUG', message: 'm', component: 'proj:src/a.js', textRange: { startLine: 4, endLine: 6 }, effort: '5min' };
  const { calls, fetchFn } = recorder(response({ issues: [raw] }), response({ projectStatus: { status: 'OK', conditions: [1] } }), response({}));
  const sonar = createSonarClient({ token: 't', org: 'o', project: 'p', fetchFn });
  const [issue] = await sonar.openIssues({ pullRequest: '5' });
  assert.deepEqual([issue.file, issue.line, issue.endLine], ['src/a.js', 4, 6]);
  assert.match(calls[0].url, /pullRequest=5/);
  assert.equal(calls[0].init.headers.authorization, 'Bearer t');
  assert.deepEqual(await sonar.prGate(5), { status: 'OK', conditions: [1] });
  assert.equal((await sonar.branchGate('main')).status, 'NONE');
  assert.equal(toIssue({ key: 'a' }).line, 0);
});

test('github: PR lifecycle calls', async () => {
  const pr = { number: 2, html_url: 'u', state: 'open', merged: false, head: { sha: 's' } };
  const { calls, fetchFn } = recorder(response({ default_branch: 'main' }), response([]), response([pr]), response(pr), response(pr), response({ sha: 'm' }), response({}), response({}));
  const gh = createGithubClient({ token: 't', repo: 'o/r', fetchFn });
  assert.equal(await gh.defaultBranch(), 'main');
  assert.equal(await gh.findPr('b'), undefined);
  assert.equal((await gh.findPr('b')).number, 2);
  assert.equal((await gh.createPr({ branch: 'b', base: 'main', title: 't', body: 'x' })).url, 'u');
  assert.equal((await gh.getPr(2)).sha, 's');
  assert.deepEqual(await gh.merge(2), { sha: 'm' });
  await gh.close(2, 'why');
  assert.match(calls[1].url, /head=o%3Ab/);
  assert.equal(calls.at(-1).init.method, 'PATCH');
  assert.equal(JSON.parse(calls.at(-1).init.body).state, 'closed');
});

test('git: never forces, keeps the token out of argv, and surfaces failures', async () => {
  const seen = [];
  const run = async (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    if (args[0] === 'status') return { code: 0, stdout: ' M a.js\n', stderr: '' };
    if (args[0] === 'diff') return { code: 0, stdout: 'a.js\nb.js', stderr: '' };
    if (args[0] === 'ls-remote') return { code: 0, stdout: 'abc\trefs/heads/x', stderr: '' };
    if (args[0] === 'rev-parse') return { code: 0, stdout: 'br\n', stderr: '' };
    return { code: args[0] === 'boom' ? 1 : 0, stdout: '', stderr: 'bad' };
  };
  const git = createGitClient({ repo: 'o/r', token: 'sekret', workdir: tmp(), run });
  await git.cleanClone();
  await git.checkout('b');
  assert.ok(await git.hasChanges());
  await git.commitAll('m');
  await git.push('b');
  await git.revertCommit('abc1234', 'rb');
  assert.deepEqual(await git.changedFiles(), ['a.js', 'b.js']);
  assert.equal(await git.diff(), 'a.js\nb.js');
  assert.ok(await git.remoteBranchExists('x'));
  assert.equal(await git.currentBranch(), 'br');
  assert.equal(git.exists(), false);
  await mkdir(git.dir, { recursive: true });
  await git.writeProbeFile();
  const all = JSON.stringify(seen.map((s) => s.args));
  assert.ok(!all.includes('sekret') && !all.includes('--force') && !all.includes('-f"'));
  assert.ok(seen.every((s) => s.opts.env.GIT_TERMINAL_PROMPT === '0'));
  const failing = createGitClient({ repo: 'o/r', token: 't', workdir: tmp(), run: async () => ({ code: 1, stdout: '', stderr: 'nope' }) });
  await assert.rejects(failing.push('b'), /git push failed/);
});

test('tirion: headless, fail-on-ask, timeout reported', async () => {
  let args;
  let fileText;
  const ok = createTirionClient({ run: async (bin, a) => { args = [bin, ...a]; fileText = readFileSync(a[1].slice(1), 'utf8'); return { code: 0, stdout: 'x', timedOut: false }; }, timeoutMs: 5, bin: 't' });
  assert.deepEqual(await ok.fix({ cwd: 'd', prompt: 'p\nline2 "; rm -rf /' }), { exitCode: 0, timedOut: false, output: 'x', errorTail: '' });
  assert.deepEqual([args[0], args[1], ...args.slice(3)], ['t', '--prompt', '--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask']);
  assert.match(args[2], /^@.+prompt\.txt$/);
  assert.equal(fileText, 'p\nline2 "; rm -rf /');
  assert.ok(!existsSync(args[2].slice(1)), 'temp prompt file is deleted');
  const slow = createTirionClient({ run: async () => ({ code: 1, stdout: '', timedOut: true }), timeoutMs: 5 });
  assert.equal((await slow.fix({ cwd: 'd', prompt: 'p' })).exitCode, 124);
});

test('tirion: failure detail comes from the stderr tail, on one line', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'boom\nsecond line\n' });
  const out = await createTirionClient({ run, timeoutMs: 1000 }).fix({ cwd: 'd', prompt: 'p' });
  assert.equal(out.exitCode, 1);
  assert.equal(out.errorTail, 'boom second line');
});
