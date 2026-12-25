// generate.js — generate one concept entry (DESIGN.md sections 4–6).
//
//   node generate.js "<name>" [--hint "<text>"] [--topic <topic-id>] [--yes]
//   node generate.js --id <stub-id> [--topic <topic-id>] [--yes]
//   Options: --dry-run (write nothing), --verbose (print every phase)
//
// Pipeline:
//   P0  pick the meaning of the name (by name only) — the owner confirms
//   P1  write the entry; the writer marks linked terms itself:
//         [[shown text|key]] in prose, \lnk{key}{...} inside formulas,
//       and lists the meaning of every key once
//   P2  one check per entry: assign each key to an existing concept or a new
//       stub, confirm unmarked words that are names of existing concepts (found
//       by a deterministic scan), name missing terms, and check the definition
//       against the summary; the code then marks every confirmed occurrence
//   P3  classify each linked concept as required / enriches
//   P4  deterministic HTML assembly, checks, confirmation, write

import Anthropic from '@anthropic-ai/sdk';
import { readFile, writeFile } from 'fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { createInterface } from 'readline/promises';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import './shared.js';

const M = globalThis.Mathweb;
const __dirname = dirname(fileURLToPath(import.meta.url));
const CONCEPTS_PATH = join(__dirname, 'concepts.json');
const MODEL = 'claude-opus-4-8';
const PROOF_WORD_LIMIT = 250;
const MAX_REQUIRED = 10;

// ── System prompts ────────────────────────────────────────────────────────

const SYS_P0 = `You help a mathematics learning app decide which concept a name refers to, before an entry is generated.

The app is an exact dictionary of mathematical definitions. Every concept exists exactly once and has a permanent ID. Names can be homonyms (e.g. "normal" for subgroups and for vectors); those are different concepts with different IDs.

Given: a name, an optional hint from the owner, existing concepts whose names match the name exactly, and some similar existing concepts.

Pick the ONE meaning the owner most likely wants (use the hint if given; otherwise the most common meaning in university mathematics).

Output a single JSON object:
{
  "title": "Normal subgroup",
  "summary": "A subgroup invariant under conjugation by all elements of the group.",
  "existing_id": "normal-subgroup" or null,
  "proposed_id": "normal-subgroup"
}

Rules:
- title: sentence case, singular ("Prime ideal", not "Prime Ideals").
- summary: one line, plain text (no LaTeX, no markup), saying exactly what the concept is. If the term has common differing conventions, the summary names the chosen one (e.g. "... with 1"). Use the convention of related existing concepts.
- existing_id: the ID of an existing concept or stub that has exactly this meaning (including one that differs only by a convention), else null.
- proposed_id: kebab-case ID for a new concept. Use the plain name ("prime-ideal") unless an existing concept already has that name with another meaning; then qualify it ("normal-vector").
- Output only JSON, no markdown fences.`;

const SYS_P1 = `You write entries for an exact dictionary of mathematical definitions (a mathematics learning app). Every term a reader might not know must be clickable, so they can understand each entry or trace it back to another one.

Output a single JSON object — NO HTML. Plain text with LaTeX, plus link markers (below).

Schema:
{
  "title": "Prime ideal",
  "names": ["prime ideal", "prime ideals"],
  "inline": "1–2 sentences: what the concept is. Shown when a reader clicks the term elsewhere.",
  "intuition": "ONE sentence in plain words. Informal, makes no formal claim.",
  "def": "The main definition. ONE definition only.",
  "def_proof": "(only if the definition contains a claim) proof of that claim",
  "def_proof_sketch": false,
  "equiv": ["Equivalent definition 1", "Equivalent definition 2"],
  "equiv_proof": "(required if equiv is non-empty) proof that each equivalent definition is equivalent to the main one",
  "equiv_proof_sketch": false,
  "keys": { "ideal": "subset of a commutative ring closed under addition and under multiplication by ring elements" }
}

Contents:
- Only: one sentence of intuition, the main definition, equivalent definitions, and the proofs they need. NO motivation, NO examples, NO propositions or further results.
- Main definition: the definition usual in university lectures. If the definition contains a claim (e.g. "the nilradical is THE IDEAL of nilpotent elements", or that an operation is well-defined), keep the claim and prove it in def_proof. Do not switch to a less common definition to avoid a claim.
- If a concept can be defined by its properties (axiomatically) or by a construction, the main definition is the one by properties; give the construction as an equivalent definition.
- "Set", "element" and "map" are the bottom of the dictionary: explain them in words only, with no prerequisites (naive set theory).
- The main definition must agree with the given summary, including its convention (e.g. rings have a 1).
- Content is topic-neutral: never refer to a course, lecture, chapter or "as we saw".
- names: every word form that refers to this concept (singular, plural, common synonyms).

Proofs:
- Continuous rigorous prose with LaTeX, no step numbers, no bullet points.
- Write a proof in full if it fits within about ${PROOF_WORD_LIMIT} words. Otherwise write a short proof sketch (key idea and main steps) and set the matching *_proof_sketch to true.
- A proof may use standard results; mention a named theorem by name and mark it as a link.
- Omit def_proof when the definition contains no claim. Omit equiv, equiv_proof when there are no equivalent definitions.

Link markers — you decide which terms are clickable:
- In prose: [[shown text|key]], e.g. "Let \\(R\\) be a [[commutative ring|commutative-ring]]" or "two [[ideals|ideal]]".
- Inside a formula: \\lnk{key}{latex}, e.g. "\\( \\lnk{quotient-ring}{R/\\mathfrak{p}} \\)" or only a part: "\\( R/\\lnk{maximal-ideal}{\\mathfrak{m}} \\)". Never nest \\lnk.
- Variables link to the concept they are an instance of: "Let \\( \\lnk{commutative-ring}{R} \\) be ..." where R is introduced.
- Mark EVERY occurrence of a term, not only the first, in every field: inline, intuition, definition, equivalent definitions and proofs. The intuition sentence is linked like every other field ("a [[vector space|vector-space]] whose scalars come from a [[ring|ring]] instead of a [[field|field]]"). When in doubt whether a term needs a link, mark it.
- A term that has no entry yet still gets a marker (with a new key); the entry is created as a stub.
- Do not mark the concept being defined itself.
- Do not mark "set", "element", "map"/"function" or other words a reader of the dictionary is assumed to know.
- Adjectives and nouns are marked separately, each with its own entry: "[[commutative|commutative-ring]] [[Noetherian|noetherian-ring]] [[ring|ring]]". A property entry is always for a specific noun (noetherian-ring, not noetherian). Negations link to the positive property ("non-commutative" → commutative-ring). Properties that are part of the convention get no entry ("ring with 1" → ring). Compound terms are one link ("[[ring homomorphism|ring-homomorphism]]"), and adjectives that change the noun stay with it ("[[skew field|skew-field]]").
- Named theorems are linked like terms (e.g. "[[Chinese remainder theorem|chinese-remainder-theorem]]").

Keys:
- A key is a kebab-case label for this text only. Use the ID of an existing concept when you mean exactly that concept; otherwise invent one.
- The same word with different meanings gets different keys. The same key always means the same concept.
- "keys" lists EVERY key you used, once, with a one-line plain-text meaning (no LaTeX) precise enough to tell homonyms apart and to serve as the summary of a new entry.

Format:
- LaTeX: inline \\( ... \\), display \\[ ... \\]. All backslashes doubled in JSON strings.
- Enumerated conditions: separate them with \\n — "(i) ...\\n(ii) ...".
- Emphasis: \\emph{...} in prose only, never inside math. Emphasize the term being defined.
- Use \\mathfrak{a}, \\mathfrak{b} for ideals, \\mathfrak{m} for maximal, \\mathfrak{p} for prime ideals.
- Output only JSON, no markdown fences.`;

