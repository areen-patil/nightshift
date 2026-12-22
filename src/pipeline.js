import { isTerminal } from './machine.js';

const MAX_ATTEMPTS = 3;

/** Plain step functions for one issue; the Omega workflow calls these as tool steps. */
export function createPipeline({ fixer, reviewer, gatekeeper, throttle, store, log }) {
  const settle = (key) => store.get(key);
  /** A resumed workflow may skip fix and review, but the local branch must still exist before pushing: redo them if it was lost. */
  const ensureLocalWork = async (key) => {
    const { stage } = settle(key);
    if (stage !== 'fixed' && stage !== 'reviewed') return;
    await fixer.fix(key); // no-op when the branch is still in the workspace, redoes the fix when it is not
    await reviewer.review(key);
  };
  return {
    fix: async (key) => (await fixer.fix(key)).stage,
    review: async (key) => {
      if (settle(key).stage === 'queued') await fixer.fix(key); // local work was lost after a restart
      const issue = await reviewer.review(key);
      return { stage: issue.stage, facts: factsFor(issue) };
    },
    throttle: async (key) => {
      if (!isTerminal(settle(key).stage)) await throttle.acquire();
      return { stage: settle(key).stage };
    },
    openPr: async (key, summary) => {
      await ensureLocalWork(key);
      return (await gatekeeper.openPr(key, summary)).stage;
    },
    gate: async (key) => (await gatekeeper.awaitGate(key)).stage,
    merge: async (key) => (await gatekeeper.merge(key)).stage,
    verify: async (key) => (await gatekeeper.verify(key)).stage,
    /** A workflow that failed (API down, model refused) is retried, then handed to a human. */
    noteFailure(key, error) {
      const issue = settle(key);
      const attempts = (issue.attempts ?? 0) + 1;
      log.event('issue-attempt-failed', { issue: key, attempts, error: String(error).slice(0, 200) });
      if (attempts >= MAX_ATTEMPTS && !isTerminal(issue.stage)) store.put({ ...issue, attempts, stage: 'needs_human', reason: `workflow failed ${attempts} times` });
      else store.put({ ...issue, attempts });
    },
  };
}

export const factsFor = (i) => `Sonar ${i.rule} (${i.severity}) in ${i.file}:${i.line}. ${i.message}. Diff: ${i.diffSummary}. Tests passed: ${i.tests?.passed}.`;
