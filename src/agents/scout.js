import { escalate, newIssue } from '../machine.js';
import { withRetry } from '../throttle.js';
import { isRetryable } from '../http.js';

const SEVERITY = { BLOCKER: 5, CRITICAL: 4, MAJOR: 3, MINOR: 2, INFO: 1 };

/** Effort strings like "1h30min", "20min", "2d" to minutes. */
export function effortMinutes(text = '') {
  const unit = { d: 480, h: 60, min: 1 };
  let total = 0;
  const input = String(text).trim().slice(0, 64);
  for (const [, n, u] of input.matchAll(/(\d{1,6}) ?(d|h|min)/g)) total += Number(n) * unit[u];
  return total || 30;
}

/** Higher is better: severe, cheap and low-risk first. */
export function score(issue) {
  const risk = issue.type === 'VULNERABILITY' ? 30 : 0;
  return (SEVERITY[issue.severity] ?? 1) * 100 - Math.min(effortMinutes(issue.effort), 240) / 2 - risk;
}

export const WORKFLOW_REASON = 'token has no workflow permission';
export const isWorkflowFile = (file) => file.startsWith('.github/workflows/');

export const rank = (issues) => [...issues].sort((a, b) => score(b) - score(a) || a.key.localeCompare(b.key));

export function createScout({ sonar, store, log, batchSize, sleepFn }) {
  return {
    /** Returns the new issues queued (or that would be queued). Skips anything already in state. */
    async scan({ persist = true } = {}) {
      const open = await withRetry(() => sonar.openIssues(), { shouldRetry: isRetryable, sleepFn, onRetry: (r) => log.event('retry', { api: 'sonar', attempt: r.attempt, waitMs: r.wait }) });
      const unseen = open.filter((i) => !store.get(i.key) && i.file);
      for (const blocked of unseen.filter((i) => isWorkflowFile(i.file))) {
        if (persist) store.put(escalate(newIssue(blocked), WORKFLOW_REASON));
        log.event(persist ? 'needs-human' : 'would-flag', { issue: blocked.key, file: blocked.file, reason: WORKFLOW_REASON });
      }
      const fresh = rank(unseen.filter((i) => !isWorkflowFile(i.file)));
      const inFlight = Object.values(store.state.issues).filter((i) => i.stage === 'queued').length;
      const room = Math.max(0, batchSize - inFlight);
      const batch = fresh.slice(0, room);
      batch.forEach((issue, n) => {
        if (persist) store.put(newIssue({ ...issue, rank: n }));
        log.event(persist ? 'queued' : 'would-queue', { issue: issue.key, rule: issue.rule, severity: issue.severity, file: issue.file });
      });
      log.event('scan', { open: open.length, new: fresh.length, queued: batch.length });
      return batch;
    },
  };
}
