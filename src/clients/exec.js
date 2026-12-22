import { execFile } from 'node:child_process';

const BASE_ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'TERM'];

/** Child env: a short allow-list from the parent plus what the caller passes. No tokens leak by default. */
export function minimalEnv(source, extra = {}) {
  const base = Object.fromEntries(BASE_ENV_KEYS.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
  return { ...base, ...extra };
}

/** Default process runner: never throws on non-zero exit, always resolves { code, stdout, stderr }. */
export function runProcess(cmd, args, { cwd, env, timeoutMs, shell = false } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env: minimalEnv(process.env, env), timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell }, (err, stdout, stderr) => {
      const timedOut = Boolean(err?.killed);
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut });
    });
  });
}
