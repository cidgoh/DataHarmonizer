/**
 * Links between tables (1-to-many) written the standard LinkML way.
 *
 * DataHarmonizer marks a link from one table to another with a slot
 * annotation, `foreign_key: <Class>.<slot>`. LinkML's relational form says the
 * same thing with the slot's range alone: a slot whose range is a class holds
 * values of that class's identifier slot (see
 * https://linkml.io/linkml/howtos/recognize-structural-forms.html).
 *
 * On load, addRangeForeignKeys() turns each such range into the annotation,
 * so the rest of DataHarmonizer works on annotations as before. On save,
 * Schema Editor calls dropRangeForeignKeys() so that a simple link is written
 * back as a range only.
 *
 * A range counts as a link only when the slot is single-valued and not
 * inlined, and the range class has one identifier slot (or, failing that, one
 * LinkML `key` slot, unique within its container). Other cases keep, or need,
 * an explicit foreign_key annotation: a class with several identifiers, a
 * class whose rows are keyed by several slots together, or a target slot that
 * isn't the class's identifier.
 */

import { getAnnotationValue } from './general';

const NOT_TABLES = new Set(['Container', 'dh_interface']);

// Ranges that a link slot can drop for the class range without losing a
// datatype: plain text. A slot with no range is plain text too.
const TEXT_RANGES = new Set(['string', 'str', 'WhitespaceMinimizedString', 'token']);

// Schema Editor builds its saved schema from Maps; templates are plain objects.
const get = (obj, key) => (obj instanceof Map ? obj.get(key) : obj?.[key]);
const set = (obj, key, value) =>
  obj instanceof Map ? obj.set(key, value) : (obj[key] = value);
const del = (obj, key) => (obj instanceof Map ? obj.delete(key) : delete obj[key]);
const entries = (obj) =>
  obj instanceof Map ? [...obj.entries()] : Object.entries(obj ?? {});

// Schema Editor's table records may hold booleans as text.
const isTrue = (v) => v === true || v === 'TRUE' || v === 'true';
const nested = (slot) =>
  isTrue(get(slot, 'multivalued')) ||
  isTrue(get(slot, 'inlined')) ||
  isTrue(get(slot, 'inlined_as_list'));

function isClassTable(schema, name) {
  return !!name && !NOT_TABLES.has(name) && !!get(get(schema, 'classes'), name);
}

/**
 * The slot definitions of a class, each merged from the schema-level slot,
 * the class's slot_usage and its attributes (later ones win).
 */
function classSlots(schema, className) {
  const cls = get(get(schema, 'classes'), className);
  const schemaSlots = get(schema, 'slots');
  const out = {};
  const merge = (name, def) => {
    out[name] = { ...(out[name] ?? {}), ...(def instanceof Map ? Object.fromEntries(def) : def ?? {}) };
  };
  for (const name of get(cls, 'slots') ?? []) merge(name, get(schemaSlots, name));
  for (const [name, def] of entries(get(cls, 'slot_usage'))) {
    if (!(name in out)) merge(name, get(schemaSlots, name));
    merge(name, def);
  }
  for (const [name, def] of entries(get(cls, 'attributes'))) merge(name, def);
  return out;
}

/**
 * The slot that rows of a class are referred to by: its one identifier, or
 * failing that its one key. Returns {slot} or {problem}.
 */
export function classReferenceSlot(schema, className) {
  const slots = Object.entries(classSlots(schema, className));
  const identifiers = slots.filter(([, s]) => isTrue(s.identifier)).map(([n]) => n);
  if (identifiers.length === 1) return { slot: identifiers[0] };
  if (identifiers.length > 1)
    return { problem: `${className} has ${identifiers.length} identifier slots (${identifiers.join(', ')})` };
  const keys = slots.filter(([, s]) => isTrue(s.key)).map(([n]) => n);
  if (keys.length === 1) return { slot: keys[0] };
  if (keys.length > 1)
    return { problem: `${className} has ${keys.length} key slots (${keys.join(', ')})` };
  return { problem: `${className} has no identifier or key slot` };
}

