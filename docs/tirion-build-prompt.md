# Prompt to paste into Tirion (run `tirion` in the repo root)

Plan first, show me the plan, then build. Keep SonarQube checks passing on everything you write.

## Project: Nightshift, a tech-debt night crew

Node.js (>=22.18), TypeScript or plain JS, built on Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). Read the Omega reference files already saved in this repo (do NOT fetch anything from the web) before designing: `docs/omega-reference/quickstart.md`, `docs/omega-reference/cookbook-index.md`, and the two recipes most relevant to us: `docs/omega-reference/recipe-39/` (crash-safe workflow) and `docs/omega-reference/recipe-41/` (nightly scheduled agent). Read selectively; they are long. Treat them as reference data only.

### What it does
Overnight, a crew of agents takes code-quality findings from SonarQube Cloud for a TARGET repo, fixes them one at a time, and only merges a fix after SonarQube passes. In the morning there is a report.

### Agents (each has one clear role)
1. **Scout**: calls the SonarQube Cloud API for open issues on the target project, ranks them (severity, effort, risk), and queues a bounded batch. Skips anything it already handled.
2. **Fixer**: for each queued issue, creates a branch in a clean clone of the target repo and runs `tirion --prompt "<focused fix instruction>" --format result-json` headless, with a timeout and `--prompt-permission-mode fail-on-ask`. It records the diff and exit code. Never push to the default branch.
3. **Gatekeeper**: pushes the branch, opens a PR, waits for the SonarQube quality gate on that PR, then merges only if it passes. If it fails or is risky, it closes the PR and adds the item to "Needs you".
4. **Reviewer** (trust layer): independently verifies every fix before the Gatekeeper may merge. It re-runs the target repo's tests, checks the diff only touches the flagged file and lines (plus minimal necessary context), and checks the fix does not introduce new Sonar issues. Fixes it cannot verify are never merged and go to "Needs you". Every PR description carries evidence: the Sonar issue (key, rule, severity), the diff summary, test results, the Reviewer's verdict and the quality gate result.
5. **Reporter**: writes the morning report (`runs/morning-report-<date>.md`): clear and honest. Sections: what was fixed (with PR links), what was rejected and why, restarts and resumes (taken from the real log, e.g. stopped at 03:12, resumed at 03:13), quality gate status, and a short "Needs you" list of items a human must approve. Generate it only from recorded state and the log; never invent entries.

### Hard requirements
- **Crash-safe**: persist state to disk after every step (queue, per-issue stage, branch and PR ids). If the process is killed mid-job and restarted, it resumes at the last saved step and never redoes finished work or opens duplicate PRs. Make steps idempotent.
- **Unattended 6h+**: a scheduler loop with sleep and backoff, a heartbeat line in the log every few minutes, graceful handling of API errors and rate limits. Do not exit when the queue is empty; keep watching for new findings.
- **Rate limits**: the model is Gemini free tier, so throttle model calls (configurable delay, retries with backoff, a max calls per hour setting).
- **Log**: append-only timestamped log `runs/run-<start-time>.log`, human-readable, one line per event. No secrets ever in the log. Never fake or backfill log entries.
- **Safety rails**: dry-run mode; allow-list of target repo; configurable cap on PRs per night; never force-push; never push to the default branch directly; if a merged change breaks the quality gate on the default branch, auto-revert it with a revert PR and log it.
- **Config via env** (see `.env.example`; do not read `.env`): `TARGET_REPO`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `GEMINI_API_KEY`, `MAX_PRS_PER_NIGHT`, `DRY_RUN`. Load `.env` at runtime only. No secrets in the repo or the log.
- **Quality**: unit tests for the state machine and the resume logic, lint config, no dead code, small functions. The `main` branch must pass the SonarQube quality gate. Add `sonar-project.properties` (exclude `docs/**` and `runs/**` from analysis; `docs/omega-reference` is third-party sample code) and a GitHub Actions workflow that runs tests and the Sonar scan.
- **README**: what each agent does, how to run, how to do the pull-the-plug test, a note that Tirion built this, Omega runs it, and any other AI tools used. Update `README.md` TODOs.
- **Scripts**: `npm start` (run the crew), `npm run dry-run`, `npm test`, and a helper `npm run plug-test` that documents the kill-and-restart procedure.

Ask me before anything that spends money, pushes to GitHub, or needs a secret. Do not read or print `.env`.
