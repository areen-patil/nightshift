import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTerminal } from '../machine.js';
import { redact } from '../log.js';
import { printable, summarizeLines } from '../logs.js';

/** Read every run log, oldest first, as { name, lines }. */
export function readLogs(dir) {
  return readdirSync(dir).filter((f) => /^run-.*\.log$/.test(f)).sort().map((name) => ({ name, lines: readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) }));
}

const stamp = (line) => printable(line.split(' ')[0]);

/** Restarts come from the real logs: the previous log's last line is when it stopped, this log's first line when it resumed. */
export function restartsFromLogs(logs) {
  const out = [];
  logs.forEach((log, i) => {
    const resume = log.lines.find((l) => / resuming,/.test(l));
    if (i === 0 || !resume) return;
    out.push({ stoppedAt: stamp(logs[i - 1].lines.at(-1)), resumedAt: stamp(resume), note: printable(resume.split(' ').slice(1).join(' ')) });
  });
  return out;
}

const by = (issues, stages) => issues.filter((i) => stages.includes(i.stage));
const bullet = (items, fn) => (items.length > 0 ? items.map(fn).join('\n') : '_None._');

/** A short plain description: the Sonar message if the saved issue has one, otherwise the rule key. */
const describe = (i) => printable(i.message ? i.message : (i.rule ?? 'unknown rule'));
const prLink = (i) => printable(i.prUrl ?? (i.prNumber === undefined ? 'no PR recorded' : `#${i.prNumber}`));
const gateOf = (i) => printable(i.gate ?? 'not recorded');
const reasonOf = (i) => printable(i.reason ?? 'no reason recorded');

function reviewOf(i) {
  const verdict = i.verdict === undefined ? 'no verdict recorded' : i.verdict.ok ? 'approved' : 'not approved';
  const tests = i.tests === undefined ? 'not recorded' : i.tests.passed ? 'passed' : 'failed';
  return `Reviewer ${verdict}, tests ${tests}`;
}

const headline = (i) => `- **${printable(i.key)}**: ${describe(i)} (rule ${printable(i.rule ?? 'unknown')})${i.file ? ` in \`${printable(i.file)}\`` : ''}`;

function fixedItem(i) {
  return [headline(i), `  - PR: ${prLink(i)}`, `  - Quality gate on the PR: ${gateOf(i)}`, `  - ${reviewOf(i)}`, `  - Stage: ${printable(i.stage)}`].join('\n');
}

function summaryLines(issues, logs) {
  const s = summarizeLines(logs.flatMap((l) => l.lines));
  const count = (stages) => by(issues, stages).length;
  return [
    `- First start: ${s.first ?? 'not in the logs'}`,
    `- Last event: ${s.last ?? 'not in the logs'}`,
    `- Heartbeats in the logs: ${s.heartbeats}`,
    `- Scans in the logs: ${s.scans}`,
    `- Fixes merged: ${count(['merged', 'verified'])}`,
    `- Rejected: ${count(['rejected', 'reverted'])}`,
    `- Needs you: ${count(['needs_human'])}`,
    `- Stops: ${s.stops.length}`,
    `- Resumes: ${s.resumes.length}`,
  ];
}

function liveGateLine(liveGate) {
  if (liveGate?.status) return `Live check of the default branch: ${printable(liveGate.status)} (checked ${printable(liveGate.checkedAt)}).`;
  return `Live check of the default branch: could not be checked: ${printable(liveGate?.error ?? 'not requested')}`;
}

/** Read-only live check of the default branch gate through the Sonar client. Never throws. */
export async function checkLiveGate({ sonar, clock = () => new Date(), secrets = [] }) {
  if (!sonar) return { error: 'no Sonar client available' };
  try {
    const { status } = await sonar.branchGate();
    return { status, checkedAt: clock().toISOString() };
  } catch (err) {
    return { error: printable(redact(err?.message ?? err, secrets), 200) };
  }
}

export function renderReport({ date, state, logs, liveGate }) {
  const issues = Object.values(state.issues);
  const restarts = restartsFromLogs(logs);
  const needs = issues.filter((i) => i.stage === 'needs_human');
  const merged = by(issues, ['merged', 'verified']);
  return [
    `# Nightshift morning report, ${printable(date)}`,
    '',
    '## Summary',
    ...summaryLines(issues, logs),
    `- Issues tracked: ${issues.length}. In progress: ${issues.filter((i) => !isTerminal(i.stage)).length}.`,
    '',
    '## Fixed',
    bullet(merged, fixedItem),
    '',
    '## Rejected',
    bullet(by(issues, ['rejected', 'reverted']), (i) => `${headline(i)}\n  - Why: ${reasonOf(i)}\n  - PR: ${prLink(i)}`),
    '',
    '## Restarts and resumes',
    bullet(restarts, (r) => `- stopped at ${r.stoppedAt}, resumed at ${r.resumedAt} (${r.note})`),
    '',
    '## Quality gate',
    '### Recorded for each merged PR',
    bullet(merged, (i) => `- ${printable(i.key)}: PR ${prLink(i)}, gate ${gateOf(i)}`),
    '',
    liveGateLine(liveGate),
    '',
    '## Needs you',
    bullet(needs, (i) => `${headline(i)}\n  - Why: ${reasonOf(i)}${i.prUrl ? `\n  - PR: ${printable(i.prUrl)}` : ''}\n  - ${reviewOf(i)}`),
    '',
  ].join('\n');
}

export function writeReport({ runsDir, date, store, liveGate }) {
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, `morning-report-${date}.md`);
  writeFileSync(path, renderReport({ date, state: store.state, logs: readLogs(runsDir), liveGate }));
  return path;
}
