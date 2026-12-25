# DESIGN.md

The planned design of Mathweb and the reasons behind it. `CLAUDE.md` describes how the project works **today**; this file describes where it is going. When part of this design is built, the description of how it works moves into `CLAUDE.md`, and this file keeps the reasoning.

Status: **sections 2–7 are built** (branch `claude/project-thread-mixni3`, not yet live). Lecture scripts, the server idea and section 9 are not built. Decisions taken while building are in section 10.

---

## 1. Goal

Mathweb helps people **understand mathematical concepts**: each concept explained clearly, with every term it uses one click away.

- **Field-neutral.** No area of mathematics is the project's identity. Commutative algebra is only the first content.
- **Static.** The site is plain files on GitHub Pages. Visitors can click around but cannot trigger AI generation, so they cannot use up API tokens. All generation happens offline, run by the owner.
- **English only.**
- **Simple and deterministic first.** The basic structure should be as simple and as deterministic as possible, so that large amounts of content can be generated without the risk that something is fundamentally wrong and everything has to be generated again. The long-term aim is a structure in which all of mathematics can be stored; the first goal is improving lecture scripts, where each term has exactly one definition.

### Long-term direction

A system lecturers work with: lecture material goes in, and an interactive script comes out.

- The script stays **close to the lecture**: the lecturer's text, numbering and exact definitions are kept.
- Every defined term in the script is **clickable** and unfolds its definition inline.
- Alongside the script there is a **concept graph** of the lecture's definitions (and possibly theorems).
- Explanations (intuition, examples) are **added around** the lecturer's text, clearly marked as added, never replacing it.
- Terms the lecture assumes from earlier courses link into the **shared public pool**, so every course that is added makes the public pool bigger.

Sketch of the import pipeline (a new tool, e.g. `import-script.js`, separate from `generate.js`):

1. Read the material (LaTeX source preferred, PDF possible).
2. Extract the structure: sections, definitions, theorems, proofs, examples, with original numbering.
3. Build the graph: each definition/theorem becomes a node, linked to the terms it uses.
4. Mark every use of a defined term in the text as clickable.
5. Add explanations, marked as added.
6. Link assumed terms to the public pool.
7. Check automatically that definitions match the source word for word.

Resolving terms is easier here than in free generation: a script defines each term itself, usually before it is used.

The short-term topic system (below) is the foundation for this: a topic is a list of concepts, and a lecture script is such a list plus the lecturer's text.

---

## 2. Data format

Everything stays in **one file**, `concepts.json`:

```json
{
  "concepts": [
    {
      "id": "ring-homomorphism",
      "title": "Ring homomorphism",
      "names": ["ring homomorphism", "ring homomorphisms", "ring map"],
      "summary": "A map between rings that preserves addition, multiplication and 1.",
      "inline": "...",
      "refs": [{ "id": "ring", "type": "required" }],
      "page": { "blocks": [ ... ], "related": [ ... ] },
      "generated": "2026-11-22"
    }
  ],
  "topics": [
    {
      "id": "commutative-algebra",
      "title": "Commutative Algebra",
      "concepts": ["prime-ideal", "maximal-ideal", "localization-of-rings"]
    }
  ]
}
```

### Concepts

- **Every concept exists exactly once** and is generated once, however many topics show it.
- **`id`** is permanent and **never changes**. URLs, links and learners' saved progress depend on it. When two different concepts share a name, the newer one gets a qualified ID (e.g. `normal-subgroup`, `normal-vector`). Existing IDs are never renamed.
- **`names`** lists every word form that refers to this concept. It **replaces alias entries**: there are no separate alias objects any more. A name may belong to more than one concept (homonyms); that is allowed and is handled when linking (section 5).
- **`summary`** is one line saying what the concept is. It is used to tell apart concepts with the same name and to spot duplicates. Stubs have one too.
- **Content is topic-neutral.** A concept's text must not assume a particular course ("as we saw in this lecture"), because the same concept appears in several topics.
- Full concepts and stubs keep their current meaning. A stub is a concept with no content yet (`stub: true`).