const SYS_P2 = `You check the links of a newly written entry in an exact dictionary of mathematics.

The writer marked terms with keys and gave each key a meaning. For each key you get: its meaning, the words it was used for, and candidate existing concepts (id, title, summary). Decide for each key which concept it refers to.

Output a single JSON object:
{
  "keys": {
    "ideal": { "match": "ideal" },
    "normal": { "match": null, "new": { "id": "normal-subgroup", "title": "Normal subgroup", "names": ["normal subgroup", "normal subgroups", "normal"], "summary": "...", "inline": "..." } },
    "ring-without-one": { "match": "ring", "convention": "text uses rings without 1; the entry ring has 1" },
    "weird": { "match": null, "unclear": "could be X or Y" , "new": { ... } }
  },
  "unmarked": {
    "field": { "match": "field" },
    "operation": { "match": "binary-operation" },
    "commutative": { "match": null }
  },
  "missing": [
    { "words": ["vector space", "vector spaces"], "new": { "id": "vector-space", "title": "Vector space", "names": ["vector space", "vector spaces"], "summary": "...", "inline": "..." } }
  ],
  "summary_check": { "ok": true, "problem": "" }
}

Rules:
- match: the ID of the candidate with the same meaning, or null if none of the candidates means this.
- A key whose meaning differs from a candidate ONLY by a convention (e.g. ring with or without 1) is a match; describe the difference in "convention".
- Watch for the same concept under another name (e.g. "ring map" vs "ring homomorphism"): that is a match.
- new (only when match is null): the new stub entry.
    id: kebab-case, the plain name; if a candidate already uses that name with another meaning (a homonym), a qualified id (e.g. "normal-vector").
    title: sentence case, singular.
    names: word forms (singular, plural, synonyms).
    summary: one line, plain text, no LaTeX; names the chosen convention if conventions differ.
    inline: one sentence definition, plain text with LaTeX \\( \\) allowed, no markup.
- unclear: set only if you cannot decide; explain briefly. The owner will look at it.
- unmarked: words the writer left unmarked although an existing concept has that name. For each word you get where it occurs and the concepts with that name. match: the ID if the word means that concept in EVERY listed place, otherwise null (a homonym or everyday use, e.g. "maximal element" is not a maximal ideal, "commutative" in "the operation is commutative" is not a commutative ring). Every listed word appears exactly once.
- missing: terms in the full text below that a reader might not know, are neither marked nor listed under unmarked, and should be clickable (e.g. "vector space"). Give the exact words as they appear in the text and either "match": an existing ID from the concept list, or "new" (as above). Leave out "set", "element", "map", everyday words, familiar examples used only for comparison (e.g. "like the integers"), and the concept being defined. Usually empty.
- summary_check: does the main definition agree with the entry's summary (same concept, same convention)? ok=false with a short problem otherwise.
- Output only JSON, no markdown fences.`;

