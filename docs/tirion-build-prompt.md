# Prompt to paste into Tirion (run `tirion` in the repo root)

Plan first, show me the plan, then build. Keep SonarQube checks passing on everything you write.

## Project: Nightshift, a tech-debt night crew

Node.js (>=22.18), TypeScript or plain JS, built on Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). Read the Omega docs and cookbook before designing, especially recipe 39 (crash-safe workflow), 41 (nightly scheduled agent) and 52 (coding agent as a worker):
- https://github.com/future-agi/omega/blob/main/docs/public-docs/get-started/quickstart.md
- https://github.com/future-agi/omega/blob/main/examples/cookbook/README.md

### What it does
Overnight, a crew of agents takes code-quality findings from SonarQube Cloud for a TARGET repo, fixes them one at a time, and only merges a fix after SonarQube passes. In the morning there is a report.

### Agents (each has one clear role)
1. **Scout**: calls the SonarQube Cloud API for open issues on the target project, ranks them (severity, effort, risk), and queues a bounded batch. Skips anything it already handled.
2. **Fixer**: for each queued issue, creates a branch in a clean clone of the target repo and runs `tirion --prompt "<focused fix instruction>" --format result-json` headless, with a timeout and `--prompt-permission-mode fail-on-ask`. It records the diff and exit code. Never push to the default branch.
3. **Gatekeeper**: pushes the branch, opens a PR, waits for the SonarQube quality gate on that PR, then merges only if it passes. If it fails or is risky, it closes the PR and adds the item to "Needs you".
4. **Reporter**: writes the morning report (`runs/morning-report-<date>.md`): issues found, fixed, merged, rejected and why, restarts and resumes, gate status, and what needs a human.

### Hard requirements
- **Crash-safe**: persist state to disk after every step (queue, per-issue stage, branch and PR ids). If the process is killed mid-job and restarted, it resumes at the last saved step and never redoes finished work or opens duplicate PRs. Make steps idempotent.
- **Unattended 6h+**: a scheduler loop with sleep and backoff, a heartbeat line in the log every few minutes, graceful handling of API errors and rate limits. Do not exit when the queue is empty; keep watching for new findings.
- **Rate limits**: the model is Gemini free tier, so throttle model calls (configurable delay, retries with backoff, a max calls per hour setting).
- **Log**: append-only timestamped log `runs/run-<start-time>.log`, human-readable, one line per event. No secrets ever in the log. Never fake or backfill log entries.
- **Safety**: dry-run mode; allow-list of target repo; max N PRs per night; never force-push; never touch the default branch directly.
- **Config via env** (see `.env.example`): `TARGET_REPO`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `SONAR_PROJECT_KEY`, `GEMINI_API_KEY` or the key name Omega expects. No secrets in the repo.
- **Quality**: unit tests for the state machine and the resume logic, lint config, no dead code, small functions. The `main` branch must pass the SonarQube quality gate. Add `sonar-project.properties` and a GitHub Actions workflow that runs tests and the Sonar scan.
- **README**: what each agent does, how to run, how to do the pull-the-plug test, a note that Tirion built this, Omega runs it, and any other AI tools used. Update `README.md` TODOs.
- **Scripts**: `npm start` (run the crew), `npm run dry-run`, `npm test`, and a helper `npm run plug-test` that documents the kill-and-restart procedure.

Ask me before anything that spends money, pushes to GitHub, or needs a secret. Do not read or print `.env`.