### Topics

- A topic stores **only the concepts added to it by hand** (`concepts`).
- **Only full concepts can be added by hand.** Stubs are never in a topic list; they appear only when a listed concept requires them (section 3).
- **Topics are display-only.** They choose which concepts are shown together and never influence how a concept is generated or what it says. Topics can be rearranged freely without changing any concept.
- The list has **no meaningful order** for now. Order only matters later, for lecture scripts.

---

## 3. What a topic shows

**Store only what was chosen by hand; compute everything else.**

A topic shows:

1. every concept in its hand-made list, and
2. all their **`required`** prerequisites, **all the way down**, including stubs.

Only `required` links count. `enriches` links and clickable words (`data-ref`) do not pull concepts into a topic. Clickable words still unfold inline as before; they just don't add nodes to the topic's graph.

Because prerequisites are computed, never stored, **removing a concept always undoes adding it**: prerequisites that only it brought in disappear again.

Example: list `[prime-ideal]` shows `prime-ideal`, then `ideal` (needed by prime-ideal), `commutative-ring` (needed by ideal), `ring`, and so on.

### Computing it

One function, in **one shared file** used by both the website and the scripts, so they always agree:

```js
function topicConcepts(topic, pool) {
  const shown = new Map();                 // id → why it is shown
  const queue = [...topic.concepts];
  topic.concepts.forEach(id => shown.set(id, 'in list'));
  while (queue.length) {
    const c = pool.get(queue.shift());
    for (const r of c?.refs ?? [])
      if (r.type === 'required' && !shown.has(r.id)) {
        shown.set(r.id, `needed by ${c.id}`);
        queue.push(r.id);
      }
  }
  return shown;
}
```

Skipping concepts already in `shown` means a cycle in the prerequisites (A requires B, B requires A) cannot make it run forever. Cycles should not exist anyway: `generate.js` prevents them, and `validate.js` reports them.

### Consequences (accepted)

- Basic concepts (e.g. "set", "function") will appear in many topics. That is correct.
- Removing a concept from the list does not hide it if another listed concept requires it. `topic.js remove` says so.
- Topics can change without being edited: regenerating a concept with different prerequisites, or demoting it to a stub, changes every topic that shows it. `topic.js list` makes this visible.
- Lists on topic pages are sorted automatically: a prerequisite always comes before what needs it.

### "All concepts"

`graph.html` gets a topic selector. Its first option, **"All concepts"**, shows every concept and stub exactly as the graph does today. Choosing a topic shows only that topic.

---

## 4. Commands

All topic membership is **manual**. Nothing is added to a topic list automatically.

### `topic.js` (new)

Manages topic lists. **Never deletes concepts.**

```bash
node topic.js create commutative-algebra "Commutative Algebra"
node topic.js add commutative-algebra prime-ideal
node topic.js remove commutative-algebra prime-ideal
node topic.js list commutative-algebra
```

- `add` refuses stubs and IDs that do not exist.
- `remove` reports when the concept is still shown because another listed concept requires it, and when a concept ends up in no topic at all.
- `list` shows both the hand-made list and the computed prerequisites, each with the reason it is shown.

### `generate.js`

There are two ways to start a generation:

```bash
node generate.js "normal" --hint "group theory, subgroup invariant under conjugation"
node generate.js --id quotient-ring
```

**By name** (with an optional hint):

1. **Look up the name** in the `names` of all existing concepts and stubs. The match must be exact (ignoring capitals), not "the title contains the word" as in the current code, which can match the wrong stub (typing "ring" can hit "quotient ring").
2. **The AI picks one meaning** and states it in one line, e.g. *"Generating Normal subgroup: a subgroup invariant under conjugation."* It uses the hint if one is given. If the lookup found an existing concept or stub with that meaning, it says so: *"Upgrading existing stub `normal-subgroup`"* or *"`normal-subgroup` already exists as a full concept"*.
3. **If the name matches several existing concepts or stubs**, all of them are listed with their summaries.
4. **The owner confirms** (Enter), or gives another `--hint` and the AI tries again. Nothing is generated or saved before this confirmation, because a wrong guess would create a permanent ID.
5. Only then does the full generation run.