const SYS_P3 = `You classify concept dependencies for a mathematical dictionary entry.

Given: the main definition (with linked terms shown as "word {id}"), the list of linked concept IDs, and the existing required-dependency graph.

Output a single JSON object:
{ "refs": [ { "id": "concept-id", "type": "required" }, { "id": "concept-id", "type": "enriches" } ] }

Rules:
- "required" ONLY for concepts that are load-bearing in the MAIN definition:
    (a) IS-A parent type: "X is a Y", "X is an additive Y", "a Y is called X if ..." → Y is required.
    (b) Core ingredient: the definition cannot be read without this concept (its operation, structure or property is used by name).
- Everything else is "enriches": concepts only in equivalent definitions, proofs, the intuition or the inline text, and concepts in the definition used only for context.
- CYCLE RULE: if concept B already requires the new concept (directly or transitively), B must be "enriches".
- At most ${MAX_REQUIRED} required. Every given ID appears exactly once.
- Output only JSON, no markdown fences.`;

// ── Claude ────────────────────────────────────────────────────────────────

let client = null;
let callClaudeImpl = async (system, user, { thinking = false, maxTokens = 4000 } = {}) => {
  client ??= new Anthropic();
  const params = { model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] };
  if (thinking) params.thinking = { type: 'adaptive' };
  const msg = await client.messages.stream(params).finalMessage();
  const block = msg.content.find(b => b.type === 'text');
  if (!block) throw new Error('No text block in Claude response');
  return block.text.trim();
};
export function setCallClaude(fn) { callClaudeImpl = fn; }   // for tests
const callClaude = (...a) => callClaudeImpl(...a);

// ── Manual mode (--manual <dir>) ──────────────────────────────────────────
// Instead of calling the API, each AI request is written to
// <dir>/<tag>.<phase>.request.md and its answer is read from
// <dir>/<tag>.<phase>.response.json. When an answer is missing, the run stops;
// answer the request (e.g. in a normal Claude chat: paste the whole request
// file, save the reply as the response file) and run the same command again.
// Everything else (prompts, checks, review, saving) is identical.
export class ManualPending extends Error {}
let manualTag = 'run';
export function useManualMode(dir) {
  const phases = new Map([[SYS_P0, 'P0'], [SYS_P1, 'P1'], [SYS_P2, 'P2'], [SYS_P3, 'P3']]);
  mkdirSync(dir, { recursive: true });
  callClaudeImpl = async (system, user) => {
    const base = join(dir, `${manualTag}.${phases.get(system) ?? 'X'}`);
    const request = `# System prompt\n\n${system}\n\n# User message\n\n${user}\n`;
    const reqFile = `${base}.request.md`, resFile = `${base}.response.json`;
    const old = existsSync(reqFile) ? readFileSync(reqFile, 'utf8') : null;
    if (old !== request) {
      writeFileSync(reqFile, request, 'utf8');
      if (old !== null && existsSync(resFile)) renameSync(resFile, `${resFile}.stale`);
    }
    if (!existsSync(resFile)) throw new ManualPending(`Waiting for an answer:\n  request: ${reqFile}\n  answer:  ${resFile}\nAnswer it, then run the same command again.`);
    return readFileSync(resFile, 'utf8').trim();
  };
}

function parseJSON(raw) {
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  return JSON.parse((fence ? fence[1] : raw).trim());
}

// ── Text utilities ────────────────────────────────────────────────────────

const WB_L = String.raw`(?<![\p{L}\p{N}_-])`;
const WB_R = String.raw`(?![\p{L}\p{N}_-])`;
const MARK_RE = /\[\[([^\[\]|]+?)\|([a-z0-9]+(?:-[a-z0-9]+)*)\]\]/g;
const LNK_RE = /\\lnk\{([a-z0-9]+(?:-[a-z0-9]+)*)\}/g;

// Split text into [{ text, latex }] segments: \( \) and \[ \] regions are latex.
export function tokenizeLatex(text) {
  const segs = [];
  let i = 0;
  while (i < text.length) {
    const il = text.indexOf('\\(', i), dl = text.indexOf('\\[', i);
    let next = -1, end = '';
    for (const [pos, e] of [[il, '\\)'], [dl, '\\]']])
      if (pos !== -1 && (next === -1 || pos < next)) { next = pos; end = e; }
    if (next === -1) { segs.push({ text: text.slice(i), latex: false }); break; }
    if (next > i) segs.push({ text: text.slice(i, next), latex: false });
    const ei = text.indexOf(end, next + 2);
    if (ei === -1) { segs.push({ text: text.slice(next), latex: false }); break; }
    segs.push({ text: text.slice(next, ei + 2), latex: true });
    i = ei + 2;
  }
  return segs;
}

// \emph / \textbf → <em> / <strong>; newlines → <br> outside formulas.
export function plainToHtml(text) {
  if (!text) return '';
  const converted = text
    .replace(/\\emph\{((?:[^{}]|\{[^{}]*\})*)\}/g, '<em>$1</em>')
    .replace(/\\textbf\{((?:[^{}]|\{[^{}]*\})*)\}/g, '<strong>$1</strong>');
  return tokenizeLatex(converted)
    .map(seg => seg.latex ? seg.text : seg.text.replace(/\n/g, '<br>'))
    .join('')
    .trim();
}

