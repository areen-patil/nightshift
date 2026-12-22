import { planResume } from './resume.js';
import { backoffMs } from './throttle.js';
import { isTerminal } from './machine.js';

/** The night a timestamp belongs to: shifted so 00:00-12:00 counts for the evening before. */
export const nightOf = (ms) => new Date(ms - 12 * 3600000).toISOString().slice(0, 10);

/**
 * Long-running loop: scan, work the queue, sleep with backoff, heartbeat. Never exits on an empty queue.
 * deps: { scout, runIssue(key), pipeline, store, log, config, sleepFn, clock, signal }
 */
export function createScheduler({ scout, runIssue, noteFailure, store, log, config, sleepFn, clock, signal }) {
  let lastBeat = clock();
  let failures = 0;

  const heartbeat = () => {
    if (clock() - lastBeat < config.heartbeatMs) return;
    lastBeat = clock();
    const issues = Object.values(store.state.issues);
    log.event('heartbeat', { queued: issues.filter((i) => i.stage === 'queued').length, active: issues.filter((i) => !isTerminal(i.stage) && i.stage !== 'queued').length, done: issues.filter((i) => isTerminal(i.stage)).length });
  };

  /** Sleep in slices so heartbeats keep flowing and a stop signal is honoured. */
  async function nap(totalMs) {
    const end = clock() + totalMs;
    while (clock() < end && !signal?.aborted) {
      await sleepFn(Math.min(config.heartbeatMs, end - clock()), signal);
      heartbeat();
    }
  }

  async function work() {
    for (const item of planResume(store.state).work) {
      if (signal?.aborted) return;
      const issue = store.get(item.key);
      if (issue.stage === 'queued' && (store.state.prsOpened[nightOf(clock())] ?? 0) >= config.maxPrsPerNight) {
        log.event('pr-cap-reached', { cap: config.maxPrsPerNight });
        return;
      }
      const result = await runIssue(item.key);
      if (result.status !== 'succeeded') noteFailure(item.key, result.error ?? result.status);
      heartbeat();
    }
  }

  return {
    /** One pass. Errors back off instead of ending the process. */
    async cycle() {
      try {
        if (config.dryRun) {
          await scout.scan({ persist: false });
          return;
        }
        await scout.scan();
        await work();
        failures = 0;
      } catch (err) {
        failures += 1;
        const wait = err?.retryAfterMs ?? backoffMs(failures, config.pollMs / 4, config.pollMs * 4);
        log.event('cycle-error', { error: String(err.message ?? err).slice(0, 200), backoffMs: wait });
        await nap(wait);
      }
    },
    async run() {
      while (!signal?.aborted) {
        await this.cycle();
        if (config.dryRun) return;
        await nap(config.pollMs);
      }
      log.event('stop', { reason: 'signal' });
    },
  };
}