`--yes` skips the confirmation when the owner is sure.

**By ID** (`--id <stub-id>`): upgrades exactly that stub. No lookup, no guessing and no confirmation are needed: the ID is exact, and the stub's `summary` already says what it means. Every link to the stub keeps working because the ID stays the same. `--id` only accepts existing stubs; it refuses IDs that do not exist or are already full concepts.

**The hint** is free text: a field, a description, a textbook, anything that pins down the meaning. It is used once, for this generation only, and is not stored. What is stored is the result: the concept's `summary` records permanently what was generated.

**No fixed field.** The system prompt no longer says "algebra learning app"; it says "mathematics learning app". The context comes from the hint, from the stub's summary when upgrading, and from the concepts the new one links to.

Other changes:

- Optional flag `--topic <id>`: adds the new concept to that topic's list. Still manual, since the topic is chosen each time. Without it, the concept goes into no topic and a warning is printed. The topic does not influence the generated content.
- Writes `names` and `summary` for every new concept and stub.
- Links terms inside the text as described in section 5.

### `delete.js`

Stays the **global** "remove this concept from the system" command, working as before. Removing a concept from one topic is `topic.js remove`.

| Step | Behaviour |
|---|---|
| 1. Collect what X links to | `refs[]` + `data-ref` spans (unchanged) |
| 2. Is X linked from elsewhere? | Checks all concepts (unchanged). Topic membership does not count as a link. |
| 3a. Linked → demote to stub | As before, but also keeps `names` and `summary` |
| 3b. Not linked → delete | As before. Aliases are part of `names`, so they go with X. |
| 4. Cascade | Deletes stubs X linked to that are now unlinked (unchanged). Full concepts are never cascade-deleted. |
| 5. Topics (new) | Removes X from every topic list and prints which ones |

The alias special cases disappear because aliases are no longer separate entries.

### `validate.js`

Adds checks for:

- every concept in a topic list exists;
- names that belong to more than one concept (listed for review);
- concepts that are in no topic (information only);
- cycles in the `required` links.

---

## 5. Linking terms when generating

The website only ever uses IDs. Choosing the right ID for a term happens **once, at generation time**, and is stored in the `data-ref` span and in `refs[]`.

### Which terms become clickable

