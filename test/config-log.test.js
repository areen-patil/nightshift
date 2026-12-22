import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildConfig, loadEnvFile, parseEnvText } from '../src/config.js';
import { createLogger, redact, runLogName } from '../src/log.js';
import { tmp } from './helpers.js';

const env = { TARGET_REPO: 'o/r', SONAR_ORG: 'o', SONAR_PROJECT_KEY: 'o_r', SONAR_TOKEN: 'sonartok' };

test('parseEnvText skips comments and blanks', () => {
  assert.deepEqual(parseEnvText('# c\n\nA=1\nB = two=2\r\n'), { A: '1', B: 'two=2' });
});

test('loadEnvFile merges a file under real env, and tolerates no file', () => {
  const dir = tmp();
  const file = join(dir, 'e');
  writeFileSync(file, 'A=file\nB=file');
  assert.deepEqual(loadEnvFile(file, { B: 'env' }), { A: 'file', B: 'env' });
  assert.deepEqual(loadEnvFile(join(dir, 'missing'), { Z: '1' }), { Z: '1' });
});

test('config defaults to dry-run and validates required values', () => {
  const c = buildConfig(env);
  assert.equal(c.dryRun, true);
  assert.equal(c.maxPrsPerNight, 5);
  assert.throws(() => buildConfig({}), /TARGET_REPO is required.*SONAR_TOKEN/);
});

test('a real run needs GitHub and Gemini keys, and the repo must be allow-listed', () => {
  assert.throws(() => buildConfig({ ...env, DRY_RUN: 'false' }), /GITHUB_TOKEN.*GEMINI_API_KEY/);
  assert.throws(() => buildConfig({ ...env, ALLOWED_REPOS: 'x/y' }), /not in ALLOWED_REPOS/);
  const c = buildConfig({ ...env, DRY_RUN: 'false', GITHUB_TOKEN: 'g', GEMINI_API_KEY: 'k', MAX_PRS_PER_NIGHT: '2' });
  assert.equal(c.dryRun, false);
  assert.equal(c.maxPrsPerNight, 2);
  assert.ok(c.secrets.includes('g'));
  assert.equal(buildConfig({ ...env, DRY_RUN: 'false', GITHUB_TOKEN: 'g', GEMINI_API_KEY: 'k' }, { dryRunFlag: true }).dryRun, true);
});

test('redact removes known secrets and token shapes', () => {
  assert.equal(redact('a secret1234 b', ['secret1234']), 'a *** b');
  assert.equal(redact('tok ghp_abcdefghijkl'), 'tok ***');
});

test('logger appends one redacted line per event', () => {
  const dir = tmp();
  const log = createLogger({ dir, secrets: ['hunter22'], clock: () => new Date('2026-01-02T03:04:05.000Z') });
  log.event('start', { pid: 1, note: 'pw hunter22' });
  log.event('second\nline');
  const lines = readFileSync(log.path, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^2026-01-02T03:04:05.000Z start pid=1 note=pw \*\*\*$/);
  assert.equal(runLogName(new Date('2026-01-02T03:04:05.000Z')), 'run-2026-01-02T03-04-05-000Z.log');
});
