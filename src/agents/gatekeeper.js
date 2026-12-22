import { advance, escalate, markReverted, reached } from '../machine.js';
import { withRetry } from '../throttle.js';
import { isRetryable } from '../http.js';

export function prBody(issue, summary = '') {
  const t = issue.tests ?? {};
  return [
    '## Nightshift automated fix',
    summary,
    `- **Sonar issue:** ${issue.key} (rule ${issue.rule}, severity ${issue.severity}) in \`${issue.file}:${issue.line}\``,
    `- **Diff summary:** ${issue.diffSummary}`,
    `- **Tests:** ${t.passed ? 'passed' : 'not passed'}`,
    `- **Reviewer verdict:** ${issue.verdict?.ok ? 'approved' : 'not approved'}`,
    `- **Quality gate:** ${issue.gate ?? 'pending'}`,
  ].filter(Boolean).join('\n');
}

export function createGatekeeper({ git, github, sonar, reviewer, store, log, base, night, maxPrs, gateTimeoutMs, pollMs = 15000, sleepFn, clock }) {
  const retry = (fn, api) => withRetry(fn, { shouldRetry: isRetryable, sleepFn, onRetry: (r) => log.event('retry', { api, attempt: r.attempt, waitMs: r.wait }) });
  const stop = (issue, reason, patch = {}) => store.put(escalate(issue, reason, patch));

  async function waitForGate(read) {
    const deadline = clock() + gateTimeoutMs;
    for (;;) {
      const gate = await retry(read, 'sonar');
      if (gate.status === 'OK' || gate.status === 'ERROR') return gate.status;
      if (clock() >= deadline) return 'TIMEOUT';
      await sleepFn(pollMs);
    }
  }

  return {
    /** Idempotent: an existing PR for the branch is reused, never duplicated. */
    async openPr(key, summary) {
      const issue = store.get(key);
      if (reached(issue.stage, 'pr_opened') || ['needs_human', 'rejected'].includes(issue.stage)) return issue;
      const existing = await retry(() => github.findPr(issue.branch), 'github');
      let pr = existing;
      if (!pr) {
        if ((store.state.prsOpened[night] ?? 0) >= maxPrs) {
          log.event('pr-cap-reached', { issue: key, cap: maxPrs });
          return issue;
        }
        const baseName = await base();
        await git.push(issue.branch);
        pr = await retry(() => github.createPr({ branch: issue.branch, base: baseName, title: `fix(sonar): ${issue.rule} in ${issue.file}`, body: prBody(issue, summary) }), 'github');
        store.countPr(night);
      }
      log.event('pr-opened', { issue: key, pr: pr.number, reused: Boolean(existing) });
      return store.put(advance(issue, { prNumber: pr.number, prUrl: pr.url }));
    },

    async awaitGate(key) {
      const issue = store.get(key);
      if (reached(issue.stage, 'gate_passed') || ['needs_human', 'rejected'].includes(issue.stage)) return issue;
      const status = await waitForGate(() => sonar.prGate(issue.prNumber));
      if (status !== 'OK') return closeAndEscalate(issue, `quality gate ${status}`, { gate: status });
      const fresh = await reviewer.checkNoNewIssues(issue, issue.prNumber);
      if (!fresh.ok) return closeAndEscalate(issue, `introduces ${fresh.count} new Sonar issue(s)`, { gate: status });
      log.event('gate-passed', { issue: key, pr: issue.prNumber });
      return store.put(advance(issue, { gate: status }));
    },

    async merge(key) {
      const issue = store.get(key);
      if (reached(issue.stage, 'merged') || ['needs_human', 'rejected', 'reverted'].includes(issue.stage)) return issue;
      if (!issue.verdict?.ok) return closeAndEscalate(issue, 'no reviewer approval');
      const pr = await retry(() => github.getPr(issue.prNumber), 'github');
      const sha = pr.merged ? pr.mergeSha : (await retry(() => github.merge(issue.prNumber), 'github')).sha;
      log.event('merged', { issue: key, pr: issue.prNumber, sha });
      return store.put(advance(issue, { mergeSha: sha }));
    },

    /** After merge: the default-branch gate must still pass, else open a revert PR. */
    async verify(key) {
      const issue = store.get(key);
      if (issue.stage !== 'merged') return issue;
      const baseName = await base();
      const status = await waitForGate(() => sonar.branchGate(baseName));
      if (status === 'OK') return store.put(advance(issue, { defaultGate: status }));
      return revert(issue, status);
    },
  };

  async function closeAndEscalate(issue, reason, patch = {}) {
    await retry(() => github.close(issue.prNumber, `Closed by Nightshift: ${reason}`), 'github');
    log.event('pr-closed', { issue: issue.key, pr: issue.prNumber, reason });
    return stop(issue, reason, patch);
  }

  async function revert(issue, status) {
    const branch = `nightshift/revert-${issue.key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
    const baseName = await base();
    await git.revertCommit(issue.mergeSha, branch, baseName);
    await git.push(branch);
    const pr = await retry(() => github.createPr({ branch, base: baseName, title: `revert: ${issue.key} broke the quality gate`, body: `Default-branch quality gate was ${status} after merging PR #${issue.prNumber}.` }), 'github');
    log.event('revert-pr-opened', { issue: issue.key, pr: pr.number, gate: status });
    return store.put(markReverted(issue, `default-branch gate ${status}`, { revertPr: pr.number }));
  }
}