- **The writer decides.** The AI that writes the text marks the terms itself while writing. There is no separate detection step afterwards (today's P2), because the writer knows what it meant and a second AI would have to guess again.
- **Every occurrence** of a term is clickable, not only the first one.
- **Proofs included.** Terms in proofs are marked like everywhere else.
- **Formulas too, including parts of formulas.** In \(R/\mathfrak{m}\) the whole expression or only \(\mathfrak{m}\) can be a link. MathJax can make parts of a formula clickable.
- **Variables** (\(R\), \(\mathfrak{m}\), \(K\)) are linked as today, to the concept they are an instance of (\(R\) → commutative ring). This may change when lecture scripts can link to the place where a variable is introduced.
- **Formulas can create new stubs**, exactly like words. (Today a formula can only link to a concept that already exists.)

### How the writer marks terms

Each marker has two parts: **the text the reader sees** and a **key**. Formulas use the same keys.

```
Every [[normal|normal-subgroup]] subgroup gives a quotient group ...
... the [[normal|normal-vector]] vector to the surface ...
\( \lnk{quotient-ring}{R/\mathfrak{m}} \) is a field
```

At the end of the text, the writer lists the **meaning of each key once**:

```
normal-subgroup:  subgroup invariant under conjugation by all group elements
normal-vector:    vector perpendicular to the tangent plane of a surface
quotient-ring:    the ring R/I of cosets of an ideal I
```

- Keys are **labels for this one text only**, not final IDs. The writer can choose them freely, also for concepts that do not exist yet.
- The same word with different meanings gets **different keys**, so "normal" can mean two things in one text.
- The same key at several places means the same concept, so all those occurrences get the same ID.
- A key that happens to equal an existing ID is **not trusted blindly**; it is checked through its meaning like any other key.

### How keys are assigned to concepts

For each key:

1. **Plain lookup** (no AI) of every concept whose `names` contain the marked word, ignoring capitals.
2. **One AI check per generated concept**, covering all its keys at once: for each key it sees the meaning from the list and the candidates' one-line summaries, and answers "this one" or "new concept".
   - If the name lookup found nothing, the check also gets the summaries of similar concepts, to catch the same concept under a different name ("ring map" vs. "ring homomorphism").
3. **Unclear cases are shown to the owner** before anything is saved.

Topics play no part in this: they are display-only (section 2).

Results:

- **Match** → link to the existing ID.
- **New concept, name already taken** (homonym) → new stub with a qualified ID.
- **New concept, name free** → new stub with that name and the key's meaning as its summary.

Only the small index (`id`, `names`, `summary`) is needed for this, never the full content of other concepts.

### Checks

- **Forgotten markers:** if a marked term also appears somewhere in the text without a marker, it is reported.
- **Known weak point:** if the writer uses the same key for two different meanings by mistake, the code cannot notice it on its own. The check against summaries makes it less likely.

### Adjectives

Properties are **separate entries, one per noun**: `commutative-ring` ("a ring is called commutative if ..."), `noetherian-ring`, `prime-ideal`. The same adjective used for different nouns (finitely generated module / ideal / algebra) gets one entry per noun.

In the text, **adjective and noun are marked separately**, so each word opens what it means:

```
Let R be a [[commutative|commutative-ring]] [[Noetherian|noetherian-ring]] [[ring|ring]] [[with one|ring]].
```

A property entry requires its noun (`commutative-ring` requires `ring`). There is **no special field** marking a concept as an adjective; see section 9 for why and for ideas for later.

- **Properties that are part of the convention** get no entry. "Ring" always means a ring with 1 (section 6), so "with one" links to `ring`.
- **Negations** (non-commutative, infinite) link to the positive concept (`commutative-ring`).
- **A missing noun** ("let R be Noetherian") is fine: the key and its meaning decide whether a Noetherian ring or a Noetherian module is meant.
- **Relations** like "coprime ideals" or "normal subgroup (in G)" are treated like other properties.

---

## 6. What a concept page contains

### Two layers

- **The concept pool is an exact dictionary.** Every entry should be precise, and a reader should be able to understand it or trace it back to another page.
- **Teaching happens in lecture scripts later.** Motivation, examples, proofs of results and the order of a course come from the lecturer's material, where each step builds on what came before.

### Contents of a definition entry

1. **A one-sentence intuition**, in plain words. Informal, makes no formal claim.
2. **The definition.** One main definition. If the definition contains a claim (e.g. "the nilradical is *the ideal* of nilpotent elements", or that an operation is well-defined), the claim stays and its **proof is shown**.
3. **Equivalent definitions**, each **with the proof of equivalence**.

Removed compared with today: **motivation** ("why"), **examples** ("cases") and **propositions** ("prop"). They contain claims or hints that cannot be traced back to other pages, they are where most errors can hide, and they cost the most to generate.

**Decided: the usual definition is kept**, even when its claim needs a lot of theory to prove (e.g. "the dimension of a vector space is the number of elements of a basis", which needs that all bases have the same size). The entry does not switch to a less common definition just to avoid the claim; the proof is shown in full or as a proof sketch (see below). Readers should recognise the definition from their lectures.

**Definitions are chosen automatically.** The generation picks the main definition; the owner does not fix definitions one by one. The owner only sees and can correct new stubs and their `summary` before saving (see "Conventions and the main definition").

**Accepted:** proofs of claims in definitions and of equivalences may use results that have no page of their own. Some steps of these proofs cannot be traced. This is accepted for now.

### Basic concepts and the bottom of the graph

**Decided** (the simplest option, as a fixed rule in the generation prompt):

- Take the definition that is **usual in lectures**.
- If a concept can be defined **by its properties** (axiomatically) or **by a construction**, the main definition is the one by properties; the construction is shown below it as an equivalent definition. Example: the real numbers are a complete ordered field; the construction from Cauchy sequences is listed underneath. This keeps prerequisite chains short and the structure uniform.
- **"Set", "element" and "map"** are the bottom of the graph: explained in words only, with no prerequisites (naive set theory, no axioms).

If the output does not fit, the rule is changed, not individual pages.

**Planned step:** before generating larger amounts, a **trial run with about five concepts** (including "real numbers" and "dimension of a vector space") checks that the rules work.

### Several definitions of one term

**Decided: one entry per term**, also when the literature uses definitions that are not equivalent (e.g. a ring with or without a 1, the several definitions of a knot). The entry has one main definition; equivalent definitions are listed as in the section above.

- Reason: separate entries per definition would make the graph much more complicated, and links would often point to the wrong variant. For the first goal (lecture scripts) each term has exactly one definition anyway.
- **Possible later feature:** an entry can show the other, non-equivalent definitions, so a reader can look them up there.
- **Real homonyms stay separate** (section 2): words with genuinely different meanings, like "normal" for subgroups and for vectors, are different concepts with their own entries (`normal-subgroup`, `normal-vector`). This continues the existing rule; it was not separately re-confirmed in this decision.

### Conventions and the main definition

**Decided.**

- **A link to a concept always means its main definition.**
- **`required` comes only from the main definition.** Equivalent and (later) alternative definitions add nothing to `required`. This is already how P3 works.
- **Conventions are stored in the entry's `summary`**, e.g. *"Ring: a set with addition and multiplication satisfying the ring axioms, with 1."* There is no global list of conventions and no new field. The convention disappears with the entry and is kept when the entry is demoted to a stub.
- **When a new stub is created** for a term with common differing conventions, its `summary` names the chosen one. `generate.js` shows new stubs with their `summary` before saving, so the owner can correct it.
- **The `summary` is checked when generating:** when a stub is upgraded or an entry regenerated, the main definition must match the `summary`. This stops a regeneration from silently changing what all links to the entry mean (e.g. "ring" suddenly without 1).
- **A text using a different convention still links to the existing entry** (one entry per term). When assigning keys (section 5), a key that differs from an existing concept only by convention counts as a match, not as a new concept; the difference is shown to the owner.
- **"Ring" means a ring with 1**, as in `concepts.json` today. The variant without 1 can later appear as another definition on the page of `ring`.

Fixed IDs for each definition inside an entry were considered and dropped: they can be added later in one mechanical step when the "other definitions" view is built, because every existing link means the main definition.

### Proof length

A proof is written out **in full if it fits within about 250 words**. If it does not, a short **proof sketch** (the key idea and the main steps) is shown instead, clearly labelled "Proof sketch", so the reader knows it is not complete.

The AI follows length instructions only roughly, so `generate.js` counts the words afterwards and flags full proofs that came out too long. The 250-word limit is a starting point, to be adjusted once real output can be compared.

### Named theorems

- **Only named theorems** (Chinese remainder theorem, Nakayama's lemma, Krull's theorem) can be entries. Unnamed results do not get entries.
- **Theorems are not generated for now.** When a named theorem is mentioned (e.g. in a proof of equivalence), a **stub** is created for it like for any other term, so the mention is clickable.
- **No marker field.** A theorem is recognised by its content: its main block is a statement, not a definition. A theorem stub looks like any other stub.
- **Equivalent versions** of a theorem belong in one entry.
- When theorems are generated later: `required` = the definitions in the statement only; the proof is clickable but adds nothing to `required`. Theorems only require definitions, and definitions never require theorems, so this cannot create cycles.

---

## 7. Migration from the current format

1. Fold the 7 alias entries into the `names` of their concepts:
   `localisation`, `localisations` → `localization-of-rings`; `reduced-rings` → `reduced-ring`; `ring-map` → `ring-homomorphism`; `two-sided-ideal` → `ideal`; `left-module` → `module`; `polynomial-algebra` → `polynomial-ring`.
2. Rewrite every `data-ref` and `refs[]` entry that points to an alias ID so it points to the concept's ID.
3. Add `names` (title plus word forms) and a one-line `summary` to every concept and stub.
4. Create the topic `commutative-algebra` containing all current full concepts.
5. Page contents (section 6): remove the motivation, example and proposition blocks, and add a one-sentence intuition to each full concept. Links that only appeared in removed blocks disappear, so `refs[]` is recomputed from what remains, and stubs that are no longer linked from anywhere are deleted (the same cleanup rule as `delete.js`). This step changes what the site shows and can be done separately from steps 1–4.
6. Run `validate.js`; apart from step 5, the site must look the same as before with "All concepts" selected.

Order of work after the migration: shared code file with `topicConcepts` → topic selector in `graph.html` → `topic.js` → `delete.js` step 5 → `validate.js` checks → `generate.js` changes.

---

## 8. Open questions

- ~~**`--topic` on `generate.js`:** optional or required?~~ **Decided: optional, with a warning** when it is missing.
- ~~**Topic in `tree.html` and `learn-visual.html`:**~~ **Decided: only `graph.html`** for now (the selected topic is kept in the URL `?topic=` and in `localStorage`, so other pages can pick it up later).
- **Lecture order:** how to store the order of a lecture script once that is built.
- **Private access for lecturers:** the repository and site are public, so nothing on them is private. Lecturer-only access would need a host with login (it can stay static).
- **Copyright of lecture material:** publishing transformed scripts, and feeding them into the public pool, needs the lecturer's permission.
- **What counts as a node:** definitions and named theorems (section 6). Examples and unnamed results are not nodes.
- **Scale:** one file works for hundreds of concepts. At thousands, split into one file per concept plus a small index (still static).
- **Review status:** mark concepts as reviewed vs. unreviewed, and give learners a way to report errors.

---

## 9. Ideas for later

Thoughts that were worked through but deliberately **not** adopted yet. Kept so they do not have to be rediscovered.

### Rule for new fields

A field only goes into the data if (1) the code behaves differently because of it, and (2) it can be decided unambiguously. This is why there are no "kinds" (object / property / construction): many concepts fit more than one kind (is a field an object or a property of rings?), and nothing in the system would behave differently because of it. A "this definition needs a proof" marker was also considered and dropped.

### Marking adjectives in the data

Idea: a field `modifies: <noun-id>` marking a concept as an adjective of a noun, so that the noun's page could list its properties and the graph could draw adjectives as small satellites around their noun.

Why it is not adopted: deciding what counts as an adjective is not bulletproof. Definitions are often unique and do not follow a pattern. Problem cases found so far:

- **The defining sentence is a choice.** "A field is a commutative ring in which ..." and "A commutative ring is called a field if ..." are both common, so the sentence form cannot decide.
- **Adjectives that change the noun.** A skew field is not a field, a partial function is not a function, a presheaf is not a sheaf. These must never be split into adjective + noun.
- **Compound nouns.** "vector space", "ring homomorphism", "field extension" are single terms, not adjective + noun.
- A better test was found (used as "P X" **and** every P X is an X), but more cases outside any pattern are expected.

### A tree of adjectives

Adjectives can build on each other: "a *commutative* ring is called *local* if ...". A tree-like structure could capture this: `ring` → `commutative` → `local`. This needs a lot more thinking on its own.

### "Is a" relationships

For now, an adjective is linked to the noun it is defined for: "Noetherian" links to `noetherian-ring` even in "Noetherian integral domain", and only the page of `ring` would list it.

Later, the system could know which concepts also satisfy other definitions: an integral domain is a ring, a ring is an abelian group under addition, and so on. Then properties of rings could be shown for integral domains too, and these relationships would give graphs of their own.

Note: the `required` classification (P3) already distinguishes, in its reasoning, between "X is a Y" (is-a parent) and "Y is an ingredient of X's definition". Storing which of the two applies would be a cheap first step toward this.

### A "uses" graph of theorems

In lecture scripts, a graph of which theorem uses which in its proof would be interesting. Named theorems in proofs are already marked as links, but count as `enriches` and are not drawn. To show this graph later, the system only needs to remember that a link came from a proof.

### Long property lists

With thousands of concepts, a noun like "ring" may have a hundred properties. Lists and graphs that show them will need grouping or search.

---

## 10. Decisions taken while building

- **Shared code** is `shared.js`, a plain script without `import`/`export`: the pages load it with `<script src>` (`window.Mathweb`), the Node scripts with `import './shared.js'` (`globalThis.Mathweb`). It holds `topicConcepts`, `sortByPrerequisites`, link extraction, cycle search and name lookup.
- **Proof sketches** are marked with `proof_sketch: true` on the block; the page then labels the button "Proof sketch". This passes the rule for new fields (section 9): the page behaves differently, and the writer decides it unambiguously.
- **Links inside formulas** are stored as `\lnk{id}{...}` inside `\( \)`. The pages define a MathJax macro `lnk` → `\class{t mjx-ref-<id>}{...}` (MathJax 3 has no `\data`), and after typesetting give those elements a `data-ref`. The expansion opens below the formula. Whole formulas can use the same macro; old entries keep their `<span>` around the formula.
- **Generation calls:** P0 (pick the meaning, by name only), P1 (writer, with markers and key list), P2 (one check per entry: key assignment **and** the summary check), P3 (required/enriches, unchanged in spirit). The model stays `claude-opus-4-8`.
- **Regenerating a full concept** is not a separate mode: `delete.js` demotes it to a stub (keeping `names` and `summary`), then `generate.js --id` upgrades it.
- **Migration details:** stub titles that were word forms ("quotient rings") became proper titles ("Quotient ring"); the old forms stay in `names`. A few broken spans from an old `{ref:}` bug were unwrapped. `refs[]` after migration: `required` kept, every remaining link `enriches`. 25 stubs that were only linked from removed blocks were deleted. The migration script is kept in `migrations/2026-12-v2.js` with the hand-written names, summaries and intuitions.
- **Regenerating** a full concept keeps its ID: `generate.js --id <id> --replace` (summary check as for stubs; stubs only the old version linked to are deleted). `regenerate.js` works through `regenerate-list.txt` (prerequisites first) to regenerate the old algebra content; this is also the trial run of the new pipeline.
- **Old site kept:** `old-site/` holds the site as it was live before this change, so it stays viewable at `/old-site/` after the new version goes live.
- **Manual mode** (`--manual <dir>` on `generate.js` and `regenerate.js`): instead of calling the API, each request (system prompt + user message) is written to a file and the answer is read from a file; the run stops until the answer exists. Same prompts, checks and saving. Used for the first trial run without API costs (answers written in a Claude chat, following only the prompt).
- **Forgotten-marker check** ignores occurrences inside the entry's own names ("group" inside "abelian group" on the page abelian-group).

- **Missing links (safety net in P2).** In the trial run the writer often left terms unmarked, mostly in the intuition sentence ("vector space", "field"). The writer stays responsible for links (the prompt now says explicitly that intuition and inline are linked too, and "when in doubt, mark it"). After P1 the code scans every field deterministically for unmarked words that are `names` of existing concepts (`unlinkedNames` in `shared.js`: longest name first, whole words, formulas, existing links and the entry's own names skipped). The existing P2 call, no extra call, gets these words with their places and decides for each one whether it means that concept everywhere it occurs (homonyms such as "maximal element" or "commutative" in "the operation is commutative" stay unlinked). The same call names terms that have no entry yet and should be clickable; they become new stubs. The code then marks every confirmed occurrence. Familiar examples used only for comparison ("like the integers") stay unlinked. `node validate.js --links` lists the remaining candidates for the whole file; on 2026-12-25 the existing pages were fixed by hand from that list (18 links, new stub `vector-space`), and the five entries left on it are deliberate homonyms.
