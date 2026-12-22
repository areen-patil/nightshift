import { join } from 'node:path';
import { isAbsolute } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertAllowedUrl, buildUrl, requestJson } from '../src/http.js';
import { createProcessRunner, assertSafeArgs, npmCliPath, resolveCommand } from '../src/clients/exec.js';
import { assertBranch, assertSha, createGitClient } from '../src/clients/git.js';
import { createGithubClient } from '../src/clients/github.js';
import { createSonarClient } from '../src/clients/sonar.js';
import { effortMinutes } from '../src/agents/scout.js';
import { response, tmp } from './helpers.js';

test('urls: only https and allow-listed hosts pass', () => {
  assert.equal(assertAllowedUrl('https://api.github.com/repos/o/r').hostname, 'api.github.com');
  assert.equal(assertAllowedUrl('https://sonarcloud.io/api/x').hostname, 'sonarcloud.io');
  assert.throws(() => assertAllowedUrl('http://api.github.com/x'), /scheme http: is not allowed/);
  assert.throws(() => assertAllowedUrl('file:///etc/passwd'), /scheme file:/);
  assert.throws(() => assertAllowedUrl('https://evil.example.com/x'), /host evil.example.com is not in the allow-list/);
  assert.throws(() => assertAllowedUrl('https://api.github.com.evil.io/x'), /not in the allow-list/);
  assert.throws(() => assertAllowedUrl('https://user:pw@api.github.com/x'), /credentials/);
  assert.throws(() => assertAllowedUrl('https://api.github.com:8443/x'), /credentials and ports/);
  assert.throws(() => assertAllowedUrl('not a url'), /not a valid URL/);
});

test('requestJson refuses a bad URL before calling fetch', async () => {
  let called = false;
  const fetchFn = async () => { called = true; return response({}); };
  await assert.rejects(requestJson(fetchFn, 'https://evil.example.com/'), /allow-list/);
  await assert.rejects(requestJson(fetchFn, 'http://sonarcloud.io/'), /https/);
  assert.equal(called, false);
});

test('buildUrl encodes every segment and query value, and refuses dot segments', () => {
  const url = buildUrl('https://api.github.com', ['repos', 'a/b', 'x?y#z', 7], { q: 'a&b=c d', skip: undefined });
  assert.equal(url.pathname, '/repos/a%2Fb/x%3Fy%23z/7');
  assert.equal(url.searchParams.get('q'), 'a&b=c d');
  assert.ok(!url.search.includes('skip'));
  assert.equal(url.host, 'api.github.com');
  assert.throws(() => buildUrl('https://api.github.com', ['..', 'x']), /bad path segment/);
  assert.throws(() => buildUrl('https://api.github.com', ['a', '']), /bad path segment/);
});

test('github client encodes untrusted values and cannot be steered off-host', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return response([]); };
  const gh = createGithubClient({ token: 't', repo: 'o/r', fetchFn });
  await gh.findPr('feat/x&evil=1#frag');
  assert.ok(calls[0].startsWith('https://api.github.com/repos/o/r/pulls?'));
  assert.ok(calls[0].includes('head=o%3Afeat%2Fx%26evil%3D1%23frag'));
  await gh.getPr('7/../../user');
  assert.ok(calls[1].includes('/pulls/7%2F..%2F..%2Fuser'));
  const bad = createGithubClient({ token: 't', repo: '../other', fetchFn });
  await assert.rejects(bad.defaultBranch(), /bad path segment/);
});

test('sonar client encodes project and scope values', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return response({ issues: [], projectStatus: {} }); };
  const sonar = createSonarClient({ token: 't', org: 'o&x', project: 'p k/ey', fetchFn });
  await sonar.openIssues({ branch: 'a&b' });
  await sonar.prGate('5&x=1');
  assert.ok(calls[0].startsWith('https://sonarcloud.io/api/issues/search?'));
  assert.ok(calls[0].includes('organization=o%26x') && calls[0].includes('branch=a%26b'));
  assert.ok(calls[1].includes('pullRequest=5%26x%3D1'));
});

test('exec: commands outside the allow-list are rejected', async () => {
  const run = createProcessRunner();
  await assert.rejects(run('rm', ['-rf', 'x']), /command not allowed: rm/);
  await assert.rejects(run('git; ls', []), /command not allowed/);
  const custom = createProcessRunner({ extraCommands: [process.execPath] });
  assert.equal((await custom(process.execPath, ['-e', '0'])).code, 0);
});

test('exec: arguments with NUL or newlines are rejected, and no shell is used', async () => {
  const run = createProcessRunner({ extraCommands: [process.execPath] });
  await assert.rejects(run('git', ['log', 'a\0b']), /NUL or newline/);
  await assert.rejects(run('git', ['log', 'a\nb']), /NUL or newline/);
  await assert.rejects(run('git', ['log', 'a\rb']), /NUL or newline/);
  await assert.rejects(run('git', [42]), /string/);
  assert.doesNotThrow(() => assertSafeArgs(['ok', 'with space']));
  const echo = await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a && echo pwned']);
  assert.equal(echo.stdout, 'a && echo pwned');
});

const gitWith = (sink) => createGitClient({ repo: 'o/r', token: 't', workdir: tmp(), run: async (cmd, args) => { sink.push(args); return { code: 0, stdout: 'x', stderr: '' }; } });

