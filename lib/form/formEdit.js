// Editing helpers for the visual form editor (form_editor.html).
//
// The editor edits the same tables as Schema Editor's Form tab
// (formTables.js: sections, items, values, messages, rules) and writes them
// back with tablesToVariation(), so both editors give the same
// extensions.forms.<form name>. Every helper here returns new tables and
// leaves the ones it is given alone, so the editor can keep them for Undo.
//
// An element id, as the form page tags its elements (model.js):
//   <slot>            a question            -> items row
//   <slot>=<value>    a menu value (choice) -> values row of the slot's menu
//   finished:<slot>   a question's button   -> items row of the question
//   <section name>    a section             -> sections row
//   <text name>       a text block / reference -> items row
//   <message id>      a message             -> messages row

import YAML from 'yaml';
import {
  tablesToVariation, variationToTables, ruleGroups, choiceNames, DELIM, RULE_ACTIONS, nameKinds, testsFor,
} from './formTables.js';
import { tableFields } from './editorSchema.js';
import { renameInLocales } from './formLocale.js';
import { checkCells, placeModelProblems, mergeProblems } from './formValidate.js';

/** The id the editor gives the form itself (its details). */
export const FORM_ID = '#form';
/** The id the editor gives a rule: rule:<name>. */
export const ruleId = (name) => `rule:${name}`;

// The form's own settings the editor edits (Form details, but for its name and table).
const DETAIL_KEYS = () => tableFields('details').map((f) => f.name).filter((n) => n !== 'name' && n !== 'class');

/** The editor's tables for a form: the Form tab's, plus `details`, the form's own settings. */
export function formToTables(form, schema, className) {
  const t = variationToTables(form ?? {}, schema, className);
  const details = {};
  for (const k of DETAIL_KEYS()) details[k] = form?.[k] ?? '';
  Object.defineProperty(t, 'notes', { value: t.notes ?? [], enumerable: false });
  return { ...t, details };
}

const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A cell's ids ("a|b|c") as a list. */
export const ids = (v) => (blank(v) ? [] : String(v).split(DELIM).map((x) => x.trim()).filter(Boolean));
/** A list of ids as a cell. */
export const joinIds = (list) => [...new Set(list.map(String).filter(Boolean))].join(DELIM);

const isEmptyRow = (r) => !r || !Object.entries(r).some(([k, x]) => !k.startsWith('_') && x !== '' && x !== null && x !== undefined && x !== false);

/** The tables without blank rows, as tablesToVariation() wants them (details left out). */
export function cleanTables(tables) {
  return Object.fromEntries(Object.entries(tables ?? {})
    .filter(([k, rows]) => Array.isArray(rows) && k !== 'renames')
    .map(([k, rows]) => [k, rows.filter((r) => !isEmptyRow(r))]));
}

/** The form variation the tables make, keeping what they don't show from `base`. */
export function tablesToForm(tables, base, schema, className) {
  const b = { ...(base ?? {}) };
  for (const [from, to] of tables?.renames ?? []) {
    const l = renameInLocales(b.locales, from, to);
    if (l !== b.locales) b.locales = l;
  }
  if (tables?.details) {
    for (const [k, v] of Object.entries(tables.details)) {
      if (v === '' || v === null || v === undefined || v === false) delete b[k];
      else b[k] = v;
    }
  }
  return tablesToVariation(cleanTables(tables), b, schema, className);
}

/** New tables with one of the form's own settings changed. */
export function setDetail(tables, key, value) {
  return { ...tables, details: { ...(tables.details ?? {}), [key]: value } };
}

/** New tables with a section moved up (-1) or down (+1) among the sections that share its parent. */
export function moveSection(tables, index, delta) {
  const rows = [...(tables.sections ?? [])];
  const r = rows[index];
  if (!r) return tables;
  const parent = r.parent ?? '';
  let j = index + delta;
  while (j >= 0 && j < rows.length && (rows[j].parent ?? '') !== parent) j += delta;
  if (j < 0 || j >= rows.length) return tables;
  [rows[index], rows[j]] = [rows[j], rows[index]];
  return { ...tables, sections: rows };
}

/** Can a section be removed? Only when nothing is in it: no questions, text or parts. */
export function sectionIsEmpty(tables, name) {
  return !(tables.items ?? []).some((r) => (r.section ?? '') === name)
    && !(tables.sections ?? []).some((r) => (r.parent ?? '') === name);
}

/** New tables without an empty section (one that holds anything is kept). */
export function removeSection(tables, index) {
  const r = tables.sections?.[index];
  if (!r || !sectionIsEmpty(tables, r.name)) return tables;
  return { ...tables, sections: tables.sections.filter((_, i) => i !== index) };
}

