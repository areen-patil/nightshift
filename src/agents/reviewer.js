import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { advance, escalate, reached } from '../machine.js';

const CONTEXT_LINES = 15;

/** Parse unified=0 hunks into { file, start, end } ranges on the new side. */
export function hunks(diff) {
  const out = [];
  let file = '';
  for (const line of diff.split('\n')) {
    const f = /^\+\+\+ b\/(.+)$/.exec(line);
    if (f) file = f[1];
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) out.push({ file, start: Number(h[1]), end: Number(h[1]) + Math.max(Number(h[2] ?? 1), 1) - 1 });
  }
  return out;
}

/** Diff must touch only the flagged file, within a small window around the flagged lines. */
export function scopeProblems(issue, diff) {
  const lo = Math.max(1, issue.line - CONTEXT_LINES);
  const hi = (issue.endLine || issue.line) + CONTEXT_LINES;
  const ranges = hunks(diff);
  const problems = ranges.filter((r) => r.file !== issue.file).map((r) => `touches ${r.file}`);
  problems.push(...ranges.filter((r) => r.file === issue.file && (r.end < lo || r.start > hi)).map((r) => `lines ${r.start}-${r.end} outside ${lo}-${hi}`));
  if (ranges.length === 0) problems.push('empty diff');
  return problems;
}

/** Install command for a fresh clone, or null when there is nothing to install. Install scripts never run (third-party code). */
export function installPlan(dir, exists = existsSync) {
  if (!exists(join(dir, 'package.json')) || exists(join(dir, 'node_modules'))) return null;
  return exists(join(dir, 'package-lock.json'))
    ? ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']
    : ['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
}

export function createReviewer({ git, run, testCommand, store, log, sonar, installTimeoutMs = 600000 }) {
  const verdict = (issue, ok, details) => ({ ...issue, verdict: { ok, ...details } });
  return {
    /** Pre-PR review: scope check, then the target repo's tests. Unverifiable means needs_human. */
    async review(key) {
      let issue = store.get(key);
      if (reached(issue.stage, 'reviewed') || ['needs_human', 'rejected'].includes(issue.stage)) return issue;
      const problems = scopeProblems(issue, issue.diff ?? '');
      if (problems.length > 0) {
        log.event('review-rejected', { issue: key, problems });
        return store.put(escalate(verdict(issue, false, { scope: problems }), `scope: ${problems.join('; ')}`));
      }
      const plan = installPlan(git.dir);
      if (plan) {
        const [installCmd, ...installArgs] = plan;
        const install = await run(installCmd, installArgs, { cwd: git.dir, timeoutMs: installTimeoutMs });
        log.event('review-install', { issue: key, code: install.code });
        if (install.code !== 0) {
          return store.put(escalate(verdict(issue, false, { scope: [] }), 'dependencies failed to install', { tests: { passed: false, tail: (install.stdout + install.stderr).slice(-500) } }));
        }
      }
      const [cmd, ...args] = testCommand.trim().split(/\s+/);
      const tests = await run(cmd, args, { cwd: git.dir, timeoutMs: 600000 });
      const testResult = { passed: tests.code === 0, tail: (tests.stdout + tests.stderr).slice(-500) };
      if (!testResult.passed) {
        log.event('review-tests-failed', { issue: key, code: tests.code });
        return store.put(escalate(verdict(issue, false, { scope: [] }), 'tests failed', { tests: testResult }));
      }
      issue = store.put(advance(verdict(issue, true, { scope: [] }), { tests: testResult }));
      log.event('review-ok', { issue: key });
      return issue;
    },

    /** Post-PR review: the PR analysis must not report issues beyond the baseline. */
    async checkNoNewIssues(issue, pullRequest) {
      const found = await sonar.openIssues({ pullRequest: String(pullRequest) });
      const fresh = found.filter((i) => i.key !== issue.key);
      return { ok: fresh.length === 0, count: fresh.length, keys: fresh.map((i) => i.key).slice(0, 10) };
    },
  };
}