// Every key used in a text, with the words shown for it (prose markers only).
export function collectKeys(text, out = new Map()) {
  const add = (key, word) => {
    if (!out.has(key)) out.set(key, new Set());
    if (word) out.get(key).add(word.trim());
  };
  for (const seg of tokenizeLatex(text || '')) {
    if (seg.latex) { let m; LNK_RE.lastIndex = 0; while ((m = LNK_RE.exec(seg.text))) add(m[1], null); }
    else { let m; MARK_RE.lastIndex = 0; while ((m = MARK_RE.exec(seg.text))) add(m[2], m[1]); }
  }
  return out;
}

// Replace markers by links. keyToId maps key → concept id (or null: no link).
export function resolveMarkers(html, keyToId, selfId) {
  return tokenizeLatex(html || '').map(seg => {
    if (seg.latex) {
      // \lnk{key}{...}: keep with the resolved id, or drop the wrapper
      let s = seg.text;
      s = s.replace(LNK_RE, (_, key) => {
        const id = keyToId.get(key);
        return id && id !== selfId ? `\\lnk{${id}}` : '\\lnkdrop';
      });
      // remove \lnkdrop{...} wrappers (body may contain nested braces)
      let prev;
      do {
        prev = s;
        s = s.replace(/\\lnkdrop\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g, '{$1}');
      } while (s !== prev);
      return s;
    }
    return seg.text.replace(MARK_RE, (_, word, key) => {
      const id = keyToId.get(key);
      return id && id !== selfId ? `<span class="t" data-ref="${id}">${word}</span>` : word;
    });
  }).join('');
}

// Plain-language text of a field: markers → "word {key}" (for P3) or "word".
function markersToText(text, withKeys) {
  return (text || '').replace(MARK_RE, (_, w, k) => withKeys ? `${w} {${k}}` : w)
    .replace(/\\lnk\{([^}]+)\}/g, withKeys ? '\\lnk{$1}' : '');
}

// Unmarked occurrences of marked words (outside formulas and markers).
// Occurrences inside the entry's own names ("abelian group" in the entry
// abelian-group) are not counted.
export function findForgottenMarkers(fields, keyWords, ownNames = []) {
  const issues = [];
  const own = [...ownNames].sort((a, b) => b.length - a.length)
    .map(n => new RegExp(`${WB_L}${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${WB_R}`, 'giu'));
  for (const [field, text] of fields) {
    let prose = tokenizeLatex(text || '').filter(s => !s.latex).map(s => s.text).join(' ')
      .replace(MARK_RE, ' ');
    for (const re of own) prose = prose.replace(re, ' ');
    for (const [key, words] of keyWords)
      for (const w of words) {
        const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`${WB_L}${esc}${WB_R}`, 'iu').test(prose))
          issues.push(`"${w}" (${key}) appears unmarked in ${field}`);
      }
  }
  return [...new Set(issues)];
}

// The writer's text fields, in page order.
function fieldsOf(w) {
  return [
    ['inline', w.inline], ['intuition', w.intuition], ['def', w.def], ['def_proof', w.def_proof],
    ...(w.equiv ?? []).map((e, i) => [`equiv[${i + 1}]`, e]), ['equiv_proof', w.equiv_proof],
  ].filter(([, t]) => t);
}

// Mark the unmarked occurrences of confirmed words: wordToId maps a normalized
// word to a concept id; the marker key is "chk-<id>".
export function markUnlinked(text, concepts, excludeIds, wordToId) {
  let out = text || '';
  for (const h of M.unlinkedNames(out, concepts, excludeIds).reverse()) {
    const id = wordToId.get(M.normName(h.word));
    if (id) out = out.slice(0, h.start) + `[[${h.word}|chk-${id}]]` + out.slice(h.end);
  }
  return out;
}

function countWords(text) {
  return (text || '').replace(/\\\[[\s\S]*?\\\]/g, ' F ').replace(/\\\([\s\S]*?\\\)/g, ' F ')
    .replace(MARK_RE, '$1').split(/\s+/).filter(Boolean).length;
}

const kebab = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function uniqueId(base, taken) {
  let id = kebab(base) || 'concept', n = 2;
  while (taken.has(id)) id = `${kebab(base)}-${n++}`;
  return id;
}

// Concepts with words in common with the given text (for unknown names).
function similarConcepts(text, concepts, limit = 8) {
  const words = new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4));
  const scored = concepts.map(c => {
    const hay = `${(c.names || []).join(' ')} ${c.title} ${c.summary || ''}`.toLowerCase();
    let s = 0;
    for (const w of words) if (hay.includes(w)) s++;
    return [s, c];
  }).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map(([, c]) => c);
}

const indexLine = c => `  ${c.id}${M.isStub(c) ? ' [stub]' : ''}: ${c.title} — ${c.summary || ''}`;

// ── Interaction ───────────────────────────────────────────────────────────

let rl = null;
async function ask(question) {
  rl ??= createInterface({ input: process.stdin, output: process.stdout });
  return (await rl.question(question)).trim();
}
function closeInput() { rl?.close(); rl = null; }

// ── P0: which concept is meant ────────────────────────────────────────────