/**
 * Every problem of the form: the Form tab's cell checks (from its own schema:
 * required columns, ids, values not on a column's menu) and the form engine's
 * own (names that point at nothing and the like). Each is
 * { text, level, table, index, field, id }, id being the element to select.
 */
export function formProblems(tables, modelProblems, schema, className, variation = 'form') {
  const menus = pickerMenus(tables, schema, className);
  const sets = {
    messages: menus.messages, sections: menus.sections, choice_questions: menus.choice_questions,
    rule_questions: menus.rule_questions, rule_choices: menus.choices, rule_show: menus.show,
    rule_page: menus.show, rule_triggers: menus.triggers,
  };
  const ids = Object.fromEntries(Object.entries(sets).map(([k, l]) => [k, new Set(l.map((o) => o.id))]));
  const allowed = (table, row, f) => {
    if (table === 'details') return null;
    if (table === 'items' && f.name === 'follows_value') return menus.valuesOf.get(String(row.follows ?? '')) ?? null;
    if (table === 'items' && (f.name === 'selected' || f.name === 'omit_choices')) return menus.valuesOf.get(String(row.name ?? '')) ?? null;
    if (table === 'rules' && (f.name === 'test' || f.name === 'values')) return null;
    return f.menu ? ids[f.menu] ?? null : null;
  };
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const d = tables.details ?? {};
  const details = { ...d, name: variation ?? '', class: className ?? '', choices_as: d.choices_as || 'chips_or_menu' };
  const cells = checkCells(cleanTables(tables), details, allowed);
  const placed = placeModelProblems(modelProblems ?? [], cleanTables(tables), (q) => attrs[q]?.range ?? null);
  const clean = cleanTables(tables);
  return mergeProblems(cells, placed).map((p) => {
    let id = null;
    if (p.table === 'details') id = FORM_ID;
    else if (p.table === 'rules' && Number.isInteger(p.index)) {
      const g = ruleGroups(clean.rules).find((x) => p.index >= x.start && p.index <= x.end);
      if (g) id = ruleId(g.rows[0].name);
    } else if (p.table && Number.isInteger(p.index)) {
      const row = clean[p.table]?.[p.index];
      const at = row ? (tables[p.table] ?? []).indexOf(row) : -1;
      id = at >= 0 ? rowId(tables, p.table, at, schema, className) : null;
    }
    return { ...p, id };
  });
}

/** A copy of the schema with one form replaced (or added). */
export function withForm(schema, name, form) {
  const out = { ...schema, extensions: { ...(schema?.extensions ?? {}) } };
  const ext = out.extensions.forms;
  const value = isObj(ext) && 'value' in ext ? { ...(ext.value ?? {}) } : { ...(isObj(ext) ? ext : {}) };
  value[name] = form;
  out.extensions.forms = { tag: 'forms', value };
  return out;
}

/**
 * Schema YAML text with one form replaced, the rest of the text kept as it
 * was (comments and key order included).
 */
export function yamlWithForm(text, name, form) {
  const doc = YAML.parseDocument(String(text ?? ''));
  if (!doc.hasIn(['extensions', 'forms'])) doc.setIn(['extensions', 'forms'], doc.createNode({ tag: 'forms', value: {} }));
  if (!doc.hasIn(['extensions', 'forms', 'value'])) doc.setIn(['extensions', 'forms', 'tag'], 'forms');
  doc.setIn(['extensions', 'forms', 'value', name], doc.createNode(form));
  return doc.toString({ lineWidth: 0 });
}

/** The enumerations a slot draws its menu from. */
function slotEnums(schema, slot) {
  const out = [];
  for (const r of [slot?.range, ...(slot?.any_of ?? []).map((x) => x?.range), ...(slot?.exactly_one_of ?? []).map((x) => x?.range)]) {
    if (r && schema?.enums?.[r] && !out.includes(r)) out.push(r);
  }
  return out;
}

/**
 * Where an element of the form is in the tables: { table, index, id, kind }
 * or null. kind: section, question, text, reference, choice, button, message.
 */
