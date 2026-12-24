// Keeps a schema's forms (extensions.forms) in step with Schema Builder edits
// made on other tabs: a class, field (slot), enumeration or menu value that is
// renamed there is renamed everywhere the forms use it; a deleted field or
// menu value loses its own form settings. Rules that mention something
// deleted are left alone, for Validate to point out, so no rule logic is
// dropped without the user seeing it.
//
// A field's section follows its slot_group: a question sits in the section
// named or titled by its slot group, so a slot_group changed in Schema
// Builder moves the question there (a new section when none matches).
//
// Events: { type: 'rename' | 'delete', what: 'class' | 'slot' | 'enum' | 'pv',
//           from, to, enum }  (enum: the menu value's enumeration, for 'pv')
//         { type: 'regroup', what: 'slot', from }  (from: the field's name)

import { formClasses } from './model.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** A copy of obj with key `from` renamed to `to`, keeping key order. */
function renameKey(obj, from, to) {
  if (!isObj(obj) || !(from in obj) || from === to) return obj;
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k === from ? to : k, v]));
}

/** Rewrite every id a form uses (questions, choices, buttons) with mapId. */
function mapIds(spec, mapId, mapValue = null) {
  const ids = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? mapId(x) : x)) : typeof v === 'string' ? mapId(v) : v);
  const out = { ...spec };

  if (isObj(spec.slots)) {
    out.slots = Object.fromEntries(Object.entries(spec.slots).map(([k, s]) => [
      k, isObj(s) && typeof s.follows === 'string' ? { ...s, follows: mapId(s.follows) } : s,
    ]));
  }
  if (spec.status !== undefined) out.status = ids(spec.status);

  // LinkML-style preconditions: slot_conditions keyed by slot, form_conditions by id.
  const valueExpr = (slot, e) => {
    if (!mapValue) return e;
    const walk = (x) => {
      if (Array.isArray(x)) return x.map(walk);
      if (!isObj(x)) return x;
      const o = {};
      for (const [k, v] of Object.entries(x)) {
        if (k === 'equals_string' && typeof v === 'string') o[k] = mapValue(slot, v);
        else if (k === 'equals_string_in' && Array.isArray(v)) o[k] = v.map((s) => (typeof s === 'string' ? mapValue(slot, s) : s));
        else o[k] = walk(v);
      }
      return o;
    };
    return walk(e);
  };
  const pre = (p) => {
    if (!isObj(p)) return p;
    const o = { ...p };
    if (isObj(p.slot_conditions)) {
      o.slot_conditions = {};
      for (const [k, v] of Object.entries(p.slot_conditions)) {
        const name = mapId(k);
        o.slot_conditions[name] = valueExpr(name, v);
      }
    }
    if (isObj(p.form_conditions)) o.form_conditions = Object.fromEntries(Object.entries(p.form_conditions).map(([k, v]) => [mapId(k), v]));
    for (const op of ['any_of', 'all_of', 'none_of', 'exactly_one_of']) if (Array.isArray(p[op])) o[op] = p[op].map(pre);
    return o;
  };
  const actions = (list) => asList(list).map((a) => {
    if (!isObj(a)) return a;
    if (a.action) return { ...a, targets: ids(a.targets) };
    return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, ids(v)]));
  });
  if (Array.isArray(spec.rules)) {
    out.rules = spec.rules.map((r) => {
      if (!isObj(r)) return r;
      const o = { ...r };
      if (r.preconditions) o.preconditions = pre(r.preconditions);
      // An older when list: "id" strings or { subject } maps.
      if (r.when !== undefined) o.when = asList(r.when).map((c) => (typeof c === 'string' ? mapId(c) : isObj(c) && c.subject ? { ...c, subject: mapId(c.subject) } : c));
      if (r.then !== undefined) o.then = actions(r.then);
      if (r.else !== undefined) o.else = actions(r.else);
      if (r.triggers !== undefined) o.triggers = ids(r.triggers);
      return o;
    });
  }
  return out;
}

