// delete.js — remove a concept from the whole system (DESIGN.md section 4).
// Removing a concept from one topic only is `node topic.js remove`.
//
//   node delete.js [--dry-run] <concept-id>

import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import './shared.js';

const M = globalThis.Mathweb;
const __dirname = dirname(fileURLToPath(import.meta.url));
const CONCEPTS_PATH = join(__dirname, 'concepts.json');

// Removes <span class="t" data-ref="...">...</span> wrappers and \lnk{id}{...}
// macros, leaving the inner text/LaTeX intact.
function stripLinks(html) {
  if (!html) return html;
  let out = html.replace(/<span class="t" data-ref="[^"]+">([\s\S]*?)<\/span>/g, '$1');
  // \lnk{id}{body}: body may contain one level of nested braces
  let prev;
  do {
    prev = out;
    out = out.replace(/\\lnk\{[^}]+\}\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g, '$1');
  } while (out !== prev);
  return out;
}

// True if `id` appears in any concept's refs[] or links. Topic lists do not count.
function isLinkedFrom(id, concepts) {
  return concepts.some(c => M.outgoingIds(c).has(id));
}

function removeFromTopics(data, id, dryRun) {
  const hit = (data.topics ?? []).filter(t => t.concepts.includes(id));
  for (const t of hit) {
    if (!dryRun) t.concepts = t.concepts.filter(x => x !== id);
    console.log(`  - Removed "${id}" from topic ${t.id}`);
  }
  return hit.length;
}

async function deleteConcept(targetId, { dryRun = false } = {}) {
  const data = JSON.parse(await readFile(CONCEPTS_PATH, 'utf8'));
  const concepts = data.concepts;

  const targetIdx = concepts.findIndex(c => c.id === targetId);
  if (targetIdx === -1) {
    console.error(`Error: "${targetId}" not found in concepts.json.`);
    process.exit(1);
  }
  const target = concepts[targetIdx];
  let demoted = 0, deleted = 0, cascaded = 0, untopiced = 0;

  // 1. What X links to, before anything changes.
  const candidates = M.outgoingIds(target);

  // 2. Is X linked from elsewhere?
  const others = concepts.filter(c => c.id !== targetId);
  const mustKeep = isLinkedFrom(targetId, others);

  // 3. Demote (keeps id, title, names, summary) or delete.
  let work = concepts;
  if (mustKeep) {
    if (M.isStub(target)) {
      console.log(`  ~ Kept stub  "${target.title}" (${targetId}) — still linked`);
    } else {
      console.log(`  ↓ Demoted   "${target.title}" (${targetId}) to stub`);
      demoted++;
      const stub = {
        id: target.id,
        title: target.title,
        names: target.names ?? [],
        summary: target.summary ?? '',
        stub: true,
        inline: stripLinks(target.inline),
        refs: [],
        page: { blocks: [], related: [] },
      };
      work = concepts.map((c, i) => i === targetIdx ? stub : c);
    }
  } else {
    console.log(`  - Deleted   "${target.title}" (${targetId})`);
    deleted++;
    work = concepts.filter(c => c.id !== targetId);
  }

  // 4. Cascade: stubs X linked to that are now linked from nowhere.
  //    Stubs link to nothing, so one level is enough. Full concepts are never
  //    cascade-deleted.
  for (const id of candidates) {
    const c = work.find(x => x.id === id);
    if (!c || !M.isStub(c)) continue;
    if (!isLinkedFrom(id, work.filter(x => x.id !== id))) {
      console.log(`  - Deleted stub "${id}" — no longer linked`);
      cascaded++;
      work = work.filter(x => x.id !== id);
      untopiced += removeFromTopics(data, id, dryRun);
    } else {
      console.log(`  ~ Kept stub   "${id}" — still linked elsewhere`);
    }
  }

  // 5. Topics: a deleted or demoted concept leaves every topic list.
  if (deleted || demoted) untopiced += removeFromTopics(data, targetId, dryRun);

  if (!dryRun) {
    data.concepts = work;
    await writeFile(CONCEPTS_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } else {
    console.log('\n[dry-run] No changes written.');
  }

  const parts = [
    demoted ? `demoted ${demoted} to stub` : '',
    deleted ? `deleted ${deleted}` : '',
    cascaded ? `cascade-deleted ${cascaded} stub${cascaded !== 1 ? 's' : ''}` : '',
    untopiced ? `removed from ${untopiced} topic list${untopiced !== 1 ? 's' : ''}` : '',
  ].filter(Boolean);
  console.log(`\nDone.${parts.length ? ' ' + parts.join(', ') + '.' : ''}`);
}

const args = process.argv.slice(2);
const id = args.find(a => !a.startsWith('--'));
const dryRun = args.includes('--dry-run');

if (!id) {
  console.error('Usage: node delete.js [--dry-run] <concept-id>');
  process.exit(1);
}

deleteConcept(id, { dryRun }).catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
