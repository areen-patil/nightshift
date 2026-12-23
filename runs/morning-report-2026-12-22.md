# Nightshift morning report, 2026-12-22

## Summary
- First start: 2026-12-22T18:07:31.860Z
- Last event: 2026-12-23T04:01:00.792Z
- Heartbeats in the logs: 87
- Scans in the logs: 93
- Fixes merged: 6
- Rejected: 0
- Needs you: 4
- Stops: 5
- Resumes: 4
- Issues tracked: 10. In progress: 0.

## Fixed
- **AaKd2HGcuQ_KxpZHY2D_**: Await or return this async assertion. (rule javascript:S8780) in `test/completion.spec.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/2
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified
- **AaKd2HGcuQ_KxpZHY2EA**: Await or return this async assertion. (rule javascript:S8780) in `test/completion.spec.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/3
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified
- **AaKd2HI6uQ_KxpZHY2EF**: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. (rule javascript:S2871) in `lib/index.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/4
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified
- **AaKd2HI6uQ_KxpZHY2EG**: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. (rule javascript:S2871) in `lib/index.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/5
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified
- **AaKd2HJjuQ_KxpZHY2EI**: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator. (rule javascript:S9383) in `lib/search.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/6
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified
- **AaKd2HJhuQ_KxpZHY2EH**: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. (rule javascript:S8786) in `lib/render.js`
  - PR: https://github.com/areen-patil/tldr-node-client/pull/7
  - Quality gate on the PR: OK
  - Reviewer approved, tests passed
  - Stage: verified

## Rejected
_None._

## Restarts and resumes
- stopped at 2026-12-22T18:49:26.194Z, resumed at 2026-12-22T18:49:44.449Z (resuming, 6 items in flight)
- stopped at 2026-12-22T18:54:24.546Z, resumed at 2026-12-22T18:54:43.368Z (resuming, 1 items in flight)
- stopped at 2026-12-22T20:23:39.619Z, resumed at 2026-12-22T20:24:14.921Z (resuming, 1 items in flight)
- stopped at 2026-12-22T21:07:16.842Z, resumed at 2026-12-22T21:07:43.826Z (resuming, 1 items in flight)

## Quality gate
### Recorded for each merged PR
- AaKd2HGcuQ_KxpZHY2D_: PR https://github.com/areen-patil/tldr-node-client/pull/2, gate OK
- AaKd2HGcuQ_KxpZHY2EA: PR https://github.com/areen-patil/tldr-node-client/pull/3, gate OK
- AaKd2HI6uQ_KxpZHY2EF: PR https://github.com/areen-patil/tldr-node-client/pull/4, gate OK
- AaKd2HI6uQ_KxpZHY2EG: PR https://github.com/areen-patil/tldr-node-client/pull/5, gate OK
- AaKd2HJjuQ_KxpZHY2EI: PR https://github.com/areen-patil/tldr-node-client/pull/6, gate OK
- AaKd2HJhuQ_KxpZHY2EH: PR https://github.com/areen-patil/tldr-node-client/pull/7, gate OK

Live check of the default branch: OK (checked 2026-12-23T04:01:19.271Z).

## Needs you
- **AaKd2HICuQ_KxpZHY2EC**: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation. (rule githubactions:S6505) in `.github/workflows/publish.yml`
  - Why: token has no workflow permission
  - Reviewer no verdict recorded, tests not recorded
- **AaKd2HICuQ_KxpZHY2ED**: Using dependencies without locking resolved versions is security-sensitive. (rule githubactions:S8543) in `.github/workflows/publish.yml`
  - Why: token has no workflow permission
  - Reviewer no verdict recorded, tests not recorded
- **AaKd2HICuQ_KxpZHY2EE**: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation. (rule githubactions:S6505) in `.github/workflows/publish.yml`
  - Why: token has no workflow permission
  - Reviewer no verdict recorded, tests not recorded
- **AaKd2HHpuQ_KxpZHY2EB**: Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation. (rule githubactions:S6505) in `.github/workflows/test.yml`
  - Why: token has no workflow permission
  - Reviewer no verdict recorded, tests not recorded
