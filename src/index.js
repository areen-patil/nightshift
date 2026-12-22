import { join } from 'node:path';
import { createProviderFromModel } from '@future-agi/omega-core';
import { buildConfig, loadEnvFile } from './config.js';
import { createLogger, logPrefix } from './log.js';
import { createStore } from './state.js';
import { createThrottle, sleep } from './throttle.js';
import { createSonarClient } from './clients/sonar.js';
import { createGithubClient } from './clients/github.js';
import { createGitClient } from './clients/git.js';
import { createTirionClient } from './clients/tirion.js';
import { createProcessRunner } from './clients/exec.js';
import { createScout } from './agents/scout.js';
import { createFixer } from './agents/fixer.js';
import { createReviewer } from './agents/reviewer.js';
import { createGatekeeper } from './agents/gatekeeper.js';
import { createProbe } from './agents/probe.js';
import { writeReport } from './agents/reporter.js';
import { createPipeline } from './pipeline.js';
import { createIssueRunner } from './workflow.js';
import { createScheduler, nightOf } from './scheduler.js';
import { resumeNotice } from './resume.js';

export async function main(argv = process.argv.slice(2), rawEnv = loadEnvFile()) {
  const config = buildConfig(rawEnv, { dryRunFlag: argv.includes('--dry-run') });
  const clock = () => Date.now();
  const night = nightOf(clock());
  const log = createLogger({ dir: config.runsDir, secrets: config.secrets, prefix: logPrefix(config.dryRun), echo: (line) => console.log(line) });
  const store = createStore(join(config.stateDir, config.dryRun ? 'dry-run.json' : 'state.json'));
  const runId = log.path.split(/[\\/]/).pop().replace(/^(run|dry-run)-|\.log$/g, '');
  log.event('start', { pid: process.pid, runId, dryRun: config.dryRun, repo: config.targetRepo });
  const notice = resumeNotice(store.state, config.dryRun);
  if (notice) log.event(notice);

  const sonar = createSonarClient({ token: config.sonarToken, org: config.sonarOrg, project: config.sonarProject });
  const scout = createScout({ sonar, store, log, batchSize: config.batchSize, sleepFn: sleep });
  const abort = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => abort.abort());

  let runIssue = async () => ({ status: 'skipped' });
  let noteFailure = () => {};
  if (!config.dryRun) {
    ({ runIssue, noteFailure } = await buildCrew({ config, store, log, sonar, night, clock, rawEnv }));
  }
  const scheduler = createScheduler({ scout, runIssue, noteFailure, store, log, config, sleepFn: sleep, clock, signal: abort.signal });
  await scheduler.run();
  const report = writeReport({ runsDir: config.runsDir, date: night, store });
  log.event('report-written', { path: report });
}

async function buildCrew({ config, store, log, sonar, night, clock, rawEnv }) {
  if (!config.allowList.includes(config.targetRepo)) throw new Error('target repo not in allow-list');
  process.env.GEMINI_API_KEY ??= config.geminiKey;
  const testCommand = rawEnv.TEST_COMMAND ?? 'npm test';
  const tirionBin = rawEnv.TIRION_BIN ?? 'tirion';
  const run = createProcessRunner({ extraCommands: [tirionBin, testCommand.trim().split(/\s+/)[0]] });
  const github = createGithubClient({ token: config.githubToken, repo: config.targetRepo });
  const git = createGitClient({ repo: config.targetRepo, token: config.githubToken, workdir: config.workdir, run });
  const tirion = createTirionClient({ run, timeoutMs: config.fixTimeoutMs, bin: tirionBin });
  let defaultBranch;
  const base = async () => (defaultBranch ??= await github.defaultBranch());
  const common = { git, github, sonar, store, log, base, sleepFn: sleep, clock };
  const gateOpts = { gateTimeoutMs: config.gateTimeoutMs, night };
  const probe = await createProbe({ ...common, ...gateOpts }).run();
  if (!probe.ok) throw new Error(`gate probe failed: Sonar reported no quality gate for PR #${probe.pr}`);
  const reviewer = createReviewer({ git, run, testCommand, store, log, sonar });
  const gatekeeper = createGatekeeper({ ...common, ...gateOpts, reviewer, maxPrs: config.maxPrsPerNight });
  const throttle = createThrottle({ delayMs: config.modelDelayMs, maxPerHour: config.maxModelCallsPerHour });
  const pipeline = createPipeline({ fixer: createFixer({ git, tirion, store, log, base }), reviewer, gatekeeper, throttle, store, log });
  const runner = createIssueRunner({ pipeline, model: createProviderFromModel(config.model), checkpointDir: join(config.stateDir, 'checkpoints'), log });
  return { runIssue: (key) => runner.run(key), noteFailure: pipeline.noteFailure };
}

if (process.argv[1]?.endsWith('index.js')) {
  main().catch((err) => {
    console.error(`nightshift: ${err.message}`);
    process.exitCode = 1;
  });
}
