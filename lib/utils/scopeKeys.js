/**
 * Scope keys: telling apart rows from several copies of a 1-to-many schema
 * held side by side.
 *
 * In one schema's data, a table's rows are unique by their own keys: an enum
 * by its name, a permissible value by its enum and text. When the tables of
 * several schemas (or several data files of one schema) are held together,
 * as Schema Editor does, two enums can share a name. Qualifying every row by
 * the root record it belongs to keeps them apart.
 *
 * The schema itself leaves that qualifier out. addScopeSlot() adds it when the
 * schema loads into a view that holds several root records: a slot (e.g.
 * schema_id) on every keyed table below the root, linked to the root's key
 * slot and put first in each of the table's unique keys. Code reading the
 * loaded schema then sees the same columns, keys and links as if the schema
 * had declared them.
 */

import { classReferenceSlot } from './foreignKeys';

const NOT_TABLES = new Set(['Container', 'dh_interface']);

/**
 * Add a scope slot to every keyed table of an induced schema (one whose
 * classes carry `attributes`), in place.
 *
 * @param {Object} schema   induced LinkML schema object
 * @param {Object} options
 * @param {string} options.root        the root class, e.g. 'Schema'
 * @param {string} options.slot        the scope slot's name, e.g. 'schema_id'
 * @param {string} [options.target]    the root's slot the scope slot holds;
 *                                     defaults to the root's one identifier
 * @param {string} [options.title]
 * @param {string} [options.description]
 * @param {string} [options.slot_group]
 * @returns {string[]} the classes the slot was added to
 */
export function addScopeSlot(schema, options) {
  const { root, slot, title, description, slot_group } = options;
  const classes = schema?.classes ?? {};
  if (!classes[root]) return [];
  const target = options.target ?? classReferenceSlot(schema, root).slot;
  if (!target) {
    console.warn(`Scope slot ${slot} not added: ${root} has no single identifier.`);
    return [];
  }

  const definition = () => {
    const def = { name: slot };
    if (title) def.title = title;
    def.required = true;
    def.annotations = {
      foreign_key: { tag: 'foreign_key', value: `${root}.${target}` },
    };
    def.rank = 1;
    if (slot_group) def.slot_group = slot_group;
    def.range = root;
    if (description) def.description = description;
    return def;
  };

  schema.slots ??= {};
  if (!schema.slots[slot]) {
    const { rank, slot_group: _group, ...schemaLevel } = definition();
    schema.slots[slot] = schemaLevel;
  }

  const added = [];
  for (const [className, cls] of Object.entries(classes)) {
    if (className === root || NOT_TABLES.has(className)) continue;
    // Only tables whose rows have keys need qualifying.
    const keys = Object.values(cls.unique_keys ?? {});
    if (keys.length === 0) continue;

    if (!cls.attributes?.[slot]) {
      // The scope slot comes first, as the leftmost key column.
      cls.attributes = { [slot]: definition(), ...(cls.attributes ?? {}) };
      if (Array.isArray(cls.slots) && !cls.slots.includes(slot))
        cls.slots = [slot, ...cls.slots];
      added.push(className);
    }
    for (const key of keys) {
      const slots = key.unique_key_slots ?? [];
      if (!slots.includes(slot)) key.unique_key_slots = [slot, ...slots];
    }
  }
  return added;
}