test('git never receives the remote default branch name; it uses origin/HEAD', async () => {
  const seen = [];
  const git = gitWith(seen);
  const remoteName = 'evil-main';
  await git.cleanClone();
  await git.checkout('nightshift/K-1');
  await git.diff();
  await git.changedFiles();
  await git.revertCommit('abc1234', 'nightshift/revert-K');
  const flat = seen.flat();
  assert.ok(!flat.includes(remoteName));
  assert.ok(seen.some((a) => a.join(' ') === 'remote set-head origin --auto'));
  assert.ok(flat.includes('origin/HEAD') && flat.includes('origin/HEAD...HEAD'));
  assert.ok(seen.every((a) => !a.some((x) => /^origin\/(?!HEAD)/.test(x))));
  assert.equal(git.checkout.length, 1);
});

test('git validates values that reach arguments and ends option parsing', async () => {
  const seen = [];
  const git = gitWith(seen);
  for (const bad of ['--upload-pack=x', '-f', 'a b', 'a..b', 'a;b', '', 'x.lock', 'a//b']) {
    assert.throws(() => assertBranch(bad), /rejected branch/);
    await assert.rejects(git.push(bad), /rejected branch/);
  }
  await assert.rejects(git.checkout('--orphan'), /rejected branch/);
  await assert.rejects(git.remoteBranchExists('-x'), /rejected branch/);
  await assert.rejects(git.revertCommit('--abort', 'ok'), /rejected commit/);
  assert.throws(() => assertSha('zzzz'), /rejected commit/);
  assert.equal(assertSha('abcdef1'), 'abcdef1');
  await git.push('nightshift/K-1');
  await git.remoteBranchExists('nightshift/K-1');
  assert.ok(seen.find((a) => a[0] === 'push').includes('--end-of-options'));
  assert.ok(seen.find((a) => a[0] === 'ls-remote').includes('--end-of-options'));
});

test('exec: on Windows npm runs through node and npm-cli.js with no shell', async () => {
  const calls = [];
  const exec = (file, args, opts, cb) => { calls.push({ file, args, opts }); cb(null, 'out', ''); };
  const run = createProcessRunner({ platform: 'win32', execPath: 'C:\\node\\node.exe', exec });
  assert.equal((await run('npm', ['test'])).stdout, 'out');
  assert.equal(calls[0].file, 'C:\\node\\node.exe');
  assert.equal(calls[0].args[0], npmCliPath('C:\\node\\node.exe'));
  assert.match(calls[0].args[0], /node_modules.npm.bin.npm-cli\.js$/);
  assert.deepEqual(calls[0].args.slice(1), ['test']);
  assert.ok(!('shell' in calls[0].opts));
  await run('git', ['status']);
  assert.equal(calls[1].file, 'git');
  const posix = createProcessRunner({ platform: 'linux', exec });
  await posix('npm', ['test']);
  assert.deepEqual([calls[2].file, calls[2].args], ['npm', ['test']]);
  assert.ok(!('shell' in calls[2].opts));
  assert.deepEqual(resolveCommand('npm', ['x'], { platform: 'linux', execPath: 'n' }), { file: 'npm', args: ['x'] });
});

test('effort regex: still parses, and adversarial input stays fast', () => {
  assert.equal(effortMinutes(' 1h30min '), 90);
  assert.equal(effortMinutes('1 h 5min'), 65);
  const started = performance.now();
  assert.equal(effortMinutes('1'.repeat(200000)), 30);
  assert.equal(effortMinutes(`${'1 '.repeat(100000)}x`), 30);
  assert.equal(effortMinutes('9'.repeat(50)), 30);
  assert.ok(performance.now() - started < 500);
});

test('git client uses absolute paths even when workdir is relative', async () => {
  const seen = [];
  const git = createGitClient({ repo: 'o/r', token: 't', workdir: 'relative-workdir', run: async (cmd, args, opts) => { seen.push({ args, cwd: opts.cwd }); return { code: 0, stdout: '', stderr: '' }; } });
  await git.cleanClone();
  const clone = seen.find((c) => c.args[0] === 'clone');
  assert.ok(isAbsolute(clone.cwd), 'clone cwd must be absolute');
  assert.ok(isAbsolute(clone.args.at(-1)), 'clone target must be absolute');
  assert.ok(seen.filter((c) => c.args[0] !== 'clone').every((c) => isAbsolute(c.cwd)));
  assert.equal(git.dir, clone.args.at(-1));
});

test('a spawn failure reports why instead of an empty message', async () => {
  const run = createProcessRunner();
  const res = await run('git', ['--version'], { cwd: join(tmp(), 'does-not-exist'), timeoutMs: 20000 });
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /ENOENT/);
});

test('sonar gate reads as NONE while the analysis does not exist yet, but other errors still throw', async () => {
  const reply = (status) => async () => ({ ok: false, status, headers: { get: () => null }, json: async () => ({}) });
  const notYet = createSonarClient({ token: 't', org: 'o', project: 'p', fetchFn: reply(404) });
  assert.deepEqual(await notYet.prGate(1), { status: 'NONE', conditions: [] });
  assert.deepEqual(await notYet.branchGate('main'), { status: 'NONE', conditions: [] });
  const broken = createSonarClient({ token: 't', org: 'o', project: 'p', fetchFn: reply(401) });
  await assert.rejects(() => broken.prGate(1), /HTTP 401/);
});
