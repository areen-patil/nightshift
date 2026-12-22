import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Replace any known secret value (and token-looking strings) with ***. */
export function redact(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('***');
  return out.replace(/\b(ghp|github_pat|gho|sqp|AIza)[A-Za-z0-9_-]{8,}/g, '***');
}

/** Dry-runs get their own log family so they never look like a real run. */
export const logPrefix = (dryRun) => (dryRun ? 'dry-run' : 'run');

export function runLogName(now = new Date(), prefix = 'run') {
  return `${prefix}-${now.toISOString().replace(/[:.]/g, '-')}.log`;
}

/**
 * Append-only logger: one line per event, written when it happens.
 * Returns { path, event(name, fields) }.
 */
export function createLogger({ dir, secrets = [], clock = () => new Date(), file, prefix = 'run', echo = () => {} }) {
  mkdirSync(dir, { recursive: true });
  const path = file ?? join(dir, runLogName(clock(), prefix));
  const event = (name, fields = {}) => {
    const detail = Object.entries(fields).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
    const line = redact(`${clock().toISOString()} ${name}${detail ? ` ${detail}` : ''}`, secrets).replace(/\r?\n/g, ' ');
    appendFileSync(path, `${line}\n`);
    echo(line);
    return line;
  };
  return { path, event };
}
