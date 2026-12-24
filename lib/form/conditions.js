// Rule conditions in three shapes, and the conversions between them.
//
// 1. Stored (extensions.forms.<form>.rules[].preconditions): close to a
//    LinkML ClassRule's preconditions, so form rules can later share an editor
//    with a schema's own rules:
//
//      preconditions:
//        slot_conditions:            # every slot listed must match
//          smoker: {equals_string: "yes"}
//          symptoms:                 # a multivalued slot: has_member
//            all_of:
//              - has_member: {equals_string: cough}
//              - has_member: {equals_string: fever}
//          age: {none_of: [{minimum_value: 18}]}      # less than 18
//        form_conditions:            # form-only: another rule holds, a
//          r_other: true             # Finished response button was pressed,
//          finished:symptoms: true   # a section or text block is shown
//        any_of: [...]               # alternatives (each like the above)
//
//    Older forms use when / match / else; they still run, and the Form tab
//    rewrites them in this shape.
//
// 2. Rows (the Form tab's Rules table): a rule is a list of alternatives, each
//    a list of atoms that must all hold. An atom is { q, test, values }:
//    q a slot, rule, button, section or text name; test one of TESTS;
//    values the menu values (equals, not equals) or a number or pattern.
//
// 3. Engine nodes (model.js / engine.js): leaves { subject, operator, value }
//    combined with { anyOf }, { allOf } and { not }.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);

export const TESTS = {
  question: ['equals', 'not equals', 'answered', 'not answered'],
  typed: ['equals', 'not equals', 'answered', 'not answered', 'less than', 'at most', 'at least', 'greater than', 'matches', "doesn't match"],
  multivalued: ['picks at least', 'picks at most'],
  rule: ['holds', 'does not hold'],
  button: ['pressed', 'not pressed'],
  section: ['shown', 'not shown'],
  text: ['shown', 'not shown'],
};
export const ALL_TESTS = [...new Set(Object.values(TESTS).flat())];

const OPPOSITE = {
  equals: 'not equals', answered: 'not answered', 'less than': 'at least', 'at most': 'greater than',
  matches: "doesn't match", holds: 'does not hold', pressed: 'not pressed', shown: 'not shown',
};
for (const [a, b] of Object.entries(OPPOSITE)) OPPOSITE[b] = a;
const POSITIVE = new Set(['holds', 'pressed', 'shown']);

/** The opposite of one atom. "picks at least 2" becomes "picks at most 1". */
export function negateAtom(a) {
  if (a.test === 'picks at least') return { ...a, test: 'picks at most', values: [String(Number(a.values[0] ?? 1) - 1)] };
  if (a.test === 'picks at most') return { ...a, test: 'picks at least', values: [String(Number(a.values[0] ?? 0) + 1)] };
  return { ...a, test: OPPOSITE[a.test] ?? a.test };
}

/** Every combination of one alternative from each list (an AND of ORs as an OR of ANDs). */
function product(lists) {
  let out = [[]];
  for (const alts of lists) {
    const next = [];
    for (const left of out) for (const right of alts) next.push([...left, ...right]);
    out = next;
  }
  return out;
}

/** not (A or B or ...), where each is an AND of atoms. */
export function negateAlternatives(alts) {
  return product(alts.map((conj) => conj.map((a) => [negateAtom(a)])));
}

/**
 * Atoms that are alternatives (OR) on the same question merge into one equals
 * with several values; atoms that must all hold (AND) merge their not equals.
 */
function mergeEquals(atoms, test = 'equals') {
  const out = [];
  for (const a of atoms) {
    const same = a.test === test && out.find((b) => b.q === a.q && b.test === a.test);
    if (same) same.values = [...new Set([...same.values, ...a.values])];
    else out.push({ ...a, values: [...a.values] });
  }
  return out;
}

// ---- stored -> rows ------------------------------------------------------------

/** One slot expression as alternatives of atoms. */
function slotAlternatives(slot, e) {
  if (!isObj(e)) return [[]];
  const parts = [];
  const atom = (test, values = []) => parts.push([[{ q: slot, test, values: values.map(String) }]]);
  if (e.equals_string !== undefined) atom('equals', [e.equals_string]);
  if (e.equals_string_in !== undefined) atom('equals', arr(e.equals_string_in));
  if (e.equals_number !== undefined) atom('equals', [e.equals_number]);
  if (e.value_presence) atom(String(e.value_presence).toUpperCase() === 'ABSENT' ? 'not answered' : 'answered');
  if (e.minimum_value !== undefined) atom('at least', [e.minimum_value]);
  if (e.maximum_value !== undefined) atom('at most', [e.maximum_value]);
  if (e.pattern !== undefined) atom('matches', [e.pattern]);
  if (e.minimum_cardinality !== undefined) atom('picks at least', [e.minimum_cardinality]);
  if (e.maximum_cardinality !== undefined) atom('picks at most', [e.maximum_cardinality]);
  if (e.has_member !== undefined) parts.push(slotAlternatives(slot, e.has_member));
  for (const sub of arr(e.all_of)) parts.push(slotAlternatives(slot, sub));
  if (e.any_of !== undefined) {
    const alts = arr(e.any_of).flatMap((sub) => slotAlternatives(slot, sub));
    // Several values of one question: one "equals" atom.
    if (alts.every((c) => c.length === 1 && c[0].test === 'equals')) parts.push([[{ q: slot, test: 'equals', values: [...new Set(alts.flatMap((c) => c[0].values))] }]]);
    else parts.push(alts);
  }
  for (const sub of arr(e.none_of)) parts.push(negateAlternatives(slotAlternatives(slot, sub)));
  return product(parts);
}

