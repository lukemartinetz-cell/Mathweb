# DESIGN.md

The planned design of Mathweb and the reasons behind it. `CLAUDE.md` describes how the project works **today**; this file describes where it is going. When part of this design is built, the description of how it works moves into `CLAUDE.md`, and this file keeps the reasoning.

Status: **planned, not built yet.**

---

## 1. Goal

Mathweb helps people **understand mathematical concepts**: each concept explained clearly, with every term it uses one click away.

- **Field-neutral.** No area of mathematics is the project's identity. Commutative algebra is only the first content.
- **Static.** The site is plain files on GitHub Pages. Visitors can click around but cannot trigger AI generation, so they cannot use up API tokens. All generation happens offline, run by the owner.
- **English only.**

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

The website only ever uses IDs. Choosing the right ID for a word happens **once, at generation time**, and is stored in the `data-ref` span and in `refs[]`.

For each term in a new text:

1. **The AI marks the term and what it means**, e.g. `"field"` → "commutative ring in which every nonzero element is invertible". It knows this from context, because it just wrote the sentence.
2. **Plain lookup** (no AI) of every concept whose `names` contain the term, ignoring capitals.
3. **Ranking** of the candidates: first concepts shown in the current topic, then everything else.
4. **One AI check per generated concept**, covering all its terms at once: for each term it sees the meaning from step 1 and the candidates' one-line summaries, and answers "this one" or "new concept".
   - If the name lookup found nothing, the check also gets the summaries of similar concepts, to catch the same concept under a different name ("ring map" vs. "ring homomorphism").
5. **Unclear cases are shown to the owner** before anything is saved.

Results:

- **Match** → link to the existing ID.
- **New concept, name already taken** (homonym) → new stub with a qualified ID.
- **New concept, name free** → new stub with that name and the meaning from step 1 as its summary.

Only the small index (`id`, `names`, `summary`) is needed for this, never the full content of other concepts.

---

## 6. Content quality

Concepts should make ideas **very easy to understand**. Before changing `generate.js`, rewrite 2–3 existing concepts in a new structure and compare them with the current versions. Candidate structure:

1. **The idea in one sentence**, in plain words.
2. **The formal definition**, exact. (Later, a lecturer's definition goes here unchanged.)
3. **The simplest example and a non-example.**
4. **Why it is defined this way**: what problem it solves.
5. **Common pitfalls.**
6. Properties and equivalent forms.

Keeping the formal definition as a separate, fixed part prepares for lecture scripts, where it must match the source exactly.

---

## 7. Migration from the current format

1. Fold the 7 alias entries into the `names` of their concepts:
   `localisation`, `localisations` → `localization-of-rings`; `reduced-rings` → `reduced-ring`; `ring-map` → `ring-homomorphism`; `two-sided-ideal` → `ideal`; `left-module` → `module`; `polynomial-algebra` → `polynomial-ring`.
2. Rewrite every `data-ref` and `refs[]` entry that points to an alias ID so it points to the concept's ID.
3. Add `names` (title plus word forms) and a one-line `summary` to every concept and stub.
4. Create the topic `commutative-algebra` containing all current full concepts.
5. Run `validate.js`; the site must look the same as before with "All concepts" selected.

Order of work after the migration: shared code file with `topicConcepts` → topic selector in `graph.html` → `topic.js` → `delete.js` step 5 → `validate.js` checks → `generate.js` changes.

---

## 8. Open questions

- **`--topic` on `generate.js`:** optional with a warning (current plan) or required?
- **Topic in `tree.html` and `learn-visual.html`:** should these pages also know which topic is selected, or only `graph.html`?
- **Lecture order:** how to store the order of a lecture script once that is built.
- **Private access for lecturers:** the repository and site are public, so nothing on them is private. Lecturer-only access would need a host with login (it can stay static).
- **Copyright of lecture material:** publishing transformed scripts, and feeding them into the public pool, needs the lecturer's permission.
- **What counts as a node:** definitions only, or theorems and examples too?
- **Scale:** one file works for hundreds of concepts. At thousands, split into one file per concept plus a small index (still static).
- **Review status:** mark concepts as reviewed vs. unreviewed, and give learners a way to report errors.