async function chooseTarget(name, hint, data, { yes, verbose }) {
  const concepts = data.concepts;
  const takenIds = new Set(concepts.map(c => c.id));
  for (;;) {
    const matches = M.lookupName(name, concepts);
    const similar = similarConcepts(`${name} ${hint || ''}`, concepts).filter(c => !matches.includes(c));
    console.log(`\n[P0] Choosing the meaning of "${name}"${hint ? ` (hint: ${hint})` : ''}...`);
    const raw = await callClaude(SYS_P0,
      `Name: "${name}"\nHint: ${hint || '(none)'}\n\n` +
      `Existing concepts with this exact name:\n${matches.map(indexLine).join('\n') || '  (none)'}\n\n` +
      `Similar existing concepts:\n${similar.map(indexLine).join('\n') || '  (none)'}`,
      { maxTokens: 1500 });
    const pick = parseJSON(raw);
    if (verbose) console.log(JSON.stringify(pick, null, 2));

    let existing = pick.existing_id ? concepts.find(c => c.id === pick.existing_id) : null;
    if (pick.existing_id && !existing) console.log(`  ⚠ The AI named "${pick.existing_id}", which does not exist; treating it as new.`);

    console.log(`\n  Generating ${pick.title}: ${pick.summary}`);
    if (matches.length > 1 || (matches.length === 1 && matches[0] !== existing)) {
      console.log(`\n  "${name}" matches ${matches.length} existing entr${matches.length === 1 ? 'y' : 'ies'}:`);
      for (const c of matches) console.log(`  ${indexLine(c)}`);
    }

    let target;
    if (existing && M.isFullConcept(existing)) {
      console.log(`\n  \`${existing.id}\` already exists as a full concept. Nothing to generate.`);
      console.log('  (Give another --hint if you meant something else; regenerating is: node delete.js, then --id.)');
      if (yes) return null;
    } else if (existing) {
      console.log(`  Upgrading existing stub \`${existing.id}\` (summary: ${existing.summary})`);
      target = { id: existing.id, title: pick.title || existing.title, summary: existing.summary, stub: existing };
    } else {
      const id = uniqueId(pick.proposed_id || pick.title, takenIds);
      if (matches.length && id === kebab(name)) console.log(`  ⚠ New ID "${id}" equals a homonym's name — check it.`);
      console.log(`  New concept with ID \`${id}\``);
      target = { id, title: pick.title, summary: pick.summary, stub: null };
    }

    if (yes && target) return target;
    const answer = await ask(target
      ? '\n  Enter = generate it, or type a new hint (q = quit): '
      : '\n  Type a new hint, or Enter / q to quit: ');
    if (answer.toLowerCase() === 'q' || (!target && !answer)) return null;
    if (!answer) return target;
    hint = answer;
  }
}

// ── Main pipeline ─────────────────────────────────────────────────────────

