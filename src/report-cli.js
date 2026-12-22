import { join } from 'node:path';
import { loadEnvFile } from './config.js';
import { emptyState, readJson } from './state.js';
import { nightOf } from './scheduler.js';
import { printable } from './logs.js';
import { createSonarClient } from './clients/sonar.js';
import { checkLiveGate, writeReport } from './agents/reporter.js';

/** Parse report argv: [--date YYYY-MM-DD] [--no-gate]. */
export function parseReportArgs(argv) {
  const opts = { date: undefined, gate: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-gate') opts.gate = false;
    else if (a === '--date') {
      opts.date = argv[++i];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date ?? '')) throw new Error('--date needs a value like 2026-01-31');
    } else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

/**
 * Rebuild the morning report from state/state.json and every runs/run-*.log.
 * Read-only apart from runs/morning-report-<date>.md. Returns { path, date, gate } and never prints secrets.
 */
export async function buildMorningReport({ argv = [], root = '.', env = loadEnvFile(join(root, '.env')), now = Date.now(), createSonar = createSonarClient, fetchFn } = {}) {
  const opts = parseReportArgs(argv);
  const date = opts.date ?? nightOf(now);
  const runsDir = join(root, env.RUNS_DIR ?? 'runs');
  const stateDir = join(root, env.STATE_DIR ?? 'state');
  const state = readJson(join(stateDir, 'state.json'), emptyState());
  let liveGate;
  if (!opts.gate) liveGate = { error: 'skipped with --no-gate' };
  else if (!env.SONAR_TOKEN || !env.SONAR_PROJECT_KEY) liveGate = { error: 'SONAR_TOKEN or SONAR_PROJECT_KEY is not set' };
  else {
    const sonar = createSonar({ token: env.SONAR_TOKEN, org: env.SONAR_ORG, project: env.SONAR_PROJECT_KEY, ...(fetchFn && { fetchFn }) });
    liveGate = await checkLiveGate({ sonar, clock: () => new Date(now), secrets: [env.SONAR_TOKEN] });
  }
  const path = writeReport({ runsDir, date, store: { state }, liveGate });
  return { path, date, gate: printable(liveGate.status ?? `could not be checked: ${liveGate.error}`) };
}
