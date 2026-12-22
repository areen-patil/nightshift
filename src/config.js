import { readFileSync, existsSync } from 'node:fs';

const REQUIRED = ['TARGET_REPO', 'SONAR_ORG', 'SONAR_PROJECT_KEY'];
const SECRETS = ['GITHUB_TOKEN', 'SONAR_TOKEN', 'GEMINI_API_KEY'];

/** Parse KEY=VALUE lines (comments and blanks ignored). Pure. */
export function parseEnvText(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

/** Load .env at runtime only; real environment variables win. */
export function loadEnvFile(path = '.env', env = process.env) {
  if (!existsSync(path)) return env;
  return { ...parseEnvText(readFileSync(path, 'utf8')), ...env };
}

const toInt = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const secs = (value, fallback) => toInt(value, fallback) * 1000;

function findProblems(env, dryRun, allowList) {
  const problems = [...REQUIRED, 'SONAR_TOKEN'].filter((k) => !env[k]).map((k) => `${k} is required`);
  const liveKeys = dryRun ? [] : ['GITHUB_TOKEN', 'GEMINI_API_KEY'].filter((k) => !env[k]);
  problems.push(...liveKeys.map((k) => `${k} is required when DRY_RUN=false`));
  if (env.TARGET_REPO && !allowList.includes(env.TARGET_REPO)) problems.push('TARGET_REPO is not in ALLOWED_REPOS');
  return problems;
}

/** Build a validated config from an env map. Throws listing every problem. */
export function buildConfig(env, { dryRunFlag = false } = {}) {
  const dryRun = dryRunFlag || (env.DRY_RUN ?? 'true').toLowerCase() !== 'false';
  const allowList = (env.ALLOWED_REPOS ?? env.TARGET_REPO ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const problems = findProblems(env, dryRun, allowList);
  if (problems.length > 0) throw new Error(`Invalid configuration: ${problems.join('; ')}`);
  return {
    targetRepo: env.TARGET_REPO,
    sonarOrg: env.SONAR_ORG,
    sonarProject: env.SONAR_PROJECT_KEY,
    githubToken: env.GITHUB_TOKEN ?? '',
    sonarToken: env.SONAR_TOKEN ?? '',
    geminiKey: env.GEMINI_API_KEY ?? '',
    model: env.OMEGA_MODEL ?? 'google:gemini-3.5-flash-lite',
    maxPrsPerNight: toInt(env.MAX_PRS_PER_NIGHT, 5),
    batchSize: toInt(env.BATCH_SIZE, 10),
    dryRun,
    allowList,
    pollMs: secs(env.POLL_SECONDS, 300),
    heartbeatMs: secs(env.HEARTBEAT_SECONDS, 300),
    modelDelayMs: secs(env.MODEL_DELAY_SECONDS, 15),
    maxModelCallsPerHour: toInt(env.MAX_MODEL_CALLS_PER_HOUR, 30),
    fixTimeoutMs: secs(env.FIX_TIMEOUT_SECONDS, 900),
    gateTimeoutMs: secs(env.GATE_TIMEOUT_SECONDS, 900),
    workdir: env.WORKDIR ?? 'workdir',
    stateDir: env.STATE_DIR ?? 'state',
    runsDir: env.RUNS_DIR ?? 'runs',
    secrets: SECRETS.map((k) => env[k]).filter(Boolean),
  };
}