async function generate({ name, id, hint, topicId, yes, dryRun, verbose, replace = false }) {
  manualTag = id || kebab(name || 'run');
  const data = JSON.parse(await readFile(CONCEPTS_PATH, 'utf8'));
  data.topics ??= [];
  const concepts = data.concepts;
  const pool = M.indexConcepts(concepts);

  if (topicId && !data.topics.some(t => t.id === topicId))
    throw new Error(`topic "${topicId}" does not exist (create it with node topic.js create).`);

  // ── Target ─────────────────────────────────────────────────────────────
  let target;
  if (id) {
    const c = pool.get(id);
    if (!c) throw new Error(`--id "${id}" does not exist. --id only upgrades existing stubs.`);
    if (M.isFullConcept(c) && !replace)
      throw new Error(`"${id}" is already a full concept. --id only upgrades stubs (add --replace to regenerate it).`);
    target = { id: c.id, title: c.title, summary: c.summary, stub: c, replacing: M.isFullConcept(c) ? c : null };
    console.log(`\n${target.replacing ? 'Regenerating' : 'Upgrading stub'} \`${c.id}\`: ${c.title} — ${c.summary}`);
  } else {
    target = await chooseTarget(name, hint, data, { yes, verbose });
    if (!target) { closeInput(); console.log('Nothing generated.'); return; }
  }

  // ── P1: write ──────────────────────────────────────────────────────────
  console.log(`\n[P1] Writing ${target.title}...`);
  const others = concepts.filter(c => c.id !== target.id);
  const p1Raw = await callClaude(SYS_P1,
    `Existing concepts (id: title — summary). Use their IDs as keys when you mean exactly them:\n` +
    `${others.map(indexLine).join('\n') || '  (none)'}\n\n` +
    `Write the entry for:\n  id: ${target.id}\n  title: ${target.title}\n  summary: ${target.summary}` +
    (hint && !id ? `\n  hint from the owner: ${hint}` : ''),
    { thinking: true, maxTokens: 16000 });
  const w = parseJSON(p1Raw);
  if (verbose) { console.log('\n── P1 ──'); console.log(JSON.stringify(w, null, 2)); }

  const fields = fieldsOf(w);

  const keyWords = new Map();
  for (const [, t] of fields) collectKeys(t, keyWords);
  const meanings = w.keys ?? {};
  const warnings = [];
  for (const k of keyWords.keys()) if (!meanings[k]) warnings.push(`Key "${k}" is used but has no meaning in the key list`);
  for (const k of Object.keys(meanings)) if (!keyWords.has(k)) warnings.push(`Key "${k}" is listed but not used`);

  // ── P2: assign keys ────────────────────────────────────────────────────
  console.log(`[P2] Assigning ${keyWords.size} keys to concepts...`);
  const keyBlocks = [];
  for (const [key, words] of keyWords) {
    const cands = new Map();
    for (const word of [...words, key.replace(/-/g, ' ')])
      for (const c of M.lookupName(word, others)) cands.set(c.id, c);
    if (pool.has(key) && key !== target.id) cands.set(key, pool.get(key));
    if (!cands.size)
      for (const c of similarConcepts(`${[...words].join(' ')} ${meanings[key] || ''}`, others, 6)) cands.set(c.id, c);
    keyBlocks.push(`key: ${key}\n  meaning: ${meanings[key] || '(none given)'}\n  words: ${[...words].map(x => `"${x}"`).join(', ') || '(formula only)'}\n` +
      `  candidates:\n${[...cands.values()].map(c => '  ' + indexLine(c)).join('\n') || '    (none)'}`);
  }
  // Unmarked words that are names of existing concepts (deterministic scan).
  const self = { id: target.id, title: target.title, names: [...(target.stub?.names ?? []), ...(w.names ?? [])] };
  const scanPool = [...others, self];
  const unmarked = new Map();    // normalized word → { word, ids, contexts }
  for (const [field, t] of fields)
    for (const h of M.unlinkedNames(t, scanPool, [target.id])) {
      const k = M.normName(h.word);
      if (!unmarked.has(k)) unmarked.set(k, { word: h.word, ids: h.ids, contexts: [] });
      const ctx = markersToText(t.slice(Math.max(0, h.start - 60), h.end + 40), false).replace(/\s+/g, ' ');
      unmarked.get(k).contexts.push(`${field}: …${ctx}…`);
    }
  const unmarkedBlocks = [...unmarked.values()].map(u =>
    `word: "${u.word}"\n  occurs:\n${u.contexts.map(c => '    ' + c).join('\n')}\n` +
    `  concepts with this name:\n${u.ids.map(x => '  ' + indexLine(pool.get(x))).join('\n')}`);
  const fullText = fields.map(([f, t]) => `${f}: ${markersToText(t, false)}`).join('\n\n');

  const p2Raw = await callClaude(SYS_P2,
    `Entry: ${target.title} (${target.id})\nSummary: ${target.summary}\n\n` +
    `Main definition:\n${markersToText(w.def, false)}\n\nKeys:\n\n${keyBlocks.join('\n\n') || '(none)'}\n\n` +
    `Unmarked words:\n\n${unmarkedBlocks.join('\n\n') || '(none)'}\n\n` +
    `Full text (markers removed):\n${fullText}\n\n` +
    `Existing concepts (for "missing"):\n${others.map(indexLine).join('\n') || '  (none)'}`,
    { maxTokens: 8000 });
  const p2 = parseJSON(p2Raw);
  if (verbose) { console.log('\n── P2 ──'); console.log(JSON.stringify(p2, null, 2)); }

  const keyToId = new Map();
  const newStubs = [];
  const notes = [];            // shown to the owner before saving
  const takenIds = new Set(concepts.map(c => c.id));
  takenIds.add(target.id);
  // A new stub from P2 data; returns its id (or null without data).
  const addStub = (n, unclear, label) => {
    if (!n?.summary || !n?.inline) return null;
    // A stub created earlier in this run
    const dup = newStubs.find(s => s.id === kebab(n.id || n.title));
    if (dup) return dup.id;
    const homonyms = M.lookupName(n.title, concepts);
    const sid = uniqueId(n.id || n.title, takenIds);
    takenIds.add(sid);
    if (sid !== kebab(n.id || n.title)) notes.push(`ID "${kebab(n.id || n.title)}" was taken; new stub gets "${sid}"`);
    if (homonyms.length) notes.push(`Homonym: new stub ${sid} shares the name "${n.title}" with ${homonyms.map(c => c.id).join(', ')}`);
    if (unclear) notes.push(`Unclear: ${label} → new stub ${sid}: ${unclear}`);
    newStubs.push({
      id: sid,
      title: n.title,
      names: [...(n.names ?? []), n.title.toLowerCase()].filter((x, i, arr) =>
        arr.findIndex(y => M.normName(y) === M.normName(x)) === i),
      summary: n.summary,
      stub: true,
      inline: plainToHtml(n.inline),
      refs: [],
      page: { blocks: [], related: [] },
    });
    return sid;
  };
  for (const key of keyWords.keys()) {
    const a = p2.keys?.[key];
    if (!a) { warnings.push(`No assignment for key "${key}" — left unlinked`); keyToId.set(key, null); continue; }
    if (a.match && pool.has(a.match)) {
      keyToId.set(key, a.match);
      if (a.convention) notes.push(`Convention: "${key}" → ${a.match}: ${a.convention}`);
      if (a.unclear) notes.push(`Unclear: "${key}" → ${a.match}: ${a.unclear}`);
      continue;
    }
    if (a.match === target.id) { keyToId.set(key, target.id); continue; }
    if (a.match) warnings.push(`Key "${key}" matched unknown id "${a.match}" — treating as new`);
    const sid = addStub(a.new, a.unclear, `"${key}"`);
    if (!sid) warnings.push(`Key "${key}" has no new-stub data — left unlinked`);
    keyToId.set(key, sid);
  }

  // Unmarked names and missing terms: P2 confirms, the code marks every occurrence.
  const wordToId = new Map();    // normalized word → id
  for (const [k, u] of unmarked) {
    const a = p2.unmarked?.[u.word] ?? Object.entries(p2.unmarked ?? {}).find(([x]) => M.normName(x) === k)?.[1];
    if (!a) { warnings.push(`No decision for unmarked word "${u.word}" — left unlinked`); continue; }
    if (a.match && u.ids.includes(a.match)) wordToId.set(k, a.match);
    else if (a.match) warnings.push(`Unmarked word "${u.word}": "${a.match}" is not a concept with that name — left unlinked`);
  }
  for (const m of p2.missing ?? []) {
    const words = (m.words ?? []).filter(x => typeof x === 'string' && x.trim());
    if (!words.length) continue;
    let id = m.match && pool.has(m.match) && m.match !== target.id ? m.match : null;
    if (!id && m.new) id = addStub(m.new, m.unclear, `missing term "${words[0]}"`);
    if (!id) { warnings.push(`Missing term "${words[0]}" has no match or stub data — left unlinked`); continue; }
    notes.push(`Link added by the check: "${words.join('", "')}" → ${id}`);
    for (const x of words) wordToId.set(M.normName(x), id);
  }
  if (wordToId.size) {
    const extra = [...wordToId].map(([x, id]) => ({ id, names: [x] }));
    const marked = t => markUnlinked(t, [...scanPool, ...newStubs, ...extra], [target.id], wordToId);
    for (const f of ['inline', 'intuition', 'def', 'def_proof', 'equiv_proof']) if (w[f]) w[f] = marked(w[f]);
    if (w.equiv) w.equiv = w.equiv.map(marked);
    for (const id of new Set(wordToId.values())) keyToId.set(`chk-${id}`, id);
    fields.splice(0, fields.length, ...fieldsOf(w));
  }
  if (p2.summary_check && p2.summary_check.ok === false)
    notes.push(`Summary check FAILED: ${p2.summary_check.problem} (summary: ${target.summary})`);

  // ── P3: classify ───────────────────────────────────────────────────────
  const linkedIds = [...new Set([...keyToId.values()].filter(x => x && x !== target.id))];
  console.log(`[P3] Classifying ${linkedIds.length} linked concepts...`);
  const allConcepts = [...concepts, ...newStubs];
  const graph = new Map(allConcepts.map(c => [c.id, M.requiredIds(c)]));
  const reaches = (from, to, seen = new Set()) => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (graph.get(from) ?? []).some(x => reaches(x, to, seen));
  };
  const graphSummary = allConcepts.filter(c => M.requiredIds(c).length)
    .map(c => `  ${c.id} requires: ${M.requiredIds(c).join(', ')}`).join('\n') || '  (none)';
  let refs = [];
  if (linkedIds.length) {
    const defWithIds = markersToText(resolveMarkers(w.def, keyToId, target.id)
      .replace(/<span class="t" data-ref="([^"]+)">([\s\S]*?)<\/span>/g, '$2 {$1}'), true);
    const p3Raw = await callClaude(SYS_P3,
      `New concept: ${target.id}\n\nMain definition:\n${defWithIds}\n\n` +
      `Linked concepts:\n${linkedIds.map(x => `  ${x}: ${(pool.get(x) ?? newStubs.find(s => s.id === x)).title}`).join('\n')}\n\n` +
      `Existing required-dependency graph:\n${graphSummary}`,
      { maxTokens: 4000 });
    const p3 = parseJSON(p3Raw);
    if (verbose) { console.log('\n── P3 ──'); console.log(JSON.stringify(p3, null, 2)); }
    const types = new Map((p3.refs ?? []).map(r => [r.id, r.type]));
    let nReq = 0;
    for (const x of linkedIds) {
      let type = types.get(x) === 'required' ? 'required' : 'enriches';
      if (type === 'required' && reaches(x, target.id)) { warnings.push(`"${x}" would create a cycle — set to enriches`); type = 'enriches'; }
      if (type === 'required' && ++nReq > MAX_REQUIRED) { warnings.push(`More than ${MAX_REQUIRED} required — "${x}" set to enriches`); type = 'enriches'; }
      refs.push({ id: x, type });
    }
    refs.sort((a, b) => (a.type === 'required' ? 0 : 1) - (b.type === 'required' ? 0 : 1));
  }

  // ── P4: assemble ───────────────────────────────────────────────────────
  const html = t => resolveMarkers(plainToHtml(t), keyToId, target.id);
  const blocks = [];
  if (w.intuition) blocks.push({ type: 'intuition', label: 'Intuition', body: html(w.intuition) });
  if (w.def) {
    const b = { type: 'def', label: 'Definition', body: html(w.def) };
    if (w.def_proof) { b.proof = html(w.def_proof); if (w.def_proof_sketch) b.proof_sketch = true; }
    blocks.push(b);
  }
  if (w.equiv?.length) {
    const b = { type: 'equiv', label: 'Equivalent definitions', items: w.equiv.map(html) };
    if (w.equiv_proof) { b.proof = html(w.equiv_proof); if (w.equiv_proof_sketch) b.proof_sketch = true; }
    else warnings.push('Equivalent definitions have no proof');
    blocks.push(b);
  }
  if (!w.def) throw new Error('The writer returned no definition.');

  const names = [];
  for (const n of [...(target.stub?.names ?? []), ...(w.names ?? []), target.title.toLowerCase()])
    if (n?.trim() && !names.some(x => M.normName(x) === M.normName(n))) names.push(n.trim());
  const concept = {
    id: target.id,
    title: target.title,
    names,
    summary: target.summary,
    inline: html(w.inline || markersToText(w.def, false)),
    refs,
    page: { blocks, related: [] },
    generated: new Date().toISOString().slice(0, 10),
  };

  // ── Checks ─────────────────────────────────────────────────────────────
  warnings.push(...findForgottenMarkers(fields, keyWords, names));
  for (const [f, sketch] of [['def_proof', w.def_proof_sketch], ['equiv_proof', w.equiv_proof_sketch]]) {
    const n = countWords(w[f]);
    if (w[f] && !sketch && n > PROOF_WORD_LIMIT) warnings.push(`${f} has ~${n} words (limit ${PROOF_WORD_LIMIT}) but is not marked as a sketch`);
  }
  const after = [...concepts.filter(c => c.id !== concept.id), concept, ...newStubs];
  const afterIds = new Set(after.map(c => c.id));
  for (const h of M.allHtmlStrings(concept))
    for (const x of M.extractLinkIds(h)) if (!afterIds.has(x)) warnings.push(`Link to missing concept "${x}"`);
  for (const [a, b] of M.findRequiredCycles(after)) warnings.push(`Cycle: ${a} ↔ ${b}`);

  // ── Review ─────────────────────────────────────────────────────────────
  console.log(`\n${target.replacing ? 'Regenerated' : target.stub ? 'Upgrade' : 'New'}: ${concept.title} (${concept.id}) — ${concept.summary}`);
  console.log(`  links: ${linkedIds.length} (${refs.filter(r => r.type === 'required').map(r => r.id).join(', ') || 'none'} required)`);
  if (newStubs.length) {
    console.log(`\n  New stubs (${newStubs.length}) — check the summaries:`);
    for (const s of newStubs) console.log(`    + ${s.id}: ${s.title} — ${s.summary}`);
  }
  if (notes.length) { console.log('\n  Please check:'); notes.forEach(n => console.log(`    ! ${n}`)); }
  if (warnings.length) { console.log('\n  Warnings:'); warnings.forEach(x => console.log(`    ⚠ ${x}`)); }
  if (topicId) console.log(`\n  Will be added to topic ${topicId}.`);
  else if (![...data.topics].some(t => M.topicConcepts(t, M.indexConcepts(after)).has(concept.id)))
    console.log('\n  ⚠ No --topic given: the concept will be in no topic (add it later with node topic.js add).');

  if (dryRun) {
    closeInput();
    if (verbose) console.log(JSON.stringify({ concept, newStubs }, null, 2));
    console.log('\n[dry-run] Not writing to concepts.json.');
    return;
  }
  if (!yes) {
    const answer = await ask('\n  Save? [Y/n] ');
    if (/^n/i.test(answer)) { closeInput(); console.log('Not saved.'); return; }
  }
  closeInput();

  // ── Write ──────────────────────────────────────────────────────────────
  const idx = concepts.findIndex(c => c.id === concept.id);
  if (idx >= 0) concepts[idx] = concept; else concepts.push(concept);
  concepts.push(...newStubs);
  // Regenerating: stubs only the old version linked to are no longer needed
  // (same cleanup rule as delete.js).
  const dropped = [];
  if (target.replacing)
    for (const old of M.outgoingIds(target.replacing)) {
      const c = concepts.find(x => x.id === old);
      if (c && M.isStub(c) && !concepts.some(x => x.id !== old && M.outgoingIds(x).has(old))) {
        concepts.splice(concepts.indexOf(c), 1);
        for (const t of data.topics) t.concepts = t.concepts.filter(x => x !== old);
        dropped.push(old);
      }
    }
  if (dropped.length) console.log(`  - Deleted stubs no longer linked: ${dropped.join(', ')}`);
  if (topicId) {
    const t = data.topics.find(t => t.id === topicId);
    if (!t.concepts.includes(concept.id)) t.concepts.push(concept.id);
  }
  await writeFile(CONCEPTS_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  console.log(`\nSaved ${concept.id}${newStubs.length ? ` and ${newStubs.length} new stub${newStubs.length > 1 ? 's' : ''}` : ''}. Run node validate.js to check the whole file.`);
}

