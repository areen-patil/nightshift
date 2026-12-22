const steps = [
  'Pull-the-plug test: prove Nightshift resumes after a hard kill.',
  '',
  '1. Make sure .env is set (DRY_RUN=false) and the fork is the only allow-listed repo.',
  '2. Start the crew:            npm start',
  '3. Wait until runs/run-*.log shows a "fix-start" or "pr-opened" line.',
  '4. Kill it hard (no cleanup):',
  '     Windows:  taskkill /F /PID <pid from the "start" log line>',
  '     Unix:     kill -9 <pid from the "start" log line>',
  '5. Restart:                   npm start',
  '6. Check the new log: it must contain "resuming, N items in flight",',
  '   then continue at the saved stage. No duplicate PR: `gh pr list --head nightshift/<issue>` shows one.',
  '7. Check the report: runs/morning-report-<date>.md lists the stop and resume times from the log.',
];

console.log(steps.join('\n'));