/**
 * Stored preconditions as alternatives of atoms. kindOf(name) tells form-only
 * subjects apart ('rule', 'button', 'section', 'text').
 */
export function preconditionsToAlternatives(pre, kindOf = () => 'rule') {
  if (!isObj(pre)) return [[]];
  const parts = [];
  for (const [slot, e] of Object.entries(pre.slot_conditions ?? {})) parts.push(slotAlternatives(slot, e));
  for (const [id, on] of Object.entries(pre.form_conditions ?? {})) {
    const kind = kindOf(id) ?? 'rule';
    const yes = { rule: 'holds', button: 'pressed', section: 'shown', text: 'shown' }[kind] ?? 'holds';
    const a = { q: id, test: yes, values: [] };
    parts.push([[on === false || String(on).toLowerCase() === 'false' ? negateAtom(a) : a]]);
  }
  for (const sub of arr(pre.all_of)) parts.push(preconditionsToAlternatives(sub, kindOf));
  if (pre.any_of !== undefined) parts.push(arr(pre.any_of).flatMap((sub) => preconditionsToAlternatives(sub, kindOf)));
  for (const sub of arr(pre.none_of)) parts.push(negateAlternatives(preconditionsToAlternatives(sub, kindOf)));
  return product(parts);
}

/**
 * A rule condition: { subject, operator, value }, or a string:
 *   "slot=value"   that menu value is selected
 *   "slot"         the question is answered (or a rule holds, a section is shown)
 *   "not slot=value", "!slot=value"   the opposite
 */
