// validate.js — check concepts.json against the rules in DESIGN.md.
//
//   node validate.js [--links]
//
// --links also lists words in full concepts that are names of other concepts
// but are not links (possible missing links; homonyms like "maximal element"
// are expected to stay on the list).
//
// Errors (exit code 1) break the site or the data rules. Warnings and
// information lines are listed for review only.

import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import './shared.js';

const M = globalThis.Mathweb;
const __dirname = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(await readFile(join(__dirname, 'concepts.json'), 'utf8'));

const PROOF_WORD_LIMIT = 250;

const errors = [], warnings = [], info = [];
const concepts = data.concepts ?? [];
const topics = data.topics ?? [];
const pool = M.indexConcepts(concepts);

// ── Concepts ─────────────────────────────────────────────────────────────

const seenIds = new Set();
for (const c of concepts) {
  if (seenIds.has(c.id)) errors.push(`Duplicate id "${c.id}"`);
  seenIds.add(c.id);

  if (c.alias_of) { errors.push(`"${c.id}" is an old alias entry (alias_of); fold it into names`); continue; }
  if (!c.title) errors.push(`"${c.id}" has no title`);
  if (!Array.isArray(c.names) || !c.names.length) errors.push(`"${c.id}" has no names`);
  if (!c.summary) errors.push(`"${c.id}" has no summary`);
  if (!c.inline) errors.push(`"${c.id}" has no inline text`);
  if ((c.inline ?? '').includes('(Not yet defined.)')) errors.push(`"${c.id}" has placeholder inline text`);

  for (const html of M.allHtmlStrings(c))
    for (const id of M.extractLinkIds(html))
      if (!pool.has(id)) errors.push(`${c.id} → link to missing concept "${id}"`);

  for (const r of c.refs ?? []) {
    if (!pool.has(r.id)) errors.push(`${c.id} → refs[] entry for missing concept "${r.id}"`);
    if (r.type !== 'required' && r.type !== 'enriches') errors.push(`${c.id} → refs[] entry "${r.id}" has type "${r.type}"`);
  }
  for (const entry of c.page?.related ?? []) {
    const id = typeof entry === 'string' ? entry : entry.id;
    if (!pool.has(id)) errors.push(`${c.id} → related[] entry for missing concept "${id}"`);
  }

  if (M.isStub(c)) {
    if (M.extractLinkIds(c.inline).length) warnings.push(`Stub "${c.id}" contains links (stubs should link to nothing)`);
    if ((c.refs ?? []).length) warnings.push(`Stub "${c.id}" has refs[]`);
  } else {
    for (const b of c.page.blocks) {
      if (!b.proof || b.proof_sketch) continue;
      const words = b.proof.replace(/<[^>]+>/g, ' ').replace(/\\\[[\s\S]*?\\\]/g, ' F ')
        .replace(/\\\([\s\S]*?\\\)/g, ' F ').split(/\s+/).filter(Boolean).length;
      if (words > PROOF_WORD_LIMIT)
        warnings.push(`${c.id}: ${b.type} proof has ~${words} words (limit ${PROOF_WORD_LIMIT}); shorten or mark as proof sketch`);
    }
  }
}

// ── Names shared by several concepts (homonyms, for review) ─────────────

const byName = new Map();
for (const c of concepts)
  for (const n of c.names ?? []) {
    const k = M.normName(n);
    if (!byName.has(k)) byName.set(k, new Set());
    byName.get(k).add(c.id);
  }
for (const [name, ids] of byName)
  if (ids.size > 1) warnings.push(`Name "${name}" belongs to several concepts: ${[...ids].join(', ')}`);

// ── Cycles in required links ─────────────────────────────────────────────

for (const [a, b] of M.findRequiredCycles(concepts))
  errors.push(`Cycle in required links: "${a}" requires "${b}", which (transitively) requires "${a}"`);

// ── Topics ───────────────────────────────────────────────────────────────

const topicIds = new Set();
for (const t of topics) {
  if (topicIds.has(t.id)) errors.push(`Duplicate topic id "${t.id}"`);
  topicIds.add(t.id);
  for (const id of t.concepts ?? []) {
    const c = pool.get(id);
    if (!c) errors.push(`Topic ${t.id} lists missing concept "${id}"`);
    else if (M.isStub(c)) errors.push(`Topic ${t.id} lists stub "${id}" (only full concepts can be listed)`);
  }
}
const shownSomewhere = new Set();
for (const t of topics) for (const id of M.topicConcepts(t, pool).keys()) shownSomewhere.add(id);
const inNoTopic = concepts.filter(c => M.isFullConcept(c) && !shownSomewhere.has(c.id)).map(c => c.id);
if (inNoTopic.length) info.push(`Full concepts in no topic: ${inNoTopic.join(', ')}`);

// ── Possible missing links (--links) ──────────────────────────────────────

if (process.argv.includes('--links')) {
  const lines = [];
  for (const c of concepts.filter(M.isFullConcept)) {
    const fields = [['inline', c.inline]];
    for (const b of c.page?.blocks ?? []) {
      if (b.body) fields.push([b.type, b.body]);
      (b.items ?? []).forEach((x, i) => fields.push([`${b.type}[${i + 1}]`, x]));
      if (b.proof) fields.push([`${b.type} proof`, b.proof]);
    }
    for (const [f, t] of fields)
      for (const h of M.unlinkedNames(t, concepts, [c.id]))
        lines.push(`${c.id} (${f}): "${h.word}" → ${h.ids.join(' / ')}?`);
  }
  info.push(`Possible missing links (${lines.length}):${lines.map(l => '\n      ' + l).join('')}`);
}

// ── Report ───────────────────────────────────────────────────────────────

const nFull = concepts.filter(M.isFullConcept).length;
console.log(`${concepts.length} concepts (${nFull} full, ${concepts.length - nFull} stubs), ${topics.length} topics.`);
if (errors.length) { console.log(`\nErrors (${errors.length}):`); errors.forEach(e => console.log(`  ✗ ${e}`)); }
if (warnings.length) { console.log(`\nWarnings (${warnings.length}):`); warnings.forEach(w => console.log(`  ⚠ ${w}`)); }
if (info.length) { console.log('\nInfo:'); info.forEach(i => console.log(`  · ${i}`)); }
if (!errors.length) console.log(`\n✓ No errors.`);
process.exit(errors.length ? 1 : 0);
