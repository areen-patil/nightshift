# Nightshift

Night Shift hackathon (WeMakeDevs x Sonar x Future AGI) project: a tech-debt night crew. Overnight, a small crew of AI agents takes code-quality findings from SonarQube Cloud for a target repo, fixes them one at a time, and merges a fix only after SonarQube passes. In the morning there is a report.

- **Built with:** Tirion (main build tool)
- **Agents run on:** Omega (`@future-agi/omega-core`, `-sdk`, `-memory` 1.9.0)
- **Quality:** SonarQube Cloud quality gate on `main`

## The crew

| Agent | Role |
| --- | --- |
| **Scout** | Reads open issues from the SonarQube Cloud API, ranks them (severity, effort, risk), queues a bounded batch, skips anything already handled. |
| **Fixer** | Per issue: clean clone under `workdir/`, branch `nightshift/<issue>`, then runs `tirion --prompt "<focused fix>" --format result-json --prompt-permission-mode fail-on-ask` with a timeout. Records diff and exit code. Never pushes to the default branch. |
| **Reviewer** | Independent check before any merge: re-runs the target's tests, checks the diff touches only the flagged file and lines (plus a small context window), and checks the PR analysis adds no new Sonar issues. Anything unverifiable goes to "Needs you". |
| **Gatekeeper** | Pushes the branch (never force), opens the PR with evidence in the description, waits for the PR quality gate, merges only on a pass plus Reviewer approval. Otherwise closes the PR. After a merge it checks the default-branch gate and opens a revert PR if it broke. |
| **Reporter** | Writes `runs/morning-report-<date>.md` from recorded state and the real logs only: fixed (PR links), rejected, restarts and resumes, gate status, "Needs you". |

An early **gate probe** opens one throwaway PR on the fork and checks Sonar reports a quality gate for it. If it does not, the run stops before touching real issues.

## How it works

- Each issue runs as an Omega workflow (`src/workflow.js`): `fix -> review -> pace -> summarize (Omega agent, Gemini) -> open_pr -> gate -> merge -> verify`. Omega's `AgentWorkflowRunner` saves a checkpoint to `state/checkpoints/` after every step.
- Crew-level data (issue stages, branch and PR ids, PR count per night) is a small JSON file in `state/`, written atomically after every change. The stage machine (`src/machine.js`) is pure.
- Every step checks the saved stage and the remote first (existing branch or PR) so a restart never redoes finished work or opens a duplicate PR.
- The scheduler (`src/scheduler.js`) loops forever: scan, work the queue, sleep. API errors and rate limits back off; a heartbeat line is logged every few minutes; an empty queue keeps watching.
- Model calls are throttled (delay between calls, per-hour cap) and retried with backoff.
- Log: `runs/run-<start>.log`, append-only, one timestamped line per event, secrets redacted. The `start` line has the PID and run id; after a restart it logs `resuming, N items in flight`.

## Run

Needs Node.js 22.18 or later, and `tirion` on the PATH for real runs.

```
npm install
cp .env.example .env     # then fill in the values; .env is never committed
npm run dry-run          # reads Sonar only: no GitHub writes, no Tirion calls
npm start                # the real crew (requires DRY_RUN=false)
npm test                 # unit tests (fakes only, never reads .env)
npm run test:coverage    # writes coverage/lcov.info
npm run lint
```

Config comes from the environment (see `.env.example`): `TARGET_REPO`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `GEMINI_API_KEY`, `MAX_PRS_PER_NIGHT`, `DRY_RUN`. Optional: `ALLOWED_REPOS`, `BATCH_SIZE`, `POLL_SECONDS`, `HEARTBEAT_SECONDS`, `MODEL_DELAY_SECONDS`, `MAX_MODEL_CALLS_PER_HOUR`, `FIX_TIMEOUT_SECONDS`, `GATE_TIMEOUT_SECONDS`, `OMEGA_MODEL`, `TEST_COMMAND`, `TIRION_BIN`.

Safety rails: dry-run by default, repo allow-list, PR cap per night, no force-push, no direct push to the default branch, auto-revert PR if a merge breaks the default-branch gate.

## Pull-the-plug test

`npm run plug-test` prints the procedure. In short:

1. Start `npm start` and wait for a `fix-start` or `pr-opened` line in the newest `runs/run-*.log`.
2. Kill it hard: `taskkill /F /PID <pid>` (Windows) or `kill -9 <pid>`, using the PID from the `start` line.
3. Run `npm start` again. The new log shows `resuming, N items in flight` and continues at the saved stage.
4. Check that there is one PR per branch, and that the morning report lists the stop and resume times from the log.

## Run log

See `runs/`.

## CI

`.github/workflows/ci.yml` runs lint, tests with coverage, uploads `lcov.info`, and runs the SonarQube scan (`sonar-project.properties` excludes `docs/**` and `runs/**`). Add `SONAR_TOKEN` as a repository secret.

## AI tools used

- **Tirion** built this project and is the headless fixer the crew runs.
- **Omega** runs the workflows and agents.
- **Gemini** (free tier) is the model behind the Omega summarizer agent.
- Add any other AI tools you used (for example for planning or setup) here.