export function parseCondition(c) {
  if (isObj(c)) {
    if (!c.subject) return null;
    return { subject: String(c.subject), operator: String(c.operator ?? '').trim().toLowerCase() || 'is_true', value: String(c.value ?? '') };
  }
  let s = String(c ?? '').trim();
  if (!s) return null;
  let negate = false;
  const m = s.match(/^(not\s+|!\s*)/i);
  if (m) { negate = true; s = s.slice(m[0].length).trim(); }
  return { subject: s, operator: negate ? 'is_false' : 'is_true', value: '' };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OPERATOR_TEST = {
  equals: 'equals', not_equals: 'not equals', less_than: 'less than', at_most: 'at most', at_least: 'at least',
  greater_than: 'greater than', matches: 'matches', count_at_least: 'picks at least', count_at_most: 'picks at most',
};

/** An older when-list condition as an atom. kindOf(name): 'question', 'rule', ... or null. */
function legacyAtom(c, kindOf) {
  const { subject, operator, value } = c;
  const neg = operator === 'is_false';
  const eq = subject.indexOf('=');
  if (!kindOf(subject) && eq > 0 && kindOf(subject.slice(0, eq)) === 'question') {
    return { q: subject.slice(0, eq), test: neg ? 'not equals' : 'equals', values: [subject.slice(eq + 1)] };
  }
  const kind = kindOf(subject) ?? 'question';
  if (kind === 'question') {
    if (operator === 'is_true' || operator === 'is_false') return { q: subject, test: neg ? 'not answered' : 'answered', values: [] };
    if (operator === 'contains') return { q: subject, test: 'matches', values: [escapeRe(value)] };
    return { q: subject, test: OPERATOR_TEST[operator] ?? 'equals', values: [value] };
  }
  const yes = { rule: 'holds', button: 'pressed', section: 'shown', text: 'shown' }[kind] ?? 'holds';
  const a = { q: subject, test: yes, values: [] };
  return neg ? negateAtom(a) : a;
}

/** An older rule's when / match as alternatives of atoms. */
export function legacyToAlternatives(when, match = 'all', kindOf = () => null) {
  const atoms = arr(when).map(parseCondition).filter(Boolean).map((c) => legacyAtom(c, kindOf));
  if (!atoms.length) return [[]];
  if (match === 'none') return [mergeEquals(atoms.map(negateAtom), 'not equals')];
  if (match === 'any') return mergeEquals(atoms).map((a) => [a]);
  return [atoms];
}

// ---- rows -> stored --------------------------------------------------------------

const num = (v) => (v !== '' && v !== null && Number.isFinite(Number(v)) ? Number(v) : v);

/** One atom on a slot as a LinkML-style slot expression. */
function atomExpression(a, multivalued) {
  const vals = a.values.filter((v) => v !== '');
  const eq = vals.length > 1 ? { equals_string_in: vals } : { equals_string: vals[0] ?? '' };
  const pick = multivalued ? { has_member: eq } : eq;
  switch (a.test) {
    case 'equals': return vals.length ? pick : { value_presence: 'PRESENT' };
    case 'not equals': return vals.length ? { none_of: [pick] } : { value_presence: 'ABSENT' };
    case 'answered': return { value_presence: 'PRESENT' };
    case 'not answered': return { value_presence: 'ABSENT' };
    case 'at least': return { minimum_value: num(vals[0]) };
    case 'at most': return { maximum_value: num(vals[0]) };
    case 'less than': return { none_of: [{ minimum_value: num(vals[0]) }] };
    case 'greater than': return { none_of: [{ maximum_value: num(vals[0]) }] };
    case 'matches': return { pattern: vals[0] ?? '' };
    case "doesn't match": return { none_of: [{ pattern: vals[0] ?? '' }] };
    case 'picks at least': return { minimum_cardinality: num(vals[0]) };
    case 'picks at most': return { maximum_cardinality: num(vals[0]) };
    default: return { value_presence: 'PRESENT' };
  }
}

/**
 * Alternatives of atoms as stored preconditions. isSlot(name) and
 * isMultivalued(name) come from the schema; other names are form conditions.
 */
export function alternativesToPreconditions(alts, isSlot, isMultivalued = () => false) {
  const one = (conj) => {
    const out = {};
    const bySlot = new Map();
    for (const a of conj) {
      if (!a?.q) continue;
      if (isSlot(a.q) && !POSITIVE.has(a.test) && !POSITIVE.has(OPPOSITE[a.test])) {
        if (!bySlot.has(a.q)) bySlot.set(a.q, []);
        bySlot.get(a.q).push(atomExpression(a, isMultivalued(a.q)));
      } else {
        (out.form_conditions ??= {})[a.q] = POSITIVE.has(a.test) || !OPPOSITE[a.test] || !POSITIVE.has(OPPOSITE[a.test]);
      }
    }
    if (bySlot.size) {
      out.slot_conditions = {};
      for (const [s, exprs] of bySlot) out.slot_conditions[s] = exprs.length === 1 ? exprs[0] : { all_of: exprs };
      // Key order: slot conditions first, as LinkML writes them.
      if (out.form_conditions) {
        const fc = out.form_conditions;
        delete out.form_conditions;
        out.form_conditions = fc;
      }
    }
    return out;
  };
  const filled = alts.filter((c) => c.some((a) => a?.q));
  if (!filled.length) return null;
  if (filled.length === 1) return one(filled[0]);
  return { any_of: filled.map(one) };
}

// ---- rows -> engine ----------------------------------------------------------------

function atomNode(a) {
  const leaf = (subject, operator = 'is_true', value = '') => ({ subject, operator, value: String(value) });
  const vals = a.values.filter((v) => v !== '');
  switch (a.test) {
    case 'equals': return vals.length ? { anyOf: vals.map((v) => leaf(`${a.q}=${v}`)) } : leaf(a.q);
    case 'not equals': return vals.length ? { allOf: vals.map((v) => leaf(`${a.q}=${v}`, 'is_false')) } : leaf(a.q, 'is_false');
    case 'answered': case 'holds': case 'pressed': case 'shown': return leaf(a.q);
    case 'not answered': case 'does not hold': case 'not pressed': case 'not shown': return leaf(a.q, 'is_false');
    case 'less than': return leaf(a.q, 'less_than', vals[0]);
    case 'at most': return leaf(a.q, 'at_most', vals[0]);
    case 'at least': return leaf(a.q, 'at_least', vals[0]);
    case 'greater than': return leaf(a.q, 'greater_than', vals[0]);
    case 'matches': return leaf(a.q, 'matches', vals[0]);
    case "doesn't match": return { not: leaf(a.q, 'matches', vals[0]) };
    case 'picks at least': return leaf(a.q, 'count_at_least', vals[0]);
    case 'picks at most': return leaf(a.q, 'count_at_most', vals[0]);
    default: return leaf(a.q);
  }
}

/** Alternatives of atoms as one engine condition. */
export function alternativesToNode(alts) {
  const ands = alts.map((conj) => (conj.length === 1 ? atomNode(conj[0]) : { allOf: conj.map(atomNode) }));
  return ands.length === 1 ? ands[0] : { anyOf: ands };
}

/** The leaves of an engine condition. */
export function* conditionLeaves(c) {
  if (!c) return;
  if (c.anyOf || c.allOf) for (const x of c.anyOf ?? c.allOf) yield* conditionLeaves(x);
  else if (c.not) yield* conditionLeaves(c.not);
  else yield c;
}