/** Sections' items, in every nested section, through fn (return null to drop an item). */
function mapSectionItems(spec, fn) {
  const sec = (s) => {
    if (!isObj(s)) return s;
    const o = { ...s };
    if (Array.isArray(s.items)) {
      o.items = s.items.map((it) => (isObj(it) && isObj(it.section) ? { ...it, section: sec(it.section) } : fn(it))).filter((x) => x !== null);
    }
    if (Array.isArray(s.sections)) o.sections = s.sections.map(sec);
    return o;
  };
  return Array.isArray(spec.sections) ? { ...spec, sections: spec.sections.map(sec) } : spec;
}

/** Each section (nested ones too), depth first, with its parent's items list. */
function allSections(spec) {
  const out = [];
  const visit = (s) => {
    if (!isObj(s)) return;
    out.push(s);
    for (const it of s.items ?? []) if (isObj(it) && isObj(it.section)) visit(it.section);
    for (const k of s.sections ?? []) visit(k);
  };
  for (const s of spec.sections ?? []) visit(s);
  return out;
}

const itemSlot = (it) => (typeof it === 'string' ? it : isObj(it) && typeof it.slot === 'string' ? it.slot : null);

/** Does a section stand for slot group `group` (by its name or its title)? */
export const sectionOfGroup = (s, group) => !!group && (s?.name === group || s?.title === group);

/**
 * The form with field `name` moved to the section of its slot group: the
 * section named or titled `group`, or a new top-level section for it. With no
 * group the field leaves the sections (the form lists it under "More
 * questions"). Within the section it goes in the class's field order.
 * `order` lists the class's fields; `groupTitle` is the slot group's title.
 */
