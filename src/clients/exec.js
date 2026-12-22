import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';

const BASE_ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'TERM'];
const DEFAULT_COMMANDS = ['git', 'npm', 'tirion'];

/** Child env: a short allow-list from the parent plus what the caller passes. No tokens leak by default. */
export function minimalEnv(source, extra = {}) {
  const base = Object.fromEntries(BASE_ENV_KEYS.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
  return { ...base, ...extra };
}

/** Arguments may be untrusted text: NUL and line breaks are never allowed. */
export function assertSafeArgs(args) {
  for (const arg of args) {
    if (typeof arg !== 'string' || /[\0\r\n]/.test(arg)) throw new Error('rejected argument: must be a string without NUL or newline');
  }
}

export const npmCliPath = (execPath = process.execPath) => join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

/** On Windows npm is a .cmd shim; run npm-cli.js with node instead, so no shell is ever needed. */
export function resolveCommand(cmd, args, { platform, execPath }) {
  if (platform === 'win32' && cmd === 'npm') return { file: execPath, args: [npmCliPath(execPath), ...args] };
  return { file: cmd, args };
}

/**
 * Process runner with an explicit command allow-list (git, npm, tirion plus the configured binaries).
 * Never uses a shell. Never throws on non-zero exit; resolves { code, stdout, stderr, timedOut }.
 * A disallowed command or argument rejects.
 */
export function createProcessRunner({ extraCommands = [], platform = process.platform, execPath = process.execPath, exec = execFile } = {}) {
  const allowed = new Set([...DEFAULT_COMMANDS, ...extraCommands]);
  return (cmd, args = [], { cwd, env, timeoutMs } = {}) => new Promise((resolve) => {
    if (!allowed.has(cmd)) throw new Error(`command not allowed: ${cmd}`);
    assertSafeArgs(args);
    const target = resolveCommand(cmd, args, { platform, execPath });
    exec(target.file, target.args, { cwd, env: minimalEnv(process.env, env), timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const timedOut = Boolean(err?.killed);
      const text = String(stderr) || (err ? `${err.code ?? 'error'}: ${err.message}` : '');
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: text, timedOut });
    });
  });
}
