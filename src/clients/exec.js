import { execFile } from 'node:child_process';

const BASE_ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'TERM'];
const DEFAULT_COMMANDS = ['git', 'npm', 'tirion'];
const SAFE_SHELL_ARG = /^[\w@./:=-]+$/;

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

/** Windows cannot run npm.cmd without a shell, so that one fixed command gets one, with strictly plain arguments. */
function shellFor(cmd, args, platform) {
  if (platform !== 'win32' || cmd !== 'npm') return false;
  if (!args.every((a) => SAFE_SHELL_ARG.test(a))) throw new Error('rejected argument: unsafe characters for npm on Windows');
  return true;
}

/**
 * Process runner with an explicit command allow-list (git, npm, tirion plus the configured binaries).
 * Never throws on non-zero exit; resolves { code, stdout, stderr, timedOut }. A disallowed command or argument rejects.
 */
export function createProcessRunner({ extraCommands = [], platform = process.platform } = {}) {
  const allowed = new Set([...DEFAULT_COMMANDS, ...extraCommands]);
  return (cmd, args = [], { cwd, env, timeoutMs } = {}) => new Promise((resolve) => {
    if (!allowed.has(cmd)) throw new Error(`command not allowed: ${cmd}`);
    assertSafeArgs(args);
    const shell = shellFor(cmd, args, platform);
    execFile(cmd, args, { cwd, env: minimalEnv(process.env, env), timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell }, (err, stdout, stderr) => {
      const timedOut = Boolean(err?.killed);
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut });
    });
  });
}