export function locate(tables, schema, className, id) {
  if (blank(id)) return null;
  const s = String(id);
  const t = tables ?? {};
  if (s === FORM_ID) return { table: 'details', index: 0, id: s, kind: 'form' };
  if (s.startsWith('rule:')) {
    const g = ruleGroups(t.rules).find((x) => String(x.rows[0].name) === s.slice(5));
    return g ? { table: 'rules', index: g.start, id: s, kind: 'rule', group: g } : null;
  }
  const find = (table, pred) => (t[table] ?? []).findIndex(pred);
  if (s.startsWith('finished:')) {
    const q = s.slice('finished:'.length);
    const i = find('items', (r) => r.name === q);
    return i < 0 ? null : { table: 'items', index: i, id: s, kind: 'button', question: q };
  }
  let i = find('messages', (r) => String(r.id) === s);
  if (i >= 0) return { table: 'messages', index: i, id: s, kind: 'message' };
  i = find('sections', (r) => r.name === s);
  if (i >= 0) return { table: 'sections', index: i, id: s, kind: 'section' };
  i = find('items', (r) => r.name === s);
  if (i >= 0) return { table: 'items', index: i, id: s, kind: t.items[i].kind || 'question' };
  const eq = s.indexOf('=');
  if (eq > 0) {
    const q = s.slice(0, eq);
    const value = s.slice(eq + 1);
    const attr = schema?.classes?.[className]?.attributes?.[q];
    const enums = slotEnums(schema, attr);
    i = find('values', (r) => enums.includes(r.enum) && String(r.value) === value);
    if (i >= 0) return { table: 'values', index: i, id: s, kind: 'choice', question: q };
  }
  return null;
}

/** The element id of a table row (the reverse of locate). */
export function rowId(tables, table, index, schema, className) {
  const r = tables?.[table]?.[index];
  if (!r) return null;
  if (table === 'messages') return String(r.id);
  if (table === 'sections' || table === 'items') return r.name ? String(r.name) : null;
  if (table === 'values') {
    // The first question of the class whose menu this is.
    const attrs = schema?.classes?.[className]?.attributes ?? {};
    const q = Object.keys(attrs).find((n) => slotEnums(schema, attrs[n]).includes(r.enum));
    return q ? `${q}=${r.value}` : null;
  }
  return null;
}

/** New tables with one cell changed. */
export function setCell(tables, table, index, field, value) {
  if (table === 'details') return setDetail(tables, field, value);
  const rows = [...(tables[table] ?? [])];
  if (!rows[index]) return tables;
  rows[index] = { ...rows[index], [field]: value };
  return { ...tables, [table]: rows };
}

/**
 * New tables with an element renamed (a section, text block, reference or
 * message), and every place that names it: sections' parents, items'
 * sections, help links, and rules' conditions, actions and triggers.
 * Returns the tables unchanged when the new name is not a valid id or is
 * taken. Questions are the table's fields and are renamed in Schema Builder.
 */
export function renameId(tables, from, to) {
  const a = String(from ?? '');
  const b = String(to ?? '').trim();
  if (!a || !b || a === b || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(b)) return tables;
  if (freeName(tables, b) !== b) return tables;
  const swap = (v) => joinIds(ids(v).map((x) => (x === a ? b : x)));
  const swapOne = (v) => (String(v ?? '') === a ? b : v);
  return {
    ...tables,
    // Kept so the form's own translations (locales) follow the new name, in tablesToForm.
    renames: [...(tables.renames ?? []), [a, b]],
    sections: (tables.sections ?? []).map((r) => ({ ...r, name: swapOne(r.name), parent: swapOne(r.parent) })),
    items: (tables.items ?? []).map((r) => ({ ...r, name: (r.kind || 'question') === 'question' ? r.name : swapOne(r.name), section: swapOne(r.section), help: swap(r.help) })),
    values: (tables.values ?? []).map((r) => ({ ...r, help: swap(r.help) })),
    messages: (tables.messages ?? []).map((r) => ({ ...r, id: swapOne(r.id) })),
    rules: (tables.rules ?? []).map((r) => {
      const out = { ...r, question: swapOne(r.question), triggers: swap(r.triggers) };
      for (const k of RULE_ACTIONS) out[k] = swap(r[k]);
      return out;
    }),
  };
}

/**
 * Can question `q` be embedded after a choice of question `target`? Not in
 * itself, not in a question with no menu, and not in one of its own
 * follow-ups (that would loop).
 */
export function canEmbed(tables, q, target, menus = null) {
  const items = tables?.items ?? [];
  const row = (n) => items.find((r) => r.name === n && (r.kind || 'question') === 'question');
  if (!q || !target || q === target || !row(q) || !row(target)) return false;
  if (menus && !(menus.valuesOf.get(target) ?? []).length) return false;
  for (let cur = target, n = 0; cur && n < 100; n++) {
    if (cur === q) return false;
    cur = String(row(cur)?.follows ?? '') || null;
  }
  return true;
}

/**
 * Can question `q` be placed just before or after question `target`? Only in
 * its own section (a question's section is its field's slot group). Next to
 * an embedded question it is embedded after the same answer, so that has to
 * be allowed too.
 */
