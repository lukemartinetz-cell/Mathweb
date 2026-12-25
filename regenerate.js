// regenerate.js — regenerate the concepts in regenerate-list.txt, one after another,
// with the same IDs (generate.js --id <id> --replace). Each one shows its review
// and asks before saving, as generate.js does.
//
//   node regenerate.js [--count N] [--yes] [--dry-run] [--verbose] [--manual <dir>]
//   node regenerate.js --status

import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { generate, useManualMode, ManualPending } from './generate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt('--count') ?? Infinity);
if (opt('--manual')) useManualMode(opt('--manual'));

const lines = (await readFile(join(__dirname, 'regenerate-list.txt'), 'utf8')).split(/\r?\n/).map(l => l.trim());
const since = (lines.find(l => l.startsWith('since:')) ?? 'since: 0000-00-00').slice(6).trim();
const ids = lines.filter(l => l && !l.startsWith('#') && !l.startsWith('since:'));

const loadData = async () => JSON.parse(await readFile(join(__dirname, 'concepts.json'), 'utf8'));
const isDone = (data, id) => (data.concepts.find(c => c.id === id)?.generated ?? '') >= since;

let data = await loadData();
const missing = ids.filter(id => !data.concepts.some(c => c.id === id));
if (missing.length) console.log(`⚠ Not in concepts.json (skipped): ${missing.join(', ')}`);
const todo = ids.filter(id => !missing.includes(id) && !isDone(data, id));

if (args.includes('--status')) {
  for (const id of ids) console.log(`${missing.includes(id) ? '?' : isDone(data, id) ? '✓' : '○'} ${id}`);
  console.log(`\n${ids.length - todo.length - missing.length} done, ${todo.length} to go.`);
  process.exit(0);
}

const batch = todo.slice(0, count);
console.log(`Regenerating ${batch.length} of ${todo.length} remaining: ${batch.join(', ')}`);
for (const [i, id] of batch.entries()) {
  console.log(`\n════ ${i + 1}/${batch.length}: ${id} ════`);
  try {
    await generate({ id, replace: true, yes: args.includes('--yes'), dryRun: args.includes('--dry-run'), verbose: args.includes('--verbose') });
  } catch (err) {
    if (err instanceof ManualPending) { console.log(`\n${err.message}`); process.exit(2); }
    console.error(`✗ ${id}: ${err.message}\nStopped. Fix the problem and run node regenerate.js again; finished concepts are skipped.`);
    process.exit(1);
  }
}
data = await loadData();
console.log(`\nDone. ${ids.filter(id => !missing.includes(id) && !isDone(data, id)).length} left. Run node validate.js to check the whole file.`);
