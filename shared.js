// shared.js — logic shared by the website and the Node scripts.
//
// Plain script with no import/export, so it works both ways:
//   browser: <script src="shared.js"></script>  →  window.Mathweb
//   Node:    import './shared.js';              →  globalThis.Mathweb
//
// Keep this file free of DOM and Node APIs.

(function (root) {
  'use strict';

  // A concept with content. Stubs have `stub: true` and no blocks.
  function isFullConcept(c) {
    return !!(c && !c.stub && c.page && Array.isArray(c.page.blocks) && c.page.blocks.length > 0);
  }

  function isStub(c) {
    return !!c && !isFullConcept(c);
  }

  // Map id → concept.
  function indexConcepts(concepts) {
    const m = new Map();
    for (const c of concepts || []) m.set(c.id, c);
    return m;
  }

  // Every HTML string of a concept that can contain links.
  function allHtmlStrings(c) {
    const out = [c.inline];
    for (const b of (c.page && c.page.blocks) || []) {
      if (b.body) out.push(b.body);
      if (b.proof) out.push(b.proof);
      for (const s of b.steps || []) out.push(s);
      for (const item of b.items || []) out.push(item);
    }
    return out.filter(Boolean);
  }

  // IDs linked from an HTML string: <span class="t" data-ref="id"> for words and
  // whole formulas, \lnk{id}{...} for a part of a formula.
  function extractLinkIds(html) {
    const ids = [];
    const re = /data-ref="([^"]+)"|\\lnk\{([^}]+)\}/g;
    let m;
    while ((m = re.exec(html || '')) !== null) ids.push(m[1] || m[2]);
    return ids;
  }

  // All IDs a concept points to: refs[] plus every link in its text.
  function outgoingIds(c) {
    const ids = new Set();
    for (const r of c.refs || []) ids.add(r.id);
    for (const html of allHtmlStrings(c))
      for (const id of extractLinkIds(html)) ids.add(id);
    return ids;
  }

  function requiredIds(c) {
    return (c.refs || []).filter(r => r.type === 'required').map(r => r.id);
  }

  // What a topic shows (DESIGN.md section 3): the hand-made list plus all
  // `required` prerequisites, all the way down. Returns Map id → reason.
  // `pool` is a Map id → concept (see indexConcepts).
  function topicConcepts(topic, pool) {
    const shown = new Map();
    const queue = [...(topic.concepts || [])];
    queue.forEach(id => shown.set(id, 'in list'));
    while (queue.length) {
      const c = pool.get(queue.shift());
      for (const r of (c && c.refs) || [])
        if (r.type === 'required' && !shown.has(r.id)) {
          shown.set(r.id, 'needed by ' + c.id);
          queue.push(r.id);
        }
    }
    return shown;
  }

  // Sort ids so that a prerequisite always comes before what needs it.
  // Ties are broken by title. Concepts in a cycle are appended at the end.
  function sortByPrerequisites(ids, pool) {
    const set = new Set(ids);
    const indeg = new Map(), next = new Map();
    for (const id of set) { indeg.set(id, 0); next.set(id, []); }
    for (const id of set)
      for (const dep of requiredIds(pool.get(id) || {}))
        if (set.has(dep) && dep !== id) { indeg.set(id, indeg.get(id) + 1); next.get(dep).push(id); }
    const title = id => ((pool.get(id) || {}).title || id).toLowerCase();
    const ready = [...set].filter(id => indeg.get(id) === 0).sort((a, b) => title(a).localeCompare(title(b)));
    const out = [];
    while (ready.length) {
      const id = ready.shift();
      out.push(id);
      for (const n of next.get(id)) {
        indeg.set(n, indeg.get(n) - 1);
        if (indeg.get(n) === 0) {
          ready.push(n);
          ready.sort((a, b) => title(a).localeCompare(title(b)));
        }
      }
    }
    for (const id of set) if (!out.includes(id)) out.push(id);
    return out;
  }

  // Pairs [a, b] where a requires b and b (transitively) requires a.
  function findRequiredCycles(concepts) {
    const g = new Map();
    for (const c of concepts) g.set(c.id, requiredIds(c));
    const reaches = (from, to) => {
      const seen = new Set(), stack = [from];
      while (stack.length) {
        const x = stack.pop();
        if (x === to) return true;
        if (seen.has(x)) continue;
        seen.add(x);
        for (const y of g.get(x) || []) stack.push(y);
      }
      return false;
    };
    const cycles = [];
    for (const [id, deps] of g)
      for (const dep of deps)
        if (reaches(dep, id)) cycles.push([id, dep]);
    return cycles;
  }

  // Normalise a name for exact lookup: lower case, single spaces.
  function normName(s) {
    return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // Concepts whose `names` (or title) contain `name` exactly, ignoring capitals.
  function lookupName(name, concepts) {
    const n = normName(name);
    return (concepts || []).filter(c =>
      (c.names || []).some(x => normName(x) === n) || normName(c.title) === n);
  }

  // Occurrences of known names that are not links. Works on stored HTML and on
  // writer text with [[word|key]] markers. Skipped: formulas, existing links and
  // markers, HTML tags, and the names of the concepts in `excludeIds` (the entry
  // itself). Longest names win; each hit is { start, end, word, ids }.
  function unlinkedNames(text, concepts, excludeIds) {
    const exclude = new Set(excludeIds || []);
    text = String(text || '');
    // Mask regions that must not be searched, keeping positions.
    const masked = text.replace(
      /<span class="t"[^>]*>[\s\S]*?<\/span>|\[\[[^\]]*\]\]|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|<[^>]+>/g,
      m => ' '.repeat(m.length));
    const byName = new Map();   // normalized name → ids
    const own = [];
    for (const c of concepts || [])
      for (const n of [...(c.names || []), c.title]) {
        const k = normName(n);
        if (!k) continue;
        if (exclude.has(c.id)) { own.push(k); continue; }
        if (!byName.has(k)) byName.set(k, new Set());
        byName.get(k).add(c.id);
      }
    const names = [...new Set([...byName.keys(), ...own])].sort((a, b) => b.length - a.length);
    const taken = [];           // [start, end)
    const hits = [];
    const lower = masked.toLowerCase();
    for (const n of names) {
      const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
      const re = new RegExp('(?<![\\p{L}\\p{N}_-])' + esc + '(?![\\p{L}\\p{N}_-])', 'gu');
      let m;
      while ((m = re.exec(lower)) !== null) {
        const s = m.index, e = s + m[0].length;
        if (taken.some(([a, b]) => a < e && s < b)) continue;
        taken.push([s, e]);
        if (byName.has(n) && !own.includes(n))
          hits.push({ start: s, end: e, word: text.slice(s, e), ids: [...byName.get(n)] });
      }
    }
    return hits.sort((a, b) => a.start - b.start);
  }

  root.Mathweb = {
    isFullConcept, isStub, indexConcepts, allHtmlStrings, extractLinkIds,
    outgoingIds, requiredIds, topicConcepts, sortByPrerequisites,
    findRequiredCycles, normName, lookupName, unlinkedNames,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
