import { isTerminal, nextStage } from './machine.js';

/** Issues that were started but not finished, in a stable order. */
export function inFlight(state) {
  return Object.values(state.issues)
    .filter((i) => !isTerminal(i.stage) && i.stage !== 'queued')
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Issues still waiting to start. */
export function waiting(state) {
  return Object.values(state.issues).filter((i) => i.stage === 'queued').sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

/** What a restart should do: finish in-flight issues first, then start queued ones. */
export function planResume(state) {
  const flying = inFlight(state);
  const pending = waiting(state);
  return {
    inFlight: flying,
    queued: pending,
    work: [...flying, ...pending].map((i) => ({ key: i.key, from: i.stage, next: nextStage(i.stage) })),
  };
}

export const resumeMessage = (plan) => `resuming, ${plan.inFlight.length} items in flight`;

/** The "resuming" line, only for a real run whose saved state has in-flight items. */
export function resumeNotice(state, dryRun) {
  if (dryRun || inFlight(state).length === 0) return undefined;
  return resumeMessage(planResume(state));
}

/** Remaining PR budget for a night. */
export function prBudget(state, night, max) {
  return Math.max(0, max - (state.prsOpened?.[night] ?? 0));
}
