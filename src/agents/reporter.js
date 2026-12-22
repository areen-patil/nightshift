import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTerminal } from '../machine.js';

/** Read every run log, oldest first, as { name, lines }. */
export function readLogs(dir) {
  return readdirSync(dir).filter((f) => /^run-.*\.log$/.test(f)).sort().map((name) => ({ name, lines: readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) }));
}

const stamp = (line) => line.split(' ')[0];

/** Restarts come from the real logs: the previous log's last line is when it stopped, this log's first line when it resumed. */
export function restartsFromLogs(logs) {
  const out = [];
  logs.forEach((log, i) => {
    const resume = log.lines.find((l) => / resuming,/.test(l));
    if (i === 0 || !resume) return;
    out.push({ stoppedAt: stamp(logs[i - 1].lines.at(-1)), resumedAt: stamp(resume), note: resume.split(' ').slice(1).join(' ') });
  });
  return out;
}

const by = (issues, stages) => issues.filter((i) => stages.includes(i.stage));
const bullet = (items, fn) => (items.length > 0 ? items.map(fn).join('\n') : '_None._');

export function renderReport({ date, state, logs, gate }) {
  const issues = Object.values(state.issues);
  const restarts = restartsFromLogs(logs);
  const needs = issues.filter((i) => i.stage === 'needs_human');
  return [
    `# Nightshift morning report, ${date}`,
    '',
    `Issues tracked: ${issues.length}. In progress: ${issues.filter((i) => !isTerminal(i.stage)).length}.`,
    '',
    '## Fixed',
    bullet(by(issues, ['merged', 'verified']), (i) => `- ${i.key} (${i.rule}) ${i.file}: PR ${i.prUrl ?? `#${i.prNumber}`}, stage ${i.stage}`),
    '',
    '## Rejected',
    bullet(by(issues, ['rejected', 'reverted']), (i) => `- ${i.key} (${i.rule}): ${i.reason}`),
    '',
    '## Restarts and resumes',
    bullet(restarts, (r) => `- stopped at ${r.stoppedAt}, resumed at ${r.resumedAt} (${r.note})`),
    '',
    '## Quality gate',
    gate ? `Default branch: ${gate}.` : 'Not checked in this run.',
    '',
    '## Needs you',
    bullet(needs, (i) => `- ${i.key} (${i.rule}) ${i.file}: ${i.reason}${i.prUrl ? ` (${i.prUrl})` : ''}`),
    '',
  ].join('\n');
}

export function writeReport({ runsDir, date, store, gate }) {
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, `morning-report-${date}.md`);
  writeFileSync(path, renderReport({ date, state: store.state, logs: readLogs(runsDir), gate }));
  return path;
}
