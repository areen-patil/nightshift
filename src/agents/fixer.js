import { advance, escalate, reached, reject, rewind } from '../machine.js';
import { fixPrompt } from '../clients/tirion.js';

export const branchName = (issue) => `nightshift/${issue.key.replace(/[^A-Za-z0-9_-]/g, '-')}`;

export function createFixer({ git, tirion, store, log, base }) {
  return {
    /** Idempotent: a finished fix is never redone; an interrupted one restarts from a clean clone. */
    async fix(key) {
      let issue = store.get(key);
      if (issue.stage === 'fixed' || issue.stage === 'reviewed') {
        if (!(await workspaceOk(git, issue))) {
          log.event('workspace-lost', { issue: key, stage: issue.stage });
          issue = store.put(rewind(issue));
        }
      }
      if (reached(issue.stage, 'fixed') || ['needs_human', 'rejected'].includes(issue.stage)) return issue;
      const branch = branchName(issue);
      await git.cleanClone(await base());
      await git.checkout(branch, await base());
      if (issue.stage === 'queued') issue = store.put(advance(issue, { branch }));
      log.event('fix-start', { issue: key, branch });
      const result = await tirion.fix({ cwd: git.dir, prompt: fixPrompt(issue) });
      if (result.exitCode !== 0) {
        log.event('fix-failed', { issue: key, exitCode: result.exitCode, timedOut: result.timedOut });
        return store.put(escalate(issue, `tirion exited ${result.exitCode}`, { exitCode: result.exitCode }));
      }
      if (!(await git.hasChanges())) return store.put(reject(issue, 'tirion made no change', { exitCode: 0 }));
      await git.commitAll(`fix(sonar): ${issue.rule} in ${issue.file} (${issue.key})`);
      const diff = await git.diff(await base());
      issue = store.put(advance(issue, { exitCode: 0, diff, diffSummary: summarizeDiff(diff) }));
      log.event('fix-done', { issue: key, summary: issue.diffSummary });
      return issue;
    },
  };
}

async function workspaceOk(git, issue) {
  return git.exists() && (await git.currentBranch()) === issue.branch;
}

export function summarizeDiff(diff) {
  const files = [...diff.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]);
  const added = (diff.match(/^\+(?!\+\+)/gm) ?? []).length;
  const removed = (diff.match(/^-(?!--)/gm) ?? []).length;
  return `${files.length} file(s) ${files.join(', ')}; +${added} -${removed}`;
}