export function canPlace(tables, q, target, menus = null) {
  const items = tables?.items ?? [];
  const row = (n) => items.find((r) => r.name === n && (r.kind || 'question') === 'question');
  const a = row(q);
  const b = row(target);
  if (!a || !b || q === target) return false;
  if ((a.section ?? '') !== (b.section ?? '')) return false;
  if (b.follows) return canEmbed(tables, q, String(b.follows), menus);
  return true;
}

/**
 * New tables with question `q` placed just before or after question `target`
 * (where: 'before' | 'after'): in its section's order, or, next to an
 * embedded question, embedded after the same answer.
 */
export function placeItem(tables, q, target, where = 'before') {
  if (!canPlace(tables, q, target)) return tables;
  const rows = [...tables.items];
  const i = rows.findIndex((r) => r.name === q && (r.kind || 'question') === 'question');
  const moved = { ...rows[i] };
  const b = rows.find((r) => r.name === target && (r.kind || 'question') === 'question');
  moved.follows = b.follows ?? '';
  moved.follows_value = b.follows ? b.follows_value ?? '' : '';
  rows.splice(i, 1);
  const j = rows.indexOf(b);
  rows.splice(where === 'after' ? j + 1 : j, 0, moved);
  return { ...tables, items: rows };
}

/** New tables with question `q` embedded after `target`'s choice `value` (or no longer embedded, with no target). */
export function embed(tables, q, target = '', value = '') {
  const i = (tables.items ?? []).findIndex((r) => r.name === q && (r.kind || 'question') === 'question');
  if (i < 0) return tables;
  return setCell(setCell(tables, 'items', i, 'follows', target || ''), 'items', i, 'follows_value', target ? value : '');
}

/**
 * New tables with a menu value picked (or unpicked) for when the form opens,
 * for its question alone (the question's Selected at start), so a menu that
 * several questions share can start differently in each. For a question that
 * takes one answer, picking a value takes the pick off its other values.
 */
export function toggleDefault(tables, schema, className, choiceId) {
  const s = String(choiceId ?? '');
  const eq = s.indexOf('=');
  if (eq <= 0) return tables;
  const q = s.slice(0, eq);
  const value = s.slice(eq + 1);
  const i = (tables.items ?? []).findIndex((r) => r.name === q && (r.kind || 'question') === 'question');
  if (i < 0) return tables;
  const cur = ids(tables.items[i].selected);
  const on = !cur.includes(value);
  const single = !schema?.classes?.[className]?.attributes?.[q]?.multivalued;
  const next = on ? (single ? [value] : [...cur, value]) : cur.filter((x) => x !== value);
  return setCell(tables, 'items', i, 'selected', joinIds(next));
}

/** New tables with a question's menu value left off the form (or put back): its Omitted choices. */
export function toggleOmitChoice(tables, choiceId, on) {
  const s = String(choiceId ?? '');
  const eq = s.indexOf('=');
  if (eq <= 0) return tables;
  const q = s.slice(0, eq);
  const value = s.slice(eq + 1);
  const i = (tables.items ?? []).findIndex((r) => r.name === q && (r.kind || 'question') === 'question');
  if (i < 0) return tables;
  const cur = ids(tables.items[i].omit_choices);
  const next = on ? [...new Set([...cur, value])] : cur.filter((x) => x !== value);
  return setCell(tables, 'items', i, 'omit_choices', joinIds(next));
}

/** New tables with an id added to (or taken from) a multi-id cell. */
export function linkId(tables, table, index, field, id, on = true) {
  const r = tables[table]?.[index];
  if (!r) return tables;
  const cur = ids(r[field]);
  const next = on ? [...cur, String(id)] : cur.filter((x) => x !== String(id));
  return setCell(tables, table, index, field, joinIds(next));
}

/**
 * New tables with a section's questions back in the schema's order (the
 * class's slot order): the rows the section's questions hold are refilled in
 * that order, so text blocks and references keep their places.
 */
export function resetQuestionOrder(tables, schema, className, section) {
  const rows = [...(tables.items ?? [])];
  const at = rows.map((r, i) => [r, i]).filter(([r]) => (r.section ?? '') === (section ?? '') && (r.kind || 'question') === 'question');
  const rank = new Map(Object.keys(schema?.classes?.[className]?.attributes ?? {}).map((n, i) => [n, i]));
  const sorted = at.map(([r]) => r).sort((a, b) => (rank.get(a.name) ?? Infinity) - (rank.get(b.name) ?? Infinity));
  if (sorted.every((r, k) => r === at[k][0])) return tables;
  at.forEach(([, i], k) => { rows[i] = sorted[k]; });
  return { ...tables, items: rows };
}

