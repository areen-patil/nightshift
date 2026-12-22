/** Pure state machine for one issue. No I/O, no clock. */
export const STAGES = ['queued', 'branched', 'fixed', 'reviewed', 'pr_opened', 'gate_passed', 'merged', 'verified'];
export const TERMINAL = ['verified', 'needs_human', 'rejected', 'reverted'];

export const isTerminal = (stage) => TERMINAL.includes(stage);

export function nextStage(stage) {
  const i = STAGES.indexOf(stage);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : undefined;
}

/** True when `stage` is at or past `target` on the happy path. */
export function reached(stage, target) {
  const a = STAGES.indexOf(stage);
  const b = STAGES.indexOf(target);
  return a >= 0 && b >= 0 && a >= b;
}

export function newIssue(fields) {
  return { ...fields, stage: 'queued' };
}

/** Move to the next stage, merging recorded facts. Terminal issues never move. */
export function advance(issue, patch = {}) {
  if (isTerminal(issue.stage)) throw new Error(`issue ${issue.key} is already ${issue.stage}`);
  return { ...issue, ...patch, stage: nextStage(issue.stage) };
}

function finish(issue, stage, reason, patch) {
  if (isTerminal(issue.stage)) return issue;
  return { ...issue, ...patch, stage, reason };
}

export const escalate = (issue, reason, patch = {}) => finish(issue, 'needs_human', reason, patch);
export const reject = (issue, reason, patch = {}) => finish(issue, 'rejected', reason, patch);

/** Back to the start when the local work was lost (e.g. workdir deleted before the push). */
export function rewind(issue) {
  if (isTerminal(issue.stage)) return issue;
  return { ...issue, stage: 'queued', branch: undefined, diff: undefined, diffSummary: undefined, tests: undefined, verdict: undefined };
}

/** A merged change that broke the default-branch gate. */
export function markReverted(issue, reason, patch = {}) {
  if (issue.stage !== 'merged') throw new Error('only a merged issue can be reverted');
  return { ...issue, ...patch, stage: 'reverted', reason };
}
