import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const BRANCH_OK = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;
const SHA_OK = /^[0-9a-f]{7,64}$/;
const IDENTITY = ['-c', 'user.name=nightshift', '-c', 'user.email=nightshift@users.noreply.github.com'];

/** Strict allow-list for any value that reaches a git argument. Throws. */
export function assertBranch(name) {
  if (typeof name !== 'string' || !BRANCH_OK.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock')) {
    throw new Error('rejected branch name');
  }
  return name;
}

export function assertSha(sha) {
  if (typeof sha !== 'string' || !SHA_OK.test(sha)) throw new Error('rejected commit id');
  return sha;
}

/**
 * Git wrapper. Pushes never force; the token travels in env config, never in argv or the log.
 * The default branch is only ever addressed as git's own origin/HEAD, never by a name from the GitHub API.
 */
export function createGitClient({ repo, token, workdir, run }) {
  const authEnv = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
  const root = resolve(workdir);
  const dir = join(root, repo.replace('/', '__'));
  const git = async (args, cwd = dir) => {
    const res = await run('git', args, { cwd, env: authEnv });
    if (res.code !== 0) throw new Error(`git ${args[0]} failed (${res.code}): ${res.stderr.trim().slice(0, 300)}`);
    return res.stdout.trim();
  };
  const branchFromDefault = (branch) => git(['checkout', '--quiet', '-B', assertBranch(branch), 'origin/HEAD', '--']);
  return {
    dir,
    /** Fresh clean clone each time (throwaway under workdir/), then resolve origin/HEAD from the remote. */
    async cleanClone() {
      await rm(dir, { recursive: true, force: true });
      await mkdir(root, { recursive: true });
      await git(['clone', '--quiet', `https://github.com/${repo}.git`, dir], root);
      await git(['remote', 'set-head', 'origin', '--auto']);
    },
    exists: () => existsSync(join(dir, '.git')),
    currentBranch: () => git(['rev-parse', '--abbrev-ref', 'HEAD']),
    checkout: async (branch) => branchFromDefault(branch),
    async writeProbeFile() {
      await writeFile(join(dir, '.nightshift-probe'), `probe ${new Date().toISOString()}\n`);
    },
    async hasChanges() {
      return (await git(['status', '--porcelain'])).length > 0;
    },
    async commitAll(message) {
      await git(['add', '-A']);
      await git([...IDENTITY, 'commit', '--quiet', '-m', message]);
    },
    diff: () => git(['diff', 'origin/HEAD...HEAD', '--unified=0']),
    async changedFiles() {
      const out = await git(['diff', '--name-only', 'origin/HEAD...HEAD']);
      return out ? out.split('\n') : [];
    },
    async revertCommit(sha, branch) {
      await git(['fetch', '--quiet', 'origin']);
      await git(['remote', 'set-head', 'origin', '--auto']);
      await branchFromDefault(branch);
      await git([...IDENTITY, 'revert', '--no-edit', '--', assertSha(sha)]);
    },
    async push(branch) {
      return git(['push', '--quiet', 'origin', '--end-of-options', `${assertBranch(branch)}:${branch}`]);
    },
    async remoteBranchExists(branch) {
      return (await git(['ls-remote', '--heads', 'origin', '--end-of-options', assertBranch(branch)])).length > 0;
    },
  };
}