/**
 * Whether the outline can drop `name` just before or after `target`: two
 * questions as canPlace says; a text block or reference next to any row,
 * in any section, that isn't embedded in a question, or onto a section (to
 * go first in it); a section next to another section with the same parent.
 */
export function canDropInOutline(tables, name, target, menus = null) {
  if (!name || !target || name === target) return false;
  const items = tables?.items ?? [];
  const sections = tables?.sections ?? [];
  const item = (n) => items.find((r) => r.name === n);
  const a = item(name);
  const b = item(target);
  if (a && b) {
    const aq = (a.kind || 'question') === 'question';
    const bq = (b.kind || 'question') === 'question';
    if (aq && bq) return canPlace(tables, name, target, menus);
    // A question next to a text block or reference of its own section (it keeps
    // to its slot group's section; an embedded one moves among its choice's).
    if (aq) return !a.follows && (a.section ?? '') === (b.section ?? '');
    return !b.follows;
  }
  const s = (n) => sections.find((r) => r.name === n);
  // A text block or reference onto a section: first in that section.
  if (a && (a.kind || 'question') !== 'question') return !!s(target);
  const sa = s(name);
  const sb = s(target);
  return !!(sa && sb && (sa.parent ?? '') === (sb.parent ?? ''));
}

/** New tables with `name` moved just before or after `target` in the outline (see canDropInOutline). */
export function dropInOutline(tables, name, target, where = 'before', menus = null) {
  if (!canDropInOutline(tables, name, target, menus)) return tables;
  const items = tables.items ?? [];
  const a = items.find((r) => r.name === name);
  const b0 = items.find((r) => r.name === target);
  if (a && (a.kind || 'question') === 'question' && (b0?.kind || 'question') === 'question') return placeItem(tables, name, target, where);
  if (a) {
    // A text block or reference: next to the target row, in the target's section; onto a section, first in it.
    const rows = [...items];
    const i = rows.findIndex((r) => r.name === name);
    const [row] = rows.splice(i, 1);
    const b = rows.find((r) => r.name === target);
    if (b) {
      const j = rows.indexOf(b);
      rows.splice(where === 'after' ? j + 1 : j, 0, { ...row, section: b.section ?? '' });
    } else {
      const first = rows.findIndex((r) => (r.section ?? '') === target);
      rows.splice(first < 0 ? rows.length : first, 0, { ...row, section: target });
    }
    return { ...tables, items: rows };
  }
  const rows = [...tables.sections];
  const i = rows.findIndex((r) => r.name === name);
  const [moved] = rows.splice(i, 1);
  const j = rows.findIndex((r) => r.name === target);
  rows.splice(where === 'after' ? j + 1 : j, 0, moved);
  return { ...tables, sections: rows };
}

/** New tables with an items row moved up (-1) or down (+1) within its section. */
export function moveItem(tables, index, delta) {
  const rows = [...(tables.items ?? [])];
  const r = rows[index];
  if (!r) return tables;
  let j = index + delta;
  while (j >= 0 && j < rows.length && (rows[j].section ?? '') !== (r.section ?? '')) j += delta;
  if (j < 0 || j >= rows.length) return tables;
  rows.splice(index, 1);
  rows.splice(j, 0, r);
  return { ...tables, items: rows };
}

/** A name not yet used by any element of the form. */
export function freeName(tables, stem) {
  const used = new Set([
    ...(tables.sections ?? []).map((r) => r.name),
    ...(tables.items ?? []).map((r) => r.name),
    ...(tables.messages ?? []).map((r) => String(r.id)),
    ...ruleGroups(tables.rules).map((g) => g.rows[0].name),
  ].filter(Boolean).map(String));
  const base = String(stem).replace(/[^A-Za-z0-9_.-]/g, '_') || 'item';
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
}

const emptyItem = (section, kind, name) => ({
  section, kind, name, title: '', content: '', widget: '', follows: '', follows_value: '', initially: '',
  finish_button: '', help: '', required: false, placeholder: '', rows: '', cols: '', description: '', see_also: '', omit: false,
});

/** New tables with a text block (or reference) after items row `after`, or at the end of `section`. */
export function addText(tables, { section = '', after = -1, kind = 'text' } = {}) {
  const rows = [...(tables.items ?? [])];
  const name = freeName(tables, kind === 'reference' ? 'reference' : 'text');
  const row = emptyItem(section, kind, name);
  if (kind === 'text') row.content = '<p>New text</p>';
  else row.title = 'New reference';
  let at = after >= 0 ? after + 1 : -1;
  if (at < 0) {
    const last = rows.map((r, i) => [r, i]).filter(([r]) => (r.section ?? '') === section).pop();
    at = last ? last[1] + 1 : rows.length;
  }
  rows.splice(at, 0, row);
  return { tables: { ...tables, items: rows }, index: at, name };
}

