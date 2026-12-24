// The order in which a respondent sees questions and choices.
//
// A form can ask for two kinds of randomization (form settings
// randomize_questions and randomize_choices). One seed fixes the order for a
// respondent, so it stays the same while they answer and comes back when
// their saved answers are opened; the saved answers record it.
//
// What moves and what stays:
//   - questions move among the question places of their section; text blocks
//     and references keep their places, and follow-up questions stay under
//     the choice they follow;
//   - choices move within chip and option-list questions; exclusive choices
//     ("None of the above") keep their places; menus with nested values and
//     long searchable menus keep their order;
//   - an ordered scale (an enumeration marked ordered, such as a Likert
//     scale) keeps its order, shown as it is or reversed.

/** A new seed for a respondent. */
export function newSeed() {
  return Math.floor(Math.random() * 2 ** 31);
}

/** A small seeded random number generator (mulberry32): () => [0, 1). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Reorder the entries for which movable() holds, among their own places. */
function rearrange(list, movable, reorder) {
  const places = [];
  const moving = [];
  list.forEach((x, i) => {
    if (movable(x)) {
      places.push(i);
      moving.push(x);
    }
  });
  const moved = reorder(moving);
  const out = [...list];
  places.forEach((p, k) => {
    out[p] = moved[k];
  });
  return out;
}

/**
 * The presentation order of a form for one seed:
 *   items(section)  the section's items in the order shown
 *   choices(q)      the question's choices in the order shown
 *   flipped         IDs of ordered-scale questions shown reversed
 */
export function presentationOrder(model, seed) {
  const rand = seededRandom(seed ?? 0);
  const items = new Map();
  const choices = new Map();
  const flipped = new Set();
  if (model.form.randomizeQuestions) {
    for (const s of model.sections) {
      items.set(s.id, rearrange(s.items, (it) => it.kind === 'question', (qs) => shuffle(qs, rand)));
    }
  }
  if (model.form.randomizeChoices) {
    for (const q of model.questions) {
      if (q.kind !== 'enum' || q.choices.length < 2) continue;
      if (q.widget !== 'chips' && q.widget !== 'list') continue;
      if (q.choices.some((c) => c.depth > 0)) continue;
      const movable = (c) => !c.exclusive;
      if (q.ordered) {
        if (rand() < 0.5) {
          flipped.add(q.id);
          choices.set(q.id, rearrange(q.choices, movable, (cs) => [...cs].reverse()));
        }
      } else choices.set(q.id, rearrange(q.choices, movable, (cs) => shuffle(cs, rand)));
    }
  }
  return {
    seed: seed ?? 0,
    randomized: model.form.randomizeQuestions || model.form.randomizeChoices,
    items: (section) => items.get(section.id) ?? section.items,
    choices: (q) => choices.get(q.id) ?? q.choices,
    flipped,
  };
}