// ── CLI ───────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { yes: false, dryRun: false, verbose: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') o.yes = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--hint') o.hint = argv[++i];
    else if (a === '--topic') o.topicId = argv[++i];
    else if (a === '--id') o.id = argv[++i];
    else if (a === '--replace') o.replace = true;
    else if (a === '--manual') o.manual = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else rest.push(a);
  }
  o.name = rest.join(' ').trim() || undefined;
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`Error: ${e.message}`); process.exit(1); }
  if ((!opts.name && !opts.id) || (opts.name && opts.id)) {
    console.error('Usage:\n  node generate.js "<name>" [--hint "<text>"] [--topic <id>] [--yes] [--dry-run] [--verbose]\n' +
      '  node generate.js --id <stub-id> [--topic <id>] [--yes] [--dry-run] [--verbose]\n' +
      '  node generate.js --id <concept-id> --replace   (regenerate a full concept, same ID)\n' +
      '  --manual <dir>: no API; write each AI request to <dir> and read the answers from there');
    process.exit(1);
  }
  if (opts.manual) useManualMode(opts.manual);
  generate(opts).catch(err => {
    closeInput();
    if (err instanceof ManualPending) { console.log(`\n${err.message}`); process.exit(2); }
    console.error('Error:', err.message); process.exit(1);
  });
}

export { generate };