/** New tables with a section added (under `parent` when given). */
export function addSection(tables, { parent = '', title = 'New section', after = null } = {}) {
  const name = freeName(tables, 'section');
  const rows = [...(tables.sections ?? [])];
  let at = rows.length;
  // After a section: next to it, at its level, past its own parts. After the
  // form itself: first among the top-level sections. Otherwise at the end.
  if (after === FORM_ID) {
    parent = '';
    const first = rows.findIndex((r) => !(r.parent ?? ''));
    at = first < 0 ? rows.length : first;
  } else if (after) {
    const i = rows.findIndex((r) => r.name === after);
    if (i >= 0) {
      parent = rows[i].parent ?? '';
      const within = new Set([after]);
      at = i + 1;
      for (let j = i + 1; j < rows.length; j++) {
        if (!within.has(rows[j].parent ?? '')) continue;
        within.add(rows[j].name);
        at = j + 1;
      }
    }
  }
  const row = { name, parent, title, section_type: '', initially: '', parts_as_pages: false, submit_button: '', content: '' };
  rows.splice(at, 0, row);
  return { tables: { ...tables, sections: rows }, index: at, name };
}

/** New tables with a question moved to another section (at its end). */
export function moveToSection(tables, index, section) {
  const rows = [...(tables.items ?? [])];
  const r = rows[index];
  if (!r) return tables;
  rows.splice(index, 1);
  const last = rows.map((x, i) => [x, i]).filter(([x]) => (x.section ?? '') === section).pop();
  rows.splice(last ? last[1] + 1 : rows.length, 0, { ...r, section });
  return { ...tables, items: rows };
}

/**
 * New tables with a text block or reference removed. A question stays: it is
 * one of the table's fields (tick Omit to leave it off the form).
 */
export function removeItem(tables, index) {
  const r = tables.items?.[index];
  if (!r || (r.kind || 'question') === 'question') return tables;
  const rows = tables.items.filter((_, i) => i !== index);
  return { ...tables, items: rows };
}

/** New tables with a message added. Returns { tables, index, id }. */
export function addMessage(tables, { style = 'info', content = '<p>New message</p>' } = {}) {
  const id = freeName(tables, style === 'document' ? 'document' : 'help');
  const row = { id, type: style === 'document' ? 'document' : 'help', style, title: '', content };
  const messages = [...(tables.messages ?? []), row];
  return { tables: { ...tables, messages }, index: messages.length - 1, id };
}

/** New tables with a message removed, and every link to it. */
export function removeMessage(tables, index) {
  const m = tables.messages?.[index];
  if (!m) return tables;
  const id = String(m.id);
  const drop = (v) => joinIds(ids(v).filter((x) => x !== id));
  return {
    ...tables,
    messages: tables.messages.filter((_, i) => i !== index),
    items: (tables.items ?? []).map((r) => (ids(r.help).includes(id) ? { ...r, help: drop(r.help) } : r)),
    values: (tables.values ?? []).map((r) => (ids(r.help).includes(id) ? { ...r, help: drop(r.help) } : r)),
    rules: (tables.rules ?? []).map((r) => (ids(r.show).includes(id) || ids(r.hide).includes(id) ? { ...r, show: drop(r.show), hide: drop(r.hide) } : r)),
  };
}

const emptyRuleRow = (name = '') => ({
  name, description: '', question: '', test: '', values: '', ...Object.fromEntries(RULE_ACTIONS.map((a) => [a, ''])), triggers: '',
});

/** New tables with a rule added at the end, testing `question`. Returns { tables, start }. */
export function addRule(tables, { question = '', test = 'equals', values = '', stem = 'rule' } = {}) {
  const name = freeName(tables, stem);
  const rows = [...(tables.rules ?? []), { ...emptyRuleRow(name), question, test: question ? test : '', values }];
  return { tables: { ...tables, rules: rows }, start: rows.length - 1, name };
}

/** New tables with a condition row added to the rule starting at `start` ("and", or an "or" alternative). */
export function addCondition(tables, start, { or = false } = {}) {
  const g = ruleGroups(tables.rules).find((x) => x.start === start);
  if (!g) return tables;
  const rows = [...tables.rules];
  rows.splice(g.end + 1, 0, emptyRuleRow(or ? 'or' : ''));
  return { ...tables, rules: rows };
}

/** New tables with one condition row removed (never the rule's first row). */
export function removeCondition(tables, index) {
  const g = ruleGroups(tables.rules).find((x) => index > x.start && index <= x.end);
  if (!g) return tables;
  return { ...tables, rules: tables.rules.filter((_, i) => i !== index) };
}

