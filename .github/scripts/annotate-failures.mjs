// Turns the "failing tests" section of node:test output into GitHub annotations, which are
// readable without signing in (job logs are not). Usage: node annotate-failures.mjs <log>...
import { existsSync, readFileSync } from 'node:fs';

const encode = text => text.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
let emitted = 0;
for (const file of process.argv.slice(2).filter(existsSync)) {
  const lines = readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const totals = lines.filter(line => /^ℹ (tests|pass|fail|cancelled|skipped) \d+/.test(line)).map(line => line.slice(2)).join(', ');
  if (totals) console.log(`::notice title=${file} totals::${totals}`);
  const start = lines.findIndex(line => line.includes('failing tests:'));
  if (start < 0) continue;
  const blocks = [];
  let current;
  for (const line of lines.slice(start + 1)) {
    if (/^\s*test at /.test(line)) { current = [line.trim()]; blocks.push(current); continue; }
    if (current && current.length < 25) current.push(line);
  }
  // Real errors first; subtests cancelled because their suite failed carry no information.
  const cancelled = block => block.some(line => line.includes('was cancelled'));
  blocks.sort((a, b) => cancelled(a) - cancelled(b));
  for (const block of blocks) {
    if (emitted >= 10) break;
    const title = (block.find(line => /✖/.test(line)) ?? block[0]).trim().slice(0, 200);
    console.log(`::error title=${encode(title)}::${encode(block.join('\n').slice(0, 3500))}`);
    emitted++;
  }
}
if (!emitted) console.log('No failing tests section found.');
