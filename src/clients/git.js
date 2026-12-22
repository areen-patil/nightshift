import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Git wrapper. Pushes never force; the token travels in env config, never in argv or the log. */
export function createGitClient({ repo, token, workdir, run }) {
  const authEnv = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
  const dir = join(workdir, repo.replace('/', '__'));
  const git = async (args, cwd = dir) => {
    const res = await run('git', args, { cwd, env: authEnv });
    if (res.code !== 0) throw new Error(`git ${args[0]} failed (${res.code}): ${res.stderr.trim().slice(0, 300)}`);
    return res.stdout.trim();
  };
  return {
    dir,
    /** Fresh clean clone each time (throwaway under workdir/). */
    async cleanClone(base) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(workdir, { recursive: true });
      await git(['clone', '--quiet', `https://github.com/${repo}.git`, dir], workdir);
      await git(['checkout', '--quiet', base]);
    },
    exists: () => existsSync(join(dir, '.git')),
    currentBranch: () => git(['rev-parse', '--abbrev-ref', 'HEAD']),
    checkout: (branch, base) => git(['checkout', '--quiet', '-B', branch, `origin/${base}`]),
    async writeProbeFile() {
      await writeFile(join(dir, '.nightshift-probe'), `probe ${new Date().toISOString()}\n`);
    },
    async hasChanges() {
      return (await git(['status', '--porcelain'])).length > 0;
    },
    async commitAll(message) {
      await git(['add', '-A']);
      await git(['-c', 'user.name=nightshift', '-c', 'user.email=nightshift@users.noreply.github.com', 'commit', '--quiet', '-m', message]);
    },
    diff: (base) => git(['diff', `origin/${base}...HEAD`, '--unified=0']),
    async changedFiles(base) {
      const out = await git(['diff', '--name-only', `origin/${base}...HEAD`]);
      return out ? out.split('\n') : [];
    },
    async revertCommit(sha, branch, base) {
      await git(['fetch', '--quiet', 'origin', base]);
      await git(['checkout', '--quiet', '-B', branch, `origin/${base}`]);
      await git(['-c', 'user.name=nightshift', '-c', 'user.email=nightshift@users.noreply.github.com', 'revert', '--no-edit', sha]);
    },
    push: (branch) => git(['push', '--quiet', 'origin', `${branch}:${branch}`]),
    async remoteBranchExists(branch) {
      return (await git(['ls-remote', '--heads', 'origin', branch])).length > 0;
    },
  };
}
