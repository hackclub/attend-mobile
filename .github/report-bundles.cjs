const { appendFileSync, readFileSync, statSync } = require('node:fs');
const { join } = require('node:path');

const outputDir = 'dist';
const budget = 7 * 1024 * 1024;
const { fileMetadata } = JSON.parse(readFileSync(join(outputDir, 'metadata.json'), 'utf8'));
const rows = [
  '### Hermes bytecode',
  '',
  '| Platform | Bundle bytes | Budget bytes |',
  '| --- | ---: | ---: |',
];
for (const platform of ['ios', 'android']) {
  const bundle = fileMetadata[platform]?.bundle;
  if (!bundle?.endsWith('.hbc')) {
    throw new Error(`Missing Hermes bundle for ${platform}`);
  }
  const bytes = statSync(join(outputDir, bundle)).size;
  rows.push(`| ${platform} | ${bytes.toLocaleString('en-US')} | ${budget.toLocaleString('en-US')} |`);
  if (bytes > budget) {
    console.error(`${platform} Hermes bundle is ${bytes} bytes, above the 7 MiB budget`);
    process.exitCode = 1;
  }
}
const report = rows.join('\n') + '\n';
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
}
console.log(report);
