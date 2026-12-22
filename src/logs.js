import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// C0/C1 control characters (incl. ESC, CR, LF, TAB) and Unicode line/paragraph separators.
const isUnsafe = (ch) => {
  const c = ch.charCodeAt(0);
  return c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029;
};
const stripUnsafe = (text) => Array.from(text, (ch) => (isUnsafe(ch) ? ' ' : ch)).join('').replace(/ {2,}/g, ' ');

/** Make an untrusted value (remote response, log line, CLI argument) safe to print: one line, no control characters, capped length. */
export function printable(value, max = 300) {
  const text = stripUnsafe(String(value ?? '')).trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

const LINE = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (\S+)/;

/** Parse "<iso time> <event> k=v ..." lines. Lines that do not start with a timestamp are skipped. */
export function parseLogLines(lines) {
  const out = [];
  for (const text of lines) {
    const m = LINE.exec(text);
    if (!m) continue;
    const time = Date.parse(m[1]);
    if (Number.isFinite(time)) out.push({ time, stamp: m[1], name: m[2].replace(/,$/, ''), text });
  }
  return out;
}

/** Facts from one or more logs (lines are merged in time order). */
export function summarizeLines(lines) {
  const events = parseLogLines(lines).sort((a, b) => a.time - b.time);
  let maxGapMs = 0;
  for (let i = 1; i < events.length; i++) maxGapMs = Math.max(maxGapMs, events[i].time - events[i - 1].time);
  const count = (name) => events.filter((e) => e.name === name).length;
  return {
    events: events.length,
    first: events[0]?.stamp,
    last: events.at(-1)?.stamp,
    durationMs: events.length > 0 ? events.at(-1).time - events[0].time : 0,
    heartbeats: count('heartbeat'),
    scans: count('scan'),
    maxGapMs,
    stops: events.filter((e) => e.name === 'stop').map((e) => e.text),
    resumes: events.filter((e) => e.name === 'resuming').map((e) => e.text),
  };
}

export const hasResume = (lines) => parseLogLines(lines).some((e) => e.name === 'resuming');

/** Read run-*.log files from a directory, oldest first, as { name, path, lines }. */
export function readRunLogs(dir) {
  return readdirSync(dir)
    .filter((f) => /^run-.*\.log$/.test(f))
    .sort()
    .map((name) => ({ name, path: join(dir, name), lines: readFileSync(join(dir, name), 'utf8').split(/\r?\n/).filter(Boolean) }));
}

/** The logs linked by "resuming" lines around logs[index]: each log after the first of a chain starts with a resume. */
export function chainAround(logs, index) {
  let start = index;
  while (start > 0 && hasResume(logs[start].lines)) start--;
  let end = index;
  while (end + 1 < logs.length && hasResume(logs[end + 1].lines)) end++;
  return logs.slice(start, end + 1);
}

/** Check coverage of a chain: at least minHours long and no gap bigger than maxGapMs. */
export function verifyCoverage(lines, { minHours, maxGapMs }) {
  const s = summarizeLines(lines);
  const problems = [];
  if (s.events === 0) problems.push('no timestamped lines');
  if (minHours !== undefined && s.durationMs < minHours * 3600000) problems.push(`covers ${(s.durationMs / 3600000).toFixed(2)} h, need ${minHours} h`);
  if (minHours !== undefined && s.maxGapMs > maxGapMs) problems.push(`largest gap ${fmtDuration(s.maxGapMs)} is over the limit of ${fmtDuration(maxGapMs)}`);
  return { ok: problems.length === 0, problems, summary: s };
}

export function fmtDuration(ms) {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

/** Parse verify-log argv: [path] [--min-hours N] [--max-gap-minutes N]. */
export function parseVerifyArgs(argv) {
  const opts = { path: undefined, minHours: undefined, maxGapMinutes: 10 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--min-hours' || a === '--max-gap-minutes') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`${a} needs a positive number`);
      if (a === '--min-hours') opts.minHours = n;
      else opts.maxGapMinutes = n;
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.path = a;
  }
  return opts;
}

/**
 * Run verify-log. Returns { code, out } and never prints, so it is testable.
 * `fileLogs` is the list from readRunLogs(dir); `path` picks one of them (matched by path or name), default the newest.
 */
export function verifyLog({ logs, path, minHours, maxGapMinutes = 10 }) {
  if (logs.length === 0) return { code: 2, out: ['no run logs found'] };
  const norm = (p) => String(p).replace(/\\/g, '/');
  const index = path === undefined ? logs.length - 1 : logs.findIndex((l) => norm(l.path) === norm(path) || l.name === norm(path).split('/').pop());
  if (index < 0) return { code: 2, out: [`log not found: ${path}`] };
  const chain = minHours === undefined ? [logs[index]] : chainAround(logs, index);
  const lines = chain.flatMap((l) => l.lines);
  const result = verifyCoverage(lines, { minHours, maxGapMs: maxGapMinutes * 60000 });
  const s = result.summary;
  const out = [
    `log: ${chain.map((l) => l.name).join(' -> ')}`,
    `first: ${s.first ?? 'none'}`,
    `last: ${s.last ?? 'none'}`,
    `duration: ${fmtDuration(s.durationMs)}`,
    `heartbeats: ${s.heartbeats}`,
    `largest gap: ${fmtDuration(s.maxGapMs)}`,
    ...s.stops.map((l) => `stop: ${l}`),
    ...s.resumes.map((l) => `resuming: ${l}`),
  ];
  if (minHours !== undefined) out.push(result.ok ? `OK: ${minHours} h covered, no gap over ${maxGapMinutes} min` : `FAIL: ${result.problems.join('; ')}`);
  return { code: result.ok ? 0 : 1, out };
}
