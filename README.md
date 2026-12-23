# Nightshift

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=areen-patil_nightshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=areen-patil_nightshift)

Nightshift is a small crew of agents that clears SonarQube findings while you sleep. It reads the open issues of a repo from SonarQube Cloud, fixes them one at a time, and merges a fix only if a second agent has checked it and the SonarQube quality gate passes on the pull request. In the morning there is a report that says what happened.

We built it for the Night Shift hackathon (WeMakeDevs, Sonar, Future AGI). It was built with [Tirion](https://github.com/tirioncode/tirion), and the agents run on [Omega](https://github.com/future-agi/omega).

The crew works on a fork of an open-source project, `areen-patil/tldr-node-client`. It never touches the upstream repo.

Links: [demo video, 2:54](https://youtu.be/yrvYwGYE7Ec) ([backup copy on Drive](https://drive.google.com/drive/folders/19Yzjq-y6KpWmWqqkSUKhtaYxFZf6luos?usp=sharing)) · [SonarQube Cloud project](https://sonarcloud.io/summary/new_code?id=areen-patil_nightshift) · [6-hour run log](runs/run-2026-12-22T21-43-43-610Z.log) · [morning report](runs/morning-report-2026-12-22.md) · [the fork the crew works on](https://github.com/areen-patil/tldr-node-client/pulls?q=is%3Apr)

## What happened on the first night

| | |
| --- | --- |
| Findings found on the fork | 10 |
| Fixed and merged by the crew | 6 (PRs #2 to #7) |
| Left for a human | 4 |
| Stops and resumes during testing | 4 |

The four findings left over are all in `.github/workflows/`. GitHub refuses to let a token push workflow files unless it has the workflow permission, and we did not give the crew that on purpose. Nightshift marks these as "Needs you" and moves on.

Each merged PR has one branch, one PR, and a description with the Sonar issue, the diff summary and the gate result. You can see them on the fork's [pull request page](https://github.com/areen-patil/tldr-node-client/pulls?q=is%3Apr). The red crosses next to some of them are the fork's inherited macOS test jobs being cancelled. The tests on Ubuntu and Windows pass, and SonarQube passed on every PR.

## How Tirion and Omega are used

**Tirion** is used twice. We built this repo with it: the prompt we gave it is in [docs/tirion-build-prompt.md](docs/tirion-build-prompt.md), and it wrote the code, the tests, the CI workflow and the report tooling. When SonarQube flagged problems in that code (command injection paths, a log-injection finding, a test with no assertion), we gave the findings back to Tirion to fix, and the gate went green again. At run time, the Fixer calls `tirion --prompt` headless for every issue it fixes.

**Omega** runs the crew. Every issue is an Omega workflow (`defineWorkflow`, with checkpoints saved after each step), the steps are tools registered in an Omega `ToolRegistry`, and the PR description is written by an Omega agent step. The workflow and its resume logic are in `src/workflow.js`.

## The crew

- **Scout** reads open issues from the SonarQube Cloud API, ranks them by severity, and queues a small batch. It skips anything already handled.
- **Fixer** makes a clean clone, creates a branch `nightshift/<issue>`, and runs Tirion headless (`tirion --prompt ...`) with a focused prompt for that one issue. It never pushes to the default branch.
- **Reviewer** checks the fix before anything is pushed. It installs the dependencies, runs the target repo's own tests, and checks the diff only touches the flagged file. If it can't verify the fix, the issue goes to "Needs you".
- **Gatekeeper** pushes the branch (never with force), opens the PR, waits for the SonarQube gate on that PR, and merges only if the gate is green and the Reviewer approved. After a merge it checks the default branch again and opens a revert PR if the gate broke.
- **Reporter** writes `runs/morning-report-<date>.md` from the saved state and the real log. It does not write anything the log doesn't back up.

Before the first real fix, a **gate probe** opens one throwaway PR on the fork and checks that SonarQube really reports a quality gate for it. If it doesn't, the crew stops instead of merging blind.

## How it survives a crash

Each issue runs as an Omega workflow: fix, review, summarize, open PR, wait for the gate, merge, verify. Omega saves a checkpoint to `state/checkpoints/` after every step. The crew also keeps a small JSON file in `state/` with each issue's stage and its branch and PR number. It is written to a temp file and renamed, so a kill can't leave it half-written.

These are the stages an issue moves through, from `src/machine.js`. Each arrow is a call in `src/agents/` or `src/pipeline.js`. `verified`, `needs_human`, `rejected` and `reverted` are final, and an issue in one of them never moves again.

```mermaid
stateDiagram-v2
    [*] --> queued : Scout queues it
    [*] --> needs_human : file is in .github/workflows

    queued --> branched : Fixer creates the branch
    branched --> fixed : Tirion's change is committed
    branched --> needs_human : Tirion exits with an error
    branched --> rejected : Tirion made no change

    fixed --> reviewed : scope ok and tests pass
    fixed --> needs_human : scope, install or tests fail
    fixed --> queued : local work lost after a restart
    reviewed --> queued : local work lost after a restart

    reviewed --> pr_opened : branch pushed, PR opened or reused
    pr_opened --> gate_passed : gate OK and no new Sonar issues
    pr_opened --> needs_human : gate fails or times out, or new issues (PR closed)
    gate_passed --> merged : Reviewer approved, PR merged
    gate_passed --> needs_human : no Reviewer approval (PR closed)

    merged --> verified : default-branch gate OK
    merged --> reverted : default-branch gate broke, revert PR opened

    note right of needs_human
        Also reached from any stage that is not final
        when an issue's workflow fails 3 times.
    end note

    verified --> [*]
    needs_human --> [*]
    rejected --> [*]
    reverted --> [*]
```

If the nightly PR limit is reached, the issue stays in `reviewed`. It is tried again on every cycle and opens its PR once the next night's limit allows it.

Every step looks at the saved stage and at GitHub first. If the branch or the PR already exists, it reuses it. A restart therefore doesn't redo finished work and doesn't open a second PR for the same fix.

The scheduler loops forever: scan, work the queue, sleep. It backs off on API errors and rate limits, logs a heartbeat every 5 minutes, and keeps watching when the queue is empty. Ctrl+C stops it cleanly, even while it is asleep.

The log is `runs/run-<start>.log`, one timestamped line per event, append-only, with tokens redacted. The first line has the process id. After a restart it says `resuming, N items in flight`.

## Run it

You need Node.js 22.18 or newer, git, and [Tirion](https://github.com/tirioncode/tirion) on your PATH.

```
npm install
cp .env.example .env     # fill it in; .env is gitignored
npm run dry-run          # reads Sonar only, no GitHub writes, no Tirion calls
npm run report           # rebuild runs/morning-report-<date>.md from state and logs
npm run verify-log       # check the newest run log for gaps
npm start                # the real crew (needs DRY_RUN=false)
npm test
npm run test:coverage
npm run lint
```

`npm run report` rebuilds the morning report from `state/state.json` and every `runs/run-*.log`. It only writes the report file. Add `--date 2026-12-23` to pick the night, and `--no-gate` to skip the live SonarQube check of the default branch. If that check fails, the report says `could not be checked` and is still written.

`npm run verify-log [path]` prints the first and last time, the duration, the heartbeat count, the largest gap, and any stop or resuming lines. The path defaults to the newest log. Add `--min-hours 6` to exit with code 1 unless the log (or logs joined by a `resuming` line) covers that long with no gap over 10 minutes. Change the gap with `--max-gap-minutes`.

What goes in `.env`:

- `TARGET_REPO`, `SONAR_ORG`, `SONAR_PROJECT_KEY`: the repo to work on and its SonarQube Cloud project.
- `GITHUB_TOKEN`: a fine-grained token for that one repo, with Contents and Pull requests set to read and write. Leave Workflows off.
- `SONAR_TOKEN`: a SonarQube Cloud user token, used to read findings and gate results.
- `GEMINI_API_KEY`: the model key for the Omega summarizer agent.
- `MAX_PRS_PER_NIGHT` and `DRY_RUN`: the safety limits. `DRY_RUN` is on unless you set it to `false`.

There are a few optional knobs (`POLL_SECONDS`, `HEARTBEAT_SECONDS`, `OMEGA_MODEL`, `TEST_COMMAND` and others). They are listed in `src/config.js`.

## The pull-the-plug test

`npm run plug-test` prints these steps.

1. Start `npm start` and wait for a `pr-opened` line in the newest log.
2. Kill the process hard, using the pid from the `start` line. On Windows: `Stop-Process -Id <pid> -Force`. Don't use Ctrl+C, because that is the graceful stop.
3. Run `npm start` again. The new log says `resuming, 1 items in flight`, and the PR goes through the gate and merges.
4. Check that there is still one PR for that branch.

We did this several times on the real fork while testing. The morning report lists every stop and resume with the times from the log.

## Safety rails

- Dry run by default, a limit on PRs per night, and an allow-list of repos.
- No force-push and no push to the default branch. Fixes go through PRs.
- The GitHub token is limited to one repo and has no workflow permission.
- Child processes get a minimal environment, so the tokens don't reach the target repo's tests. Only an allow-listed set of commands can run, and no shell is used.
- HTTP requests only go to `api.github.com` and `sonarcloud.io`.
- Anything the Reviewer can't verify goes to "Needs you" and is never merged.

## Things that aren't great yet

- Omega prints a warning, `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`, because we didn't set up a durable tool journal. After a crash a step may run again. The steps check GitHub first, so this is safe, but the Fixer may run Tirion a second time for a fix that was interrupted early.
- If Tirion fails on an issue, the issue goes straight to "Needs you". There is no retry. Two issues failed this way on the first night with a Tirion error. We reset them by hand, and they worked on the next try.
- It can only fix findings that have a file location, and not files in `.github/workflows/`.
- We only ran it on Windows. The Windows path for `npm` is handled in `src/clients/exec.js` and was tested there.
- `sonar-project.properties` leaves `src/index.js`, `src/clients/exec.js` and `scripts/` out of the coverage numbers. They are thin wrappers around the process and the shell, and the unit tests use fakes instead. They are still analysed for issues.
- The target repo uses Sonar's automatic analysis. This repo uses analysis from CI, because the quality gate needs a coverage report.

## The 6-hour run

The unattended run started on 2026-12-23 at 03:13 IST (21:43 UTC) and ended at 09:31 IST (04:01 UTC). Its log is [`runs/run-2026-12-22T21-43-43-610Z.log`](runs/run-2026-12-22T21-43-43-610Z.log).

- **Length:** 6h 17m 17s, from the first log line to the last. `npm run verify-log -- --min-hours 6` passes on it.
- **Heartbeats:** 74, one every 5 minutes. The largest gap is 6m 52s, just before the 03:51:30 UTC heartbeat. The log doesn't say why. The crew never stopped there, so we are leaving it as it is.
- **No restarts:** the crew was never killed or resumed during this run. We did have a small supervisor script running that would have restarted it if the process had vanished without a stop line. It never had to.
- **Work done:** none. The queue was empty when the run started (6 fixes merged and 4 left for a human, all from the earlier test runs), so the log is heartbeats and Sonar scans (`open=5 new=0 queued=0`). That is what an idle night looks like. If a new finding had shown up, the crew would have picked it up.
- **How it ended:** a Ctrl+C signal, sent from outside the crew's window. The crew finished its loop, logged `stop reason=signal`, and wrote the morning report.

The pull-the-plug test is not in this log. We did it earlier, with a hard kill after `pr-opened`, and it is in the logs from 2026-12-22 and in the demo video. The morning report counts those stops and resumes.

## AI tools used

- **Tirion** wrote the code in this repo (about 45 files), and it also fixed the security findings SonarQube raised on its first version. Tirion is also what the Fixer runs to fix each issue.
- **Omega** runs the workflows and the summarizer agent. The model behind the summarizer is Gemini 3.5 Flash Lite on the free tier.
- **Claude Code** (Claude Sonnet) helped us plan the work, set up the tools, debug the live runs, and review what Tirion wrote. It also made a number of small fixes that came out of the live testing: the relative `workdir` path, the Sonar 404 while a PR is still being analysed, the dependency install step before the tests, restoring local work when a workflow resumes, and the CI hardening. These are all in the git history.

## Team

Areen Patil ([@areen-patil](https://github.com/areen-patil)) and Aahana Patil ([@Aahanapatil](https://github.com/Aahanapatil)).

## License

MIT. See [LICENSE](LICENSE).
