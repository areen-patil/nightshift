import { buildMorningReport } from '../src/report-cli.js';
import { printable } from '../src/logs.js';

buildMorningReport({ argv: process.argv.slice(2) })
  .then(({ path, gate }) => console.log(`wrote ${printable(path)} (quality gate: ${printable(gate)})`))
  .catch((err) => {
    console.error(`report: ${printable(err?.message ?? err)}`);
    process.exitCode = 1;
  });