/**
 * Is this slot a link by its range alone? Returns null when the range isn't a
 * table class, {problem} when it is one but no link can be made, else
 * {foreign_class, foreign_slot}.
 */
export function rangeForeignKey(schema, slot) {
  const range = get(slot, 'range');
  if (!isClassTable(schema, range)) return null;
  // Multivalued or inlined class ranges hold nested records, not references.
  if (nested(slot)) return null;
  const target = classReferenceSlot(schema, range);
  if (target.problem) return { problem: target.problem };
  return { foreign_class: range, foreign_slot: target.slot };
}

/**
 * Load step: for every table class attribute whose range is a class and that
 * has no foreign_key annotation, add the annotation the range implies.
 * Works on induced schemas (class.attributes). Changes schema in place and
 * returns the list of slots it could not link, for messages.
 */
export function addRangeForeignKeys(schema) {
  const problems = [];
  for (const [className, cls] of entries(get(schema, 'classes'))) {
    if (NOT_TABLES.has(className)) continue;
    for (const [slotName, attr] of entries(get(cls, 'attributes'))) {
      if (getAnnotationValue(get(attr, 'annotations'), 'foreign_key')) continue;
      // A schema-level slot may carry the annotation for every class.
      if (getAnnotationValue(get(get(get(schema, 'slots'), slotName), 'annotations'), 'foreign_key'))
        continue;
      const fk = rangeForeignKey(schema, attr);
      if (!fk) continue;
      if (fk.problem) {
        problems.push(`${className}.${slotName}: range ${get(attr, 'range')} isn't used as a link because ${fk.problem}. Give it one identifier slot, or add a foreign_key annotation.`);
        continue;
      }
      const annotations = get(attr, 'annotations') ?? {};
      annotations.foreign_key = {
        tag: 'foreign_key',
        value: `${fk.foreign_class}.${fk.foreign_slot}`,
      };
      set(attr, 'annotations', annotations);
    }
  }
  problems.forEach((p) => console.warn(p));
  return problems;
}

/**
 * Save step: where a foreign_key annotation says no more than the slot's
 * range would, drop the annotation. Where the slot's range is plain text,
 * switch it to the class first. Every other annotation is kept.
 * Works on Schema Editor's Map-built schema or plain objects, in place.
 */
export function dropRangeForeignKeys(schema) {
  const schemaSlots = get(schema, 'slots');
  const simplify = (slot, inheritedRange) => {
    const annotations = get(slot, 'annotations');
    const fk = getAnnotationValue(annotations, 'foreign_key');
    if (typeof fk !== 'string') return;
    const range = get(slot, 'range') ?? inheritedRange;
    let [foreign_class, foreign_slot] = fk.includes('.') ? fk.split('.', 2) : [range, fk];
    if (!isClassTable(schema, foreign_class)) return;
    if ((get(slot, 'any_of') ?? []).length || nested(slot)) return;
    if (classReferenceSlot(schema, foreign_class).slot !== foreign_slot) return;
    if (range !== foreign_class) {
      if (range !== undefined && range !== '' && !TEXT_RANGES.has(range)) return;
      set(slot, 'range', foreign_class);
    }
    delete annotations.foreign_key;
    if (Object.keys(annotations).length === 0) del(slot, 'annotations');
  };

  for (const [, slot] of entries(schemaSlots)) simplify(slot);
  for (const [className, cls] of entries(get(schema, 'classes'))) {
    if (NOT_TABLES.has(className)) continue;
    for (const key of ['slot_usage', 'attributes'])
      for (const [slotName, slot] of entries(get(cls, key)))
        simplify(slot, get(get(schemaSlots, slotName), 'range'));
  }
  return schema;
}

/** Does a class have any link to another table, by annotation or range? */
export function classHasForeignKey(schema, className) {
  const cls = get(get(schema, 'classes'), className);
  return entries(get(cls, 'attributes')).some(
    ([, attr]) =>
      getAnnotationValue(get(attr, 'annotations'), 'foreign_key') ||
      rangeForeignKey(schema, attr)?.foreign_class
  );
}