export function regroupSlot(spec, name, group, order = [], groupTitle = '') {
  if (!Array.isArray(spec.sections)) return spec;
  const where = allSections(spec).find((s) => (s.items ?? []).some((it) => itemSlot(it) === name));
  if (where && sectionOfGroup(where, group)) return spec; // already there
  if (!where && !group) return spec;
  const item = where?.items.find((it) => itemSlot(it) === name) ?? name;
  let out = mapSectionItems(spec, (it) => (itemSlot(it) === name ? null : it));
  if (!group) return out;
  const rank = (n) => { const i = order.indexOf(n); return i < 0 ? Infinity : i; };
  const put = (s) => {
    const items = [...(s.items ?? [])];
    let at = items.length;
    for (let i = 0; i < items.length; i++) {
      const n = itemSlot(items[i]);
      if (n && rank(n) > rank(name)) { at = i; break; }
    }
    // After the last question that comes before it, not after trailing text.
    if (at === items.length) {
      let last = -1;
      items.forEach((it, i) => { const n = itemSlot(it); if (n && rank(n) < rank(name)) last = i; });
      if (last >= 0) at = last + 1;
    }
    items.splice(at, 0, item);
    return { ...s, items };
  };
  let found = false;
  const sec = (s) => {
    if (!isObj(s)) return s;
    if (!found && sectionOfGroup(s, group)) { found = true; return put(s); }
    const o = { ...s };
    if (Array.isArray(s.items)) o.items = s.items.map((it) => (isObj(it) && isObj(it.section) ? { ...it, section: sec(it.section) } : it));
    if (Array.isArray(s.sections)) o.sections = s.sections.map(sec);
    return o;
  };
  out = { ...out, sections: out.sections.map(sec) };
  if (!found) {
    const taken = new Set(allSections(out).map((s) => s.name));
    let id = String(group).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[^A-Za-z_]+/, '') || 'section';
    for (let n = 2; taken.has(id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`;
    out.sections = [...out.sections, { name: id, title: groupTitle || group, items: [item] }];
  }
  return out;
}

/**
 * The form with every placed question in the section of its slot group,
 * for a form saved before sections followed slot groups (or edited by hand).
 * Questions with no slot group, and embedded follow-ups, stay where they are.
 */
export function reconcileGroups(spec, schema, className = spec?.class) {
  const attrs = schema?.classes?.[className]?.attributes;
  if (!attrs || !Array.isArray(spec?.sections)) return spec;
  const order = Object.keys(attrs);
  let out = spec;
  for (const s of allSections(spec)) {
    for (const it of s.items ?? []) {
      const n = itemSlot(it);
      const group = n && attrs[n]?.slot_group;
      if (!group || sectionOfGroup(s, group) || spec.slots?.[n]?.follows) continue;
      out = regroupSlot(out, n, group, order, schema?.slots?.[group]?.title ?? '');
    }
  }
  return out;
}

/** The form with field `from` renamed `to`. */
export function renameSlot(spec, from, to) {
  const id = (x) => {
    if (x === from) return to;
    if (x.startsWith(`${from}=`)) return to + x.slice(from.length);
    if (x === `finished:${from}`) return `finished:${to}`;
    return x;
  };
  let out = mapIds(spec, id);
  out = mapSectionItems(out, (it) => (it === from ? to : isObj(it) && it.slot === from ? { ...it, slot: to } : it));
  if (isObj(out.slots)) out.slots = renameKey(out.slots, from, to);
  if (isObj(spec.locales)) out.locales = Object.fromEntries(Object.entries(spec.locales).map(([l, v]) => [l, isObj(v) ? renameSlot(v, from, to) : v]));
  return out;
}

/** The form with menu value `from` of enumeration `enumName` renamed `to`; `slots` are the fields that use it. */
export function renameChoice(spec, enumName, slots, from, to) {
  const on = new Set(slots);
  const id = (x) => {
    const i = x.indexOf('=');
    return i > 0 && on.has(x.slice(0, i)) && x.slice(i + 1) === from ? `${x.slice(0, i)}=${to}` : x;
  };
  const out = mapIds(spec, id, (slot, v) => (on.has(slot) && v === from ? to : v));
  const pv = (e) => (isObj(e) && isObj(e.permissible_values) ? { ...e, permissible_values: renameKey(e.permissible_values, from, to) } : e);
  if (isObj(out.enums) && out.enums[enumName]) out.enums = { ...out.enums, [enumName]: pv(out.enums[enumName]) };
  // Each question's own value settings (slots.<slot>.values), such as Selected at start.
  if (isObj(out.slots)) {
    out.slots = Object.fromEntries(Object.entries(out.slots).map(([s, o]) => [s,
      on.has(s) && isObj(o) && isObj(o.values) ? { ...o, values: renameKey(o.values, from, to) } : o]));
  }
  if (isObj(spec.locales)) {
    out.locales = Object.fromEntries(Object.entries(spec.locales).map(([l, v]) => [l, isObj(v) ? renameChoice(v, enumName, slots, from, to) : v]));
  }
  return out;
}

/** The form with enumeration `from` renamed `to`. */
export function renameEnum(spec, from, to) {
  const out = { ...spec };
  if (isObj(spec.enums)) out.enums = renameKey(spec.enums, from, to);
  if (isObj(spec.locales)) out.locales = Object.fromEntries(Object.entries(spec.locales).map(([l, v]) => [l, isObj(v) ? renameEnum(v, from, to) : v]));
  return out;
}

/** The form without the settings of field `name`: its own settings and its place in a section. Rules keep it. */
export function removeSlot(spec, name) {
  let out = mapSectionItems(spec, (it) => (it === name || (isObj(it) && it.slot === name) ? null : it));
  if (isObj(out.slots) && name in out.slots) {
    const slots = { ...out.slots };
    delete slots[name];
    out = { ...out, slots };
    if (!Object.keys(slots).length) delete out.slots;
  }
  if (isObj(spec.locales)) out.locales = Object.fromEntries(Object.entries(spec.locales).map(([l, v]) => [l, isObj(v) ? removeSlot(v, name) : v]));
  return out;
}

/** The form without the settings of menu value `value` of `enumName` (or the whole enumeration). */
export function removeChoice(spec, enumName, value = undefined) {
  const drop = (s) => {
    if (!isObj(s?.enums?.[enumName])) return s;
    const enums = { ...s.enums };
    if (value === undefined) delete enums[enumName];
    else {
      const e = { ...enums[enumName] };
      if (isObj(e.permissible_values)) {
        e.permissible_values = { ...e.permissible_values };
        delete e.permissible_values[value];
        if (!Object.keys(e.permissible_values).length) delete e.permissible_values;
      }
      if (Object.keys(e).length) enums[enumName] = e;
      else delete enums[enumName];
    }
    const o = { ...s, enums };
    if (!Object.keys(enums).length) delete o.enums;
    if (isObj(s.locales)) o.locales = Object.fromEntries(Object.entries(s.locales).map(([l, v]) => [l, drop(v)]));
    return o;
  };
  return drop(spec);
}

const rangesOf = (slot) => [slot?.range, ...asList(slot?.any_of).map((x) => x?.range)].filter(Boolean);

/**
 * Apply Schema Builder events to a schema's forms ({ name: spec }), in place.
 * `schema` is the schema as it stands after the edits (induced class
 * attributes), used to check each change really happened: a rename is
 * carried over only once the new name is there and the old one gone, and a
 * delete only once the thing is gone from the form's table.
 * Returns the names of the forms that changed.
 */
export function applySchemaEdits(forms, schema, events) {
  const changed = new Set();
  if (!isObj(forms)) return [];
  const firstClass = formClasses(schema ?? {})[0]?.name;
  for (const [name, original] of Object.entries(forms)) {
    if (!isObj(original)) continue;
    let spec = original;
    for (const ev of events) {
      const from = String(ev.from ?? '');
      const to = String(ev.to ?? '');
      if (!from) continue;
      const cls = spec.class || firstClass;
      const attrs = schema?.classes?.[cls]?.attributes ?? null;
      if (ev.what === 'class') {
        if (ev.type === 'rename' && spec.class === from && schema?.classes?.[to] && !schema.classes[from]) spec = { ...spec, class: to };
      } else if (ev.what === 'slot') {
        if (!attrs) continue;
        if (ev.type === 'rename' && to && attrs[to] && !attrs[from]) spec = renameSlot(spec, from, to);
        else if (ev.type === 'delete' && !attrs[from]) spec = removeSlot(spec, from);
        else if (ev.type === 'regroup' && attrs[from] && !spec.slots?.[from]?.follows) {
          const group = attrs[from].slot_group ?? '';
          spec = regroupSlot(spec, from, group, Object.keys(attrs), schema?.slots?.[group]?.title ?? '');
        }
      } else if (ev.what === 'enum') {
        if (ev.type === 'rename' && to && schema?.enums?.[to] && !schema.enums[from]) spec = renameEnum(spec, from, to);
        else if (ev.type === 'delete' && !schema?.enums?.[from]) spec = removeChoice(spec, from);
      } else if (ev.what === 'pv') {
        const pvs = schema?.enums?.[ev.enum]?.permissible_values;
        if (!pvs) continue;
        if (ev.type === 'rename' && to && pvs[to] && !pvs[from]) {
          const slots = Object.entries(attrs ?? {}).filter(([, s]) => rangesOf(s).includes(ev.enum)).map(([n]) => n);
          spec = renameChoice(spec, ev.enum, slots, from, to);
        } else if (ev.type === 'delete' && !pvs[from]) spec = removeChoice(spec, ev.enum, from);
      }
    }
    if (JSON.stringify(spec) !== JSON.stringify(original)) {
      forms[name] = spec;
      changed.add(name);
    }
  }
  return [...changed];
}
