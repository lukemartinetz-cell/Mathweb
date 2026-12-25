// topic.js — manage topic lists in concepts.json. Never deletes concepts.
//
//   node topic.js create <topic-id> "<Title>"
//   node topic.js add    <topic-id> <concept-id> [<concept-id> ...]
//   node topic.js remove <topic-id> <concept-id> [<concept-id> ...]
//   node topic.js list   [<topic-id>]
//   (--dry-run on create/add/remove shows the result without writing)

import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import './shared.js';

const M = globalThis.Mathweb;
const __dirname = dirname(fileURLToPath(import.meta.url));
const CONCEPTS_PATH = join(__dirname, 'concepts.json');

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function findTopic(data, id) {
  const t = (data.topics ?? []).find(t => t.id === id);
  if (!t) fail(`topic "${id}" does not exist. Existing: ${(data.topics ?? []).map(t => t.id).join(', ') || '(none)'}`);
  return t;
}

function topicsShowing(data, pool, conceptId) {
  return (data.topics ?? []).filter(t => M.topicConcepts(t, pool).has(conceptId));
}

function printTopic(t, pool) {
  const shown = M.topicConcepts(t, pool);
  const listed = M.sortByPrerequisites(t.concepts, pool);
  const computed = M.sortByPrerequisites([...shown.keys()].filter(id => !t.concepts.includes(id)), pool);
  const label = id => {
    const c = pool.get(id);
    if (!c) return `${id}  (missing!)`;
    return `${c.title} (${id})${M.isStub(c) ? '  [stub]' : ''}`;
  };
  console.log(`\n${t.title} (${t.id}) — ${t.concepts.length} in list, ${shown.size} shown\n`);
  console.log('  In the list:');
  for (const id of listed) console.log(`    ${label(id)}`);
  if (!listed.length) console.log('    (empty)');
  console.log('\n  Shown because they are required:');
  for (const id of computed) console.log(`    ${label(id)}  — ${shown.get(id)}`);
  if (!computed.length) console.log('    (none)');
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const [cmd, topicId, ...rest] = args.filter(a => !a.startsWith('--'));

  const data = JSON.parse(await readFile(CONCEPTS_PATH, 'utf8'));
  data.topics ??= [];
  const pool = M.indexConcepts(data.concepts);
  let changed = false;

  switch (cmd) {
    case 'create': {
      const title = rest.join(' ');
      if (!topicId || !title) fail('usage: node topic.js create <topic-id> "<Title>"');
      if (!ID_RE.test(topicId)) fail(`"${topicId}" is not a valid ID (lower case, digits and hyphens).`);
      if (data.topics.some(t => t.id === topicId)) fail(`topic "${topicId}" already exists.`);
      data.topics.push({ id: topicId, title, concepts: [] });
      console.log(`+ Created topic "${title}" (${topicId}).`);
      changed = true;
      break;
    }

    case 'add': {
      if (!topicId || !rest.length) fail('usage: node topic.js add <topic-id> <concept-id> [...]');
      const t = findTopic(data, topicId);
      for (const id of rest) {
        const c = pool.get(id);
        if (!c) { console.log(`✗ "${id}" does not exist — skipped.`); continue; }
        if (M.isStub(c)) { console.log(`✗ "${id}" is a stub — only full concepts can be added by hand.`); continue; }
        if (t.concepts.includes(id)) { console.log(`~ "${id}" is already in the list.`); continue; }
        const wasShown = M.topicConcepts(t, pool).has(id);
        t.concepts.push(id);
        console.log(`+ Added ${c.title} (${id})` + (wasShown ? ' (it was already shown as a prerequisite)' : ''));
        changed = true;
      }
      break;
    }

    case 'remove': {
      if (!topicId || !rest.length) fail('usage: node topic.js remove <topic-id> <concept-id> [...]');
      const t = findTopic(data, topicId);
      for (const id of rest) {
        if (!t.concepts.includes(id)) { console.log(`~ "${id}" is not in the list of ${topicId}.`); continue; }
        const before = M.topicConcepts(t, pool);
        t.concepts = t.concepts.filter(x => x !== id);
        const after = M.topicConcepts(t, pool);
        console.log(`- Removed ${pool.get(id)?.title ?? id} (${id}) from ${topicId}.`);
        if (after.has(id))
          console.log(`  Still shown: ${after.get(id)}.`);
        const gone = [...before.keys()].filter(x => !after.has(x) && x !== id);
        if (gone.length) console.log(`  No longer shown: ${gone.join(', ')}`);
        if (!topicsShowing(data, pool, id).length)
          console.log(`  Note: ${id} is now in no topic (it still exists and shows under "All concepts").`);
        changed = true;
      }
      break;
    }

    case 'list': {
      if (topicId) printTopic(findTopic(data, topicId), pool);
      else {
        if (!data.topics.length) console.log('No topics.');
        for (const t of data.topics) {
          const shown = M.topicConcepts(t, pool);
          console.log(`${t.id}  "${t.title}"  — ${t.concepts.length} in list, ${shown.size} shown`);
        }
        const inNone = data.concepts.filter(c => M.isFullConcept(c) && !topicsShowing(data, pool, c.id).length);
        if (inNone.length) console.log(`\nFull concepts in no topic: ${inNone.map(c => c.id).join(', ')}`);
      }
      break;
    }

    default:
      console.error('Usage:\n' +
        '  node topic.js create <topic-id> "<Title>"\n' +
        '  node topic.js add    <topic-id> <concept-id> [...]\n' +
        '  node topic.js remove <topic-id> <concept-id> [...]\n' +
        '  node topic.js list   [<topic-id>]');
      process.exit(1);
  }

  if (changed) {
    if (dryRun) console.log('\n[dry-run] Not writing to concepts.json.');
    else await writeFile(CONCEPTS_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
}

main().catch(err => fail(err.message));
