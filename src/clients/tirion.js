import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs `tirion --prompt @<file> --format result-json` headless. Fail-on-ask, with a timeout.
 * The prompt holds untrusted Sonar text, so it travels in a temp file, never on the command line.
 */
export function createTirionClient({ run, timeoutMs, bin = 'tirion' }) {
  return {
    async fix({ cwd, prompt }) {
      const dir = await mkdtemp(join(tmpdir(), 'ns-prompt-'));
      try {
        const file = join(dir, 'prompt.txt');
        await writeFile(file, prompt, { mode: 0o600 });
        const res = await run(bin, ['--prompt', `@${file}`, '--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask'], { cwd, timeoutMs });
        return { exitCode: res.timedOut ? 124 : res.code, timedOut: Boolean(res.timedOut), output: res.stdout.slice(-2000), errorTail: String(res.stderr ?? '').slice(-300).replace(/\s+/g, ' ').trim() };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export function fixPrompt(issue) {
  return [
    `Fix SonarQube issue ${issue.key} (${issue.rule}, ${issue.severity}): ${issue.message}`,
    `Only change ${issue.file} near line ${issue.line}. Do not touch other files, do not push, do not run git commands that change history.`,
    'Keep the change minimal and keep the existing tests passing.',
  ].join(' ');
}
