import { readRunLogs, parseVerifyArgs, verifyLog } from '../src/logs.js';

try {
  const opts = parseVerifyArgs(process.argv.slice(2));
  const { code, out } = verifyLog({ logs: readRunLogs('runs'), ...opts });
  console.log(out.join('\n'));
  process.exitCode = code;
} catch (err) {
  console.error(`verify-log: ${err.message}`);
  process.exitCode = 2;
}
