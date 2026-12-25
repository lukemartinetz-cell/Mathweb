# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A static mathematics learning app (first content: commutative algebra) deployed on GitHub Pages (`lukemartinetz-cell/Mathweb`, main branch). No build step — edited files go live after `git push`. The entire data layer is `concepts.json`.

## Common commands

```powershell
# Generate a concept (requires ANTHROPIC_API_KEY)
$env:ANTHROPIC_API_KEY = "sk-ant-..."
node generate.js "normal" --hint "group theory" --topic commutative-algebra
node generate.js --id quotient-ring          # upgrade an existing stub
node generate.js --id ideal --replace       # regenerate a full concept, same ID
node regenerate.js --count 5                 # work through regenerate-list.txt (skips done ones)
node regenerate.js --status
#   --yes (skip confirmations)  --dry-run (write nothing)  --verbose (print every phase)
#   --manual <dir> (no API: write each AI request to <dir>, read answers from <dir>/<...>.response.json)

# Topics (never delete concepts)
node topic.js create commutative-algebra "Commutative Algebra"
node topic.js add commutative-algebra prime-ideal
node topic.js remove commutative-algebra prime-ideal
node topic.js list [commutative-algebra]

# Remove a concept from the whole system
node delete.js [--dry-run] concept-id

# Check the whole file (--links: also list words that could be missing links)
node validate.js [--links]
```

There are no tests, no linter, and no build process.

`old-site/` is an unchanged copy of the site as it was live before the new structure (main at 1b3f156). Never edit it; the scripts ignore it.

## Design

`DESIGN.md` holds the design and the reasons behind it (sections 1–9) and the decisions taken while building (section 10). Sections 2–7 are built; lecture scripts and the ideas in section 9 are not. Read it before changing the data format, linking or page contents, and record new decisions there.

## Architecture

### Data
`concepts.json` is the single source of truth: `{ "concepts": [...], "topics": [...] }`.

Concept fields: `id` (permanent, never renamed), `title`, `names[]` (every word form; replaces the old alias entries — there are no `alias_of` entries any more), `summary` (one plain-text line saying what the concept is, including its convention, e.g. "ring … with 1"), `stub` (only on stubs), `inline` (HTML shown when the term is clicked elsewhere), `refs[]`, `page.blocks[]`, `page.related[]`, `generated` (date).

- **Full concept**: blocks in this order — `intuition` (one sentence), `def` (main definition, optional `proof`), `equiv` (`items[]`, optional `proof`). A `proof` with `proof_sketch: true` is labelled "Proof sketch". No motivation, examples or propositions.
- **Stub**: `stub: true`, empty blocks and `refs[]`, `inline` without links. Exists so links have something to expand to. Named theorems are stubs for now.

Topics: `{ id, title, concepts: [ids] }` — only the hand-picked full concepts. What a topic shows is computed: the list plus all `required` prerequisites, all the way down (`topicConcepts` in `shared.js`). Topics are display-only and never influence generation.

### Links
- **`refs[]`** — dependency graph. Only `type: "required"` creates edges in the graphs, the quiz and topics. `required` comes only from the main definition.
- **Links in HTML** — `<span class="t" data-ref="id">word</span>` for words and whole formulas; `\lnk{id}{...}` inside `\( \)` for part of a formula. `Mathweb.extractLinkIds` finds both.

The two systems are separate; the scripts scan both.

### Shared code
`shared.js` is a plain script (no import/export) used by the pages (`<script src="shared.js">` → `window.Mathweb`) and the scripts (`import './shared.js'` → `globalThis.Mathweb`): `isFullConcept`, `topicConcepts`, `sortByPrerequisites`, `extractLinkIds`, `outgoingIds`, `findRequiredCycles`, `lookupName`, `unlinkedNames`. Put logic the site and scripts must agree on here.