/** New tables with the rule starting at `start` removed. */
export function removeRule(tables, start) {
  const g = ruleGroups(tables.rules).find((x) => x.start === start);
  if (!g) return tables;
  return { ...tables, rules: tables.rules.filter((_, i) => i < g.start || i > g.end) };
}

/**
 * The rules that concern an element, as { tests: [group], acts: [group] }:
 * rules whose conditions test it (or one of its menu values, or its button),
 * and rules whose actions set, clear, show, hide, enable or disable it.
 * `id` is the element id; for a question its choices and button count too.
 */
export function rulesFor(tables, id, { question = false } = {}) {
  const name = String(id ?? '');
  const mine = (n) => n === name || (question && (n.startsWith(`${name}=`) || n === `finished:${name}`));
  const tests = [];
  const acts = [];
  for (const g of ruleGroups(tables?.rules)) {
    let t = false;
    let a = false;
    for (const r of g.rows) {
      const q = String(r.question ?? '').trim();
      if (q && (mine(q) || ids(r.values).some((v) => mine(`${q}=${v}`)))) t = true;
      for (const k of [...RULE_ACTIONS, 'triggers']) if (ids(r[k]).some(mine)) (k === 'triggers' ? (t = true) : (a = true));
    }
    if (t) tests.push(g);
    if (a) acts.push(g);
  }
  return { tests, acts };
}

/** The messages an element links to (its help) and the ones rules about it show. */
export function messagesFor(tables, loc) {
  if (!loc) return [];
  const row = tables[loc.table]?.[loc.index];
  const out = [];
  const add = (id, how) => {
    const i = (tables.messages ?? []).findIndex((m) => String(m.id) === id);
    if (i >= 0 && !out.some((x) => x.index === i)) out.push({ index: i, id, how });
  };
  for (const m of ids(row?.help)) add(m, 'help');
  const { tests } = rulesFor(tables, loc.question ?? loc.id, { question: loc.kind === 'question' });
  for (const g of tests) for (const r of g.rows) for (const m of ids(r.show)) add(m, `shown by rule ${g.rows[0].name}`);
  return out;
}

/** Where a message is used: rows whose help links it, and rules that show or hide it. */
export function messageUses(tables, id, schema, className) {
  const m = String(id);
  const out = [];
  (tables.items ?? []).forEach((r, i) => { if (ids(r.help).includes(m)) out.push({ table: 'items', index: i, id: r.name, label: r.name }); });
  (tables.sections ?? []).forEach((r, i) => { if (ids(r.help).includes(m)) out.push({ table: 'sections', index: i, id: r.name, label: r.name }); });
  (tables.values ?? []).forEach((r, i) => {
    if (ids(r.help).includes(m)) out.push({ table: 'values', index: i, id: rowId(tables, 'values', i, schema, className), label: `${r.enum}: ${r.value}` });
  });
  for (const g of ruleGroups(tables.rules)) {
    if (g.rows.some((r) => ids(r.show).includes(m) || ids(r.hide).includes(m))) out.push({ table: 'rules', index: g.start, id: g.rows[0].name, label: `rule ${g.rows[0].name}` });
  }
  return out;
}

const plain = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const short = (t, n = 60) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** A short label for an element: its name and the start of its wording. */
export function labelOf(tables, id) {
  const loc = locate(tables, null, null, id);
  if (!loc) return String(id);
  const r = tables[loc.table][loc.index];
  const words = short(plain(r.title) || plain(r.content));
  return words ? `${id}: ${words}` : String(id);
}

/**
 * The menus the editor's pickers offer, as lists of { id, label, group }:
 *   messages, sections, questions (any question), choice_questions (questions
 *   with a menu), choices (question=value), show (anything a rule can show:
 *   sections, questions, choices, text, buttons, messages), rule_questions
 *   (anything a rule can test), triggers.
 * valuesOf: question -> its menu values.
 */
