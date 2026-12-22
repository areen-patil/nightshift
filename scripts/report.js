import { buildMorningReport } from '../src/report-cli.js';

buildMorningReport({ argv: process.argv.slice(2) })
  .then(({ path, gate }) => console.log(`wrote ${path} (quality gate: ${gate})`))
  .catch((err) => {
    console.error(`report: ${err.message}`);
    process.exitCode = 1;
  });
