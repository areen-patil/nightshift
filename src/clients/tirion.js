/** Runs `tirion --prompt ... --format result-json` headless. Fail-on-ask, with a timeout. */
export function createTirionClient({ run, timeoutMs, bin = 'tirion' }) {
  return {
    async fix({ cwd, prompt }) {
      const res = await run(bin, ['--prompt', prompt, '--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask'], { cwd, timeoutMs });
      return { exitCode: res.timedOut ? 124 : res.code, timedOut: Boolean(res.timedOut), output: res.stdout.slice(-2000) };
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
