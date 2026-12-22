/**
 * Gate probe: before trusting the loop, open one throwaway PR on the fork and confirm
 * SonarQube Cloud reports a quality gate for it. Real runs only (it pushes and opens a PR).
 */
export function createProbe({ git, github, sonar, store, log, base, gateTimeoutMs, pollMs = 15000, sleepFn, clock, night }) {
  return {
    async run() {
      const prior = store.state.probe;
      if (prior?.ok) {
        log.event('probe-skip', { reason: 'already passed', pr: prior.pr });
        return prior;
      }
      const baseName = await base();
      const branch = `nightshift/gate-probe-${night}`;
      let pr = await github.findPr(branch);
      if (!pr) {
        await git.cleanClone(baseName);
        await git.checkout(branch, baseName);
        await git.writeProbeFile();
        await git.commitAll('chore: nightshift gate probe');
        await git.push(branch);
        pr = await github.createPr({ branch, base: baseName, title: 'chore: nightshift gate probe (do not merge)', body: 'Throwaway PR that checks SonarQube reports a quality gate. Closed automatically.' });
      }
      log.event('probe-pr-opened', { pr: pr.number });
      const deadline = clock() + gateTimeoutMs;
      let status = 'NONE';
      while (status === 'NONE' && clock() < deadline) {
        status = (await sonar.prGate(pr.number)).status;
        if (status === 'NONE') await sleepFn(pollMs);
      }
      await github.close(pr.number, 'Gate probe finished.');
      const result = { ok: status !== 'NONE', pr: pr.number, status };
      store.setProbe(result);
      log.event('probe-result', { ...result });
      return result;
    },
  };
}