### Views
All views are self-contained HTML files; only `shared.js` is shared (so far loaded by `graph.html`):
- `index.html` — redirects to `tree.html`.
- `tree.html` — D3 radial tree centred on the selected concept; right panel = concept content.
- `graph.html` — D3 force-directed graph with a topic selector (first option "All concepts" = every concept and stub; selection in `?topic=` and `localStorage('topic')`). Topology-aware layout: `computeDepths` (Kahn + longest path) assigns depth bands for `forceY`; isolated nodes get `forceY` strength 0; link strength `min(0.5, 1/min(deg))`, distance grows with `sqrt(max(deg))`, charge scales with degree.
- `learn-visual.html` — three-phase quiz (select target → quiz prerequisites → reading list) with a live D3 graph.

`renderBlock`, `processRefs`, `processMathRefs`, `handleRefClick`, `typeset` and `toggleProof` are duplicated in `tree.html` and `learn-visual.html` — edit both. Formula links need the MathJax macro `lnk: ['\\class{t mjx-ref-#1}{#2}', 2]`; `processMathRefs` runs after typesetting (and after MathJax startup) and gives those elements a `data-ref`.

All views support dark mode: `.dm` on `<html>`, toggled by `toggleTheme()`, persisted in `localStorage('theme')`, initial value from `prefers-color-scheme`. When adding UI elements, add `html.dm` rules in every view.

### generate.js pipeline
1. **P0** (by name only) — exact `names` lookup (case-insensitive), then the AI picks one meaning and states it ("Generating Normal subgroup: …", upgrading stub / already full / new ID). The owner confirms with Enter or types a new hint. `--id` skips this; it only accepts existing stubs.
2. **P1** (`claude-opus-4-8`, adaptive thinking) — the writer produces names, inline, intuition, def (+proof), equiv (+proof), and marks links itself: `[[shown text|key]]` in prose, `\lnk{key}{…}` in formulas, every occurrence, proofs included. It lists each key's meaning once. Keys are labels for this text only.
3. **P2** — one check for all keys: each key gets candidates from the name lookup (or similar concepts if none) and is matched to an existing ID or becomes a new stub (homonyms get a qualified ID; the code guarantees uniqueness). Convention-only differences count as a match and are shown. The same call confirms unmarked words that are names of existing concepts (found by `unlinkedNames` in `shared.js`; homonyms stay unlinked), names missing terms (they become stubs) and checks the definition against the `summary`; the code then marks every confirmed occurrence.
4. **P3** — classifies each linked ID as `required`/`enriches`; the code enforces no cycles and at most 10 required.
5. **P4** — deterministic: `plainToHtml` (`\emph`, `\textbf`, newlines outside math), `resolveMarkers` (markers → spans / `\lnk{id}`; self-links dropped).
6. **Checks and review** — forgotten markers, unused/unknown keys, proof length (~250 words unless marked as sketch), missing links, cycles. New stubs with their summaries, unclear keys and convention notes are shown; the owner confirms before saving. `--topic` adds the concept to a topic; without it a warning is printed.

### delete.js
Collect outgoing IDs → if X is linked from elsewhere, demote to stub (keeps `id`, `title`, `names`, `summary`; links stripped from `inline`), else delete → cascade-delete stubs X linked to that are now unlinked (depth 1; full concepts never cascade) → remove X (and deleted stubs) from every topic list. Topic membership never counts as a link.

### validate.js
Errors: missing link targets (all HTML incl. proofs and `\lnk`), unknown `refs[]`/`related[]` IDs, missing `title`/`names`/`summary`/`inline`, old alias entries, duplicate IDs, cycles in `required`, topic lists with missing IDs or stubs. Warnings: names shared by several concepts, stubs with links, proofs over ~250 words not marked as sketch. Info: full concepts in no topic; with `--links` also words that are names of other concepts but not links.

### Invariant
The file should always be in a state that `generate.js` could have produced. Stubs always have a real `inline` and `summary` — the placeholder `"(Not yet defined.)"` must never appear.