export function pickerMenus(tables, schema, className) {
  const t = tables ?? {};
  const valuesOf = new Map();
  for (const c of choiceNames(schema ?? {}, className)) {
    const i = c.indexOf('=');
    const q = c.slice(0, i);
    if (!valuesOf.has(q)) valuesOf.set(q, []);
    valuesOf.get(q).push(c.slice(i + 1));
  }
  const secTitle = (n) => (t.sections ?? []).find((s) => s.name === n)?.title || n || 'Not in a section';
  const order = [...(t.sections ?? []).map((s) => s.name).filter(Boolean)];
  for (const r of t.items ?? []) if (!order.includes(r.section ?? '')) order.push(r.section ?? '');
  const wording = (r) => short(plain(r.content) || r.title || '');
  const out = { messages: [], sections: [], questions: [], choice_questions: [], choices: [], show: [], rule_questions: [], triggers: [], valuesOf };
  for (const s of t.sections ?? []) if (s.name) out.sections.push({ id: s.name, label: s.title ? `${s.name}: ${s.title}` : s.name, group: 'Sections' });
  const buttons = [];
  for (const sec of order) {
    const group = secTitle(sec);
    if (sec) out.show.push({ id: sec, label: `${sec} (the whole section)`, group });
    for (const r of (t.items ?? []).filter((x) => (x.section ?? '') === sec && x.name)) {
      if ((r.kind || 'question') === 'question') {
        const q = { id: r.name, label: wording(r) ? `${r.name}: ${wording(r)}` : r.name, group };
        out.questions.push(q);
        out.show.push(q);
        out.rule_questions.push(q);
        out.triggers.push(q);
        if (valuesOf.has(r.name)) out.choice_questions.push(q);
        for (const v of valuesOf.get(r.name) ?? []) {
          const c = { id: `${r.name}=${v}`, label: `${r.name}=${v}`, group };
          out.choices.push(c);
          out.show.push(c);
          out.triggers.push(c);
        }
        if (r.finish_button) buttons.push(`finished:${r.name}`);
      } else {
        out.show.push({ id: r.name, label: `${r.name} (${r.kind})`, group });
      }
    }
  }
  for (const b of buttons) {
    const x = { id: b, label: b, group: 'Finished response buttons' };
    out.show.push(x);
    out.rule_questions.push(x);
    out.triggers.push(x);
  }
  for (const g of ruleGroups(t.rules)) {
    const n = String(g.rows[0].name ?? '').trim();
    if (n && n.toLowerCase() !== 'or') out.rule_questions.push({ id: n, label: n, group: 'Rules' });
  }
  for (const x of messageOptions(t.messages)) {
    out.messages.push(x);
    out.show.push(x);
  }
  return out;
}

/** Message styles in the order the editor's menus list them. */
export const MESSAGE_STYLE_ORDER = ['info', 'advice', 'alert', 'document'];
const STYLE_GROUP = { info: 'Info', advice: 'Advice', alert: 'Alert', document: 'Document' };

/** A message's style: its own, else document for a document and info for help. */
export const messageStyle = (m) => (MESSAGE_STYLE_ORDER.includes(m?.style) ? m.style : m?.type === 'document' ? 'document' : 'info');

/**
 * The messages as menu entries "id: title", grouped by style (info, advice,
 * alert, document) and alphabetical by title within each group (by id where
 * a message has no title or text).
 */
export function messageOptions(messages) {
  const rows = (messages ?? []).filter((m) => m?.id).map((m) => {
    const words = short(plain(m.title) || plain(m.content));
    const style = messageStyle(m);
    return { id: String(m.id), label: words ? `${m.id}: ${words}` : String(m.id), group: STYLE_GROUP[style], style, key: (words || String(m.id)).toLowerCase() };
  });
  rows.sort((a, b) => MESSAGE_STYLE_ORDER.indexOf(a.style) - MESSAGE_STYLE_ORDER.indexOf(b.style)
    || a.key.localeCompare(b.key) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return rows.map(({ id, label, group }) => ({ id, label, group }));
}

/** The tests a rule condition can use for what it tests. */
export function conditionTests(tables, schema, className, variation, question) {
  const q = String(question ?? '').trim();
  if (!q) return testsFor(null, null, schema ?? {});
  const kind = nameKinds(variation ?? {}, schema, className)(q) ?? 'question';
  return testsFor(kind, schema?.classes?.[className]?.attributes?.[q], schema ?? {});
}

/** The rule groups of the tables (re-exported for the editor). */
export { ruleGroups, RULE_ACTIONS };

/**
 * Element ids for each element the form page shows, read from a click target:
 * a help icon or a Finished response button (data-edit-id), a menu value
 * (c-<slot>=<value>), a question, text block or reference (data-element),
 * else the section around it. Null when the target is none of these.
 */
export function elementIdFrom(target) {
  if (!target?.closest) return null;
  const tagged = target.closest('[data-edit-id]');
  if (tagged) return tagged.getAttribute('data-edit-id');
  const choice = target.closest('.choice[id^="c-"], .option-hit[id^="c-"]');
  if (choice) return choice.id.slice(2);
  const el = target.closest('[data-element]');
  if (el) return el.getAttribute('data-element');
  const sec = target.closest('section[id^="section-"]');
  if (sec) return sec.id.slice('section-'.length);
  return null;
}
