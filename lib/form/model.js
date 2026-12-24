// Builds a form model from a LinkML schema.
//
// Any DataHarmonizer schema can be shown as a form: one class's slots become
// the questions. With no form overlay, the slots are grouped into sections by
// slot_group, in rank order. A form overlay, stored in the schema as
//
//   extensions:
//     forms:
//       tag: forms
//       value:
//         <variation name>: { ...form content... }
//
// adds what only a form needs: sections with text blocks and references,
// question wording, follow-up questions, "Finished response" buttons,
// exclusive menu values, messages (help, advice, documents) and rules.
// See lib/form/FORM_SETUP_HELP.md for the overlay's keys.
//
// Content is layered: the schema, then the schema's locale overlay
// (extensions.locales.value.<locale>) when a language is picked, then the
// form variation, then the variation's own locales.<locale> part.
//
// Item IDs used by sections, rules and messages:
//   <slot>              a question
//   <slot>=<value>      one menu value of a question (a "choice")
//   finished:<slot>     a question's "Finished response" button
//   <section name>      a section
//   <text name>         a text block or reference in a section
//   <message id>        a message
//   <rule name>         a rule (in rule conditions)

import { applyFormLocale } from './formLocale.js';
import { evaluateIfAbsent } from '../utils/ifabsent';
import { parseCondition, preconditionsToAlternatives, alternativesToNode, conditionLeaves } from './conditions.js';
export { parseCondition };
export const MESSAGE_ACTIONS = new Set(['advice', 'alert', 'info', 'document']);
const STATE_ACTIONS = new Set(['show', 'hide', 'enable', 'disable', 'set', 'clear']);
const ACTIONS = new Set([...STATE_ACTIONS, ...MESSAGE_ACTIONS]);
export const OPERATORS = new Set([
  'is_true', 'is_false', 'equals', 'not_equals', 'less_than', 'at_most', 'greater_than',
  'at_least', 'contains', 'matches', 'count_at_least', 'count_at_most',
]);

// A menu whose values fit on one row of chips is shown as chips; any other
// menu is a pulldown (DataHarmonizer's select or multi-select menu), unless
// the form asks for an option list (widget: list). One row holds about
// ROW_CHARS characters of labels, counting CHIP_PAD for each chip's padding.
// Which Form tab table holds a named item of each kind.
const TABLE_OF_KIND = { message: 'messages', question: 'items', text: 'items', section: 'sections', rule: 'rules', choice: 'values', button: 'items' };

export const CHIP_MAX = 8;
export const ROW_CHARS = 90;
export const CHIP_PAD = 4;

// How a form shows its menus (form setting choices_as):
//   chips_or_menu  chips when the values fit on one row, else a pulldown (default)
//   chips_or_list  chips when the values fit on one row, else radio buttons / checkboxes
//   list           radio buttons / checkboxes everywhere (printable, fill in by pencil)
//   menu           pulldowns everywhere
// A question's own widget setting overrides it.
export const CHOICES_AS = ['chips_or_menu', 'chips_or_list', 'list', 'menu'];

/** Do these menu values fit on one row of chips? */
export function fitsOneRow(choices) {
  if (!choices.length || choices.length > CHIP_MAX) return false;
  if (choices.some((c) => /<[a-z]/i.test(c.label) || c.description || c.help.length || c.depth)) return false;
  return choices.reduce((n, c) => n + String(c.label).length + CHIP_PAD, 0) <= ROW_CHARS;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A value that may be one item or a list, as a list of strings. */
export function list(v) {
  if (v === null || v === undefined || v === '') return [];
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined && x !== '').map((x) => (isObj(x) ? x : String(x).trim()));
  if (isObj(v)) return [v];
  return String(v).split(/[|;]/).map((x) => x.trim()).filter(Boolean);
}

export function bool(v) {
  return v === true || (typeof v === 'string' && ['true', 'yes', '1'].includes(v.trim().toLowerCase()));
}

/** Menu codes compare case-insensitively with spaces read as underscores. */
export function code(v) {
  return v === undefined || v === null ? '' : String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** Objects merge key by key; anything else (lists too) is replaced. */
export function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

/** An extension's value, whether written as {tag, value} or as the value itself. */
function extension(schema, tag) {
  const ext = schema?.extensions?.[tag];
  if (ext === undefined || ext === null) return undefined;
  return isObj(ext) && 'value' in ext && (ext.tag === undefined || ext.tag === tag) ? ext.value : ext;
}

/** The form variations a schema holds, as [{name, title, class}]. */
export function formVariations(schema) {
  const forms = extension(schema, 'forms');
  if (!isObj(forms)) return [];
  return Object.entries(forms).map(([name, f]) => ({ name, title: f?.title || name, class: f?.class }));
}

/** The languages a schema offers through extensions.locales. */
export function schemaLocales(schema) {
  const loc = extension(schema, 'locales');
  return isObj(loc) ? Object.keys(loc) : [];
}

/** Classes that can be shown as a form: those with slots, not the tree root. */
export function formClasses(schema) {
  return Object.entries(schema?.classes ?? {})
    .filter(([, c]) => !c.tree_root && Object.keys(c.attributes ?? {}).length > 0)
    .map(([name, c]) => ({ name, title: c.title || name }));
}

/** The schema with a locale's partial schema laid over it. */
export function localizedSchema(schema, locale) {
  if (!locale) return schema;
  const loc = extension(schema, 'locales')?.[locale];
  if (!isObj(loc)) return schema;
  const out = { ...schema };
  for (const part of ['classes', 'slots', 'enums', 'title', 'description']) {
    if (loc[part] !== undefined) out[part] = deepMerge(schema[part], loc[part]);
  }
  // Class attributes are the induced slots; a locale's slot text applies to them too.
  if (isObj(loc.slots) || isObj(loc.classes)) {
    out.classes = { ...out.classes };
    for (const [cname, cls] of Object.entries(out.classes)) {
      if (!cls?.attributes) continue;
      const attrs = { ...cls.attributes };
      for (const name of Object.keys(attrs)) {
        attrs[name] = deepMerge(deepMerge(attrs[name], loc.slots?.[name] ?? {}), loc.classes?.[cname]?.slot_usage?.[name] ?? {});
      }
      out.classes[cname] = { ...cls, attributes: attrs };
    }
  }
  return out;
}

// ---- slot types ---------------------------------------------------------

const URI_KIND = {
  'xsd:integer': 'integer', 'xsd:int': 'integer', 'xsd:long': 'integer', 'xsd:nonNegativeInteger': 'integer',
  'xsd:positiveInteger': 'integer', 'xsd:decimal': 'decimal', 'xsd:float': 'decimal', 'xsd:double': 'decimal',
  'xsd:date': 'date', 'xsd:dateTime': 'datetime', 'xsd:time': 'time', 'xsd:boolean': 'boolean',
};

/** True when an element's annotations (LinkML {tag, value} or plain) set any of these names. */
function annotated(el, names) {
  const a = el?.annotations;
  if (!isObj(a)) return false;
  return names.some((n) => {
    const v = a[n];
    return bool(isObj(v) && 'value' in v ? v.value : v);
  });
}

const isDateRangeName = (name) => /^date_?range$/i.test(String(name ?? '').replace(/[\s-]/g, ''));

/** The kind of answer a type takes: integer, decimal, date, datetime, time, boolean, daterange, html or text. */
export function typeKind(schema, typeName) {
  let name = typeName;
  for (let i = 0; i < 20 && name; i++) {
    if (isDateRangeName(name)) return 'daterange';
    if (name === 'html') return 'html';
    const t = schema.types?.[name];
    if (!t) return URI_KIND[`xsd:${name}`] ?? (name === 'integer' ? 'integer' : 'text');
    if (t.uri && URI_KIND[t.uri]) return URI_KIND[t.uri];
    if (t.typeof) name = t.typeof;
    else return 'text';
  }
  return 'text';
}

/** The ranges of a slot: its range and those under any_of / exactly_one_of. */
function rangesOf(slot) {
  const out = [];
  if (slot.range) out.push(slot.range);
  for (const key of ['any_of', 'exactly_one_of']) for (const sub of slot[key] ?? []) if (sub?.range) out.push(sub.range);
  return [...new Set(out)];
}

// ---- the model ----------------------------------------------------------

/**
 * Build the form model.
 *   schema     a LinkML schema with induced class attributes (DataHarmonizer's
 *              schema.json, or processYamlSchema() of a schema.yaml)
 *   variation  name of a form in extensions.forms, or none for a plain form
 *   className  the class to show (default: the variation's class, else the first class)
 *   locale     a language from extensions.locales
 */
export function buildFormModel(rawSchema, { variation, className, locale } = {}) {
  const problems = [];
  // where: the Form tab cell a problem belongs to, { table, name, field, ref }.
  const warn = (text, where) => problems.push({ level: 'warning', text, ...(where ? { where } : {}) });
  const schema = localizedSchema(rawSchema, locale);
  const forms = extension(rawSchema, 'forms');
  let spec = {};
  if (variation) {
    if (!isObj(forms) || !isObj(forms[variation])) throw new Error(`The schema has no form named "${variation}".`);
    spec = forms[variation];
    // The form's own translations: sections by name, the rest laid over as it stands.
    if (locale && isObj(spec.locales?.[locale])) spec = applyFormLocale(spec, spec.locales[locale]);
  }
  const clsName = className || spec.class || formClasses(schema)[0]?.name;
  const cls = schema.classes?.[clsName];
  if (!cls) throw new Error(clsName ? `The schema has no class named "${clsName}".` : 'The schema has no class with slots to show as a form.');
  const attributes = cls.attributes ?? {};
  if (!Object.keys(attributes).length) throw new Error(`Class "${clsName}" has no slots.`);
  // A slot group is matched by its name in the schema's own language; a
  // language picked shows its translation (a locale's slot_usage can
  // rename a slot's slot_group, or translate a grouping slot's title).
  const rawAttributes = rawSchema.classes?.[clsName]?.attributes ?? {};
  const groupLabels = new Map(); // slot group -> its title in the language shown
  const groupLabel = (g) => schema.slots?.[g]?.title || groupLabels.get(g) || g;
  const groupOf = (s) => {
    const names = [s?.name, s?.title, ...(s?.items ?? []).map((it) => it?.slot_group)].filter(Boolean);
    return names.find((n) => groupLabels.has(n) || schema.slots?.[n]?.is_grouping_slot) ?? null;
  };

  const items = new Map(); // id -> { kind, row }
  const claim = (id, kind, row) => {
    if (!id) return false;
    if (items.has(id)) {
      problems.push({ level: 'error', text: `"${id}" names a ${items.get(id).kind} and a ${kind}. Names must be unique within a form.`, where: { table: TABLE_OF_KIND[kind], name: id, field: kind === 'message' ? 'id' : 'name', ref: id } });
      return false;
    }
    items.set(id, { kind, row });
    return true;
  };

  // Messages first, so questions can point at them.
  const messages = [];
  for (const [id, m] of Object.entries(spec.messages ?? {})) {
    const type = code(m?.type) || 'help';
    // How a rule's Show presents it: advice, alert, info or document.
    const style = MESSAGE_ACTIONS.has(code(m?.style)) ? code(m.style) : type === 'document' ? 'document' : 'info';
    const row = { id, type, style, title: m?.title ?? '', description: m?.description ?? '' };
    if (claim(id, 'message', row)) messages.push(row);
  }

  // Questions -------------------------------------------------------------
  const slotSpec = spec.slots ?? {};
  const enumSpec = spec.enums ?? {};
  const slotNames = Object.keys(attributes)
    .map((n, i) => [n, i])
    .sort(([a, i], [b, j]) => {
      const x = Number(attributes[a].rank ?? Infinity);
      const y = Number(attributes[b].rank ?? Infinity);
      return x === y ? i - j : x - y;
    })
    .map(([n]) => n);

  const questions = [];
  const choices = [];
  const omittedChoices = new Set(); // question=value ids the form leaves off
  const choicesAs = CHOICES_AS.includes(code(spec.choices_as)) ? code(spec.choices_as) : 'chips_or_menu';
  const missingApart = bool(spec.missing_values_apart);
  if (spec.choices_as && !CHOICES_AS.includes(code(spec.choices_as))) warn(`choices_as "${spec.choices_as}" is not one of ${CHOICES_AS.join(', ')}.`, { table: 'details', field: 'choices_as' });
  for (const name of slotNames) {
    const slot = attributes[name];
    const over = slotSpec[name] ?? {};
    const ranges = rangesOf(slot);
    const enumNames = ranges.filter((r) => schema.enums?.[r]);
    const typeRanges = ranges.filter((r) => !schema.enums?.[r] && !schema.classes?.[r]);
    let kind = typeRanges.length ? typeKind(schema, typeRanges[0]) : enumNames.length ? 'enum' : 'text';
    if (over.widget === 'daterange') kind = 'daterange';
    // A typed answer's box: rows (empty: one line; html text: four) and
    // cols, its width in characters (empty: 12 for numbers, dates and
    // times, 18 for a date and time; the usual width for text). More than one row is a text area.
    // Whole numbers, kept within the Form tab's limits (rows 1 to 20, columns 1 to 120).
    const size = (v, max) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Math.min(Number(v), max) : null);
    const rows = size(over.rows, 20) ?? (kind === 'html' ? 4 : 1);
    // (A date and time, "2026-12-22 16:52", needs 16, so it starts at 18.)
    const cols = size(over.cols, 120) ?? (kind === 'datetime' ? 18 : ['integer', 'decimal', 'date', 'time', 'daterange'].includes(kind) ? 12 : null);
    if ((kind === 'text' || kind === 'html') && rows > 1) kind = 'textarea';
    else if (kind === 'html') kind = 'text';
    const q = {
      id: name,
      slot,
      kind,
      datatype: kind, // the answer's type before menus (boolean, integer ...), for saving
      multivalued: bool(slot.multivalued),
      required: bool(over.required ?? slot.required),
      formRequired: bool(over.required), // required by the form's own setting (shown tinted)
      schemaRequired: bool(slot.required), // required by the schema (the editor's red *)
      recommended: bool(slot.recommended),
      prompt: over.prompt ?? '',
      title: over.title ?? slot.title ?? name,
      // The form's own description overrides the slot's.
      description: over.description || slot.description || '',
      ownDescription: !!over.description,
      // Guidance: the slot's comments (DataHarmonizer's "Guidance"), plain text, one per paragraph.
      guidance: (Array.isArray(slot.comments) ? slot.comments : slot.comments ? [slot.comments] : []).map(String).filter((x) => x.trim()),
      placeholder: over.placeholder ?? '',
      rows,
      cols,
      minimum: over.minimum_value ?? slot.minimum_value,
      maximum: over.maximum_value ?? slot.maximum_value,
      pattern: slot.pattern ?? '',
      help: list(over.help),
      initially: code(over.initially) || 'visible',
      follows: over.follows ? String(over.follows) : '',
      finishButton: over.finish_button === undefined || over.finish_button === false ? null
        : over.finish_button === true ? 'Finished response' : String(over.finish_button),
      widget: code(over.widget),
      // An ordered scale (Likert and the like): never shuffled, only flipped.
      ordered: enumNames.some((en) => bool(enumSpec[en]?.ordered) || annotated(schema.enums[en], ['ordered', 'ordinal', 'likert'])),
      slotGroup: rawAttributes[name]?.slot_group ?? slot.slot_group ?? '',
      choices: [],
      sectionId: null,
    };
    if (q.slotGroup && !groupLabels.has(q.slotGroup)) groupLabels.set(q.slotGroup, slot.slot_group || q.slotGroup);
    if (!claim(name, 'question', q)) continue;
    // Menu values, from each enum in order (a slot may draw on several).
    const exclusiveHere = new Set(list(over.exclusive_values).map(String));
    for (const en of enumNames) {
      const e = schema.enums[en];
      const eOver = enumSpec[en]?.permissible_values ?? {};
      const pvs = Object.entries(e.permissible_values ?? {});
      const depthOf = (key, seen = new Set()) => {
        const parent = e.permissible_values?.[key]?.is_a;
        if (!parent || seen.has(parent) || !e.permissible_values?.[parent]) return 0;
        seen.add(parent);
        return 1 + depthOf(parent, seen);
      };
      for (const [key, pv] of pvs) {
        const value = pv?.text ?? key;
        const o = { ...(eOver[key] ?? {}), ...(over.values?.[key] ?? {}) };
        const id = `${name}=${value}`;
        // Left off this question by the form (its Omitted choices): the value stays in the schema.
        if (bool(over.values?.[key]?.omit)) { omittedChoices.add(id); continue; }
        const c = {
          id,
          question: name,
          value: String(value),
          label: o.label ?? pv?.title ?? String(value),
          description: o.description ?? '',
          depth: depthOf(key),
          exclusive: bool(o.exclusive) || exclusiveHere.has(String(value)),
          help: list(o.help),
          initially: code(o.initially) || 'visible',
          // Picked when the form opens: the question's own setting (slots.<slot>.values), never the menu's.
          selected: bool(over.values?.[key]?.selected),
          enumName: en,
          enumTitle: e.title || en,
          missing: isMissingEnum(en),
        };
        if (claim(id, 'choice', c)) {
          q.choices.push(c);
          choices.push(c);
        }
      }
    }
    if (kind === 'boolean' && !q.choices.length) {
      for (const [value, label] of [['true', 'Yes'], ['false', 'No']]) {
        const c = { id: `${name}=${value}`, question: name, value, label, description: '', depth: 0, exclusive: false, help: [], initially: 'visible', selected: false };
        if (claim(c.id, 'choice', c)) { q.choices.push(c); choices.push(c); }
      }
      q.kind = 'enum';
    }
    if (q.kind === 'boolean') q.kind = 'enum';
    // The slot's LinkML ifabsent default, the starting answer of an empty form.
    const absent = evaluateIfAbsent(slot.ifabsent);
    if (absent !== null) {
      if (q.kind === 'enum') {
        const c = q.choices.find((x) => x.value.toLowerCase() === absent.toLowerCase());
        if (c) c.selected = true;
        else warn(`The default (ifabsent) of "${name}", ${absent}, is not one of its menu values.`, { table: 'items', name, field: 'name' });
      } else q.ifabsent = absent;
    }
    if (enumNames.length && !q.choices.length && kind === 'enum') {
      warn(`The menu of "${name}" (${enumNames.join(', ')}) has no values, so the question can't be answered.`, { table: 'items', name, field: 'name' });
    }
    if (q.finishButton) claim(`finished:${name}`, 'button', { id: `finished:${name}`, question: name, label: q.finishButton });
    // A menu that joins content values with missing-value codes: with
    // missing_values_apart the codes show after "or", and picking one clears
    // the other answers.
    if (q.kind === 'enum' && missingApart && q.choices.some((c) => c.missing) && q.choices.some((c) => !c.missing)) {
      q.missingChoices = q.choices.filter((c) => c.missing);
      for (const c of q.missingChoices) if (q.multivalued) c.exclusive = true;
      q.extraWidget = pickExtraWidget({ choices: q.missingChoices }, choicesAs);
    }
    // A typed answer or one of a menu's values, such as a missing-value code:
    // the menu shows beside the box, as chips or a pulldown.
    if (q.choices.length && q.kind !== 'enum') {
      q.extraChoices = true;
      q.extraWidget = pickExtraWidget(q, choicesAs);
    }
    q.widget = q.kind === 'enum' ? pickWidget(q.missingChoices ? { ...q, choices: q.choices.filter((c) => !c.missing) } : q, choicesAs) : q.widget;
    questions.push(q);
  }
  for (const name of Object.keys(slotSpec)) {
    if (!attributes[name]) warn(`The form has settings for "${name}", which is not a slot of ${clsName}.`, { table: 'items', name, field: 'name' });
  }
  const qById = new Map(questions.map((q) => [q.id, q]));

  // Follow-up questions sit under the menu value they follow.
  const followUps = new Map();
  for (const q of questions) {
    if (!q.follows) continue;
    if (items.get(q.follows)?.kind !== 'choice') {
      warn(`Question "${q.id}" follows "${q.follows}", which is not a menu value (write it as slot=value).`, { table: 'items', name: q.id, field: 'follows' });
      q.follows = '';
      continue;
    }
    if (!followUps.has(q.follows)) followUps.set(q.follows, []);
    followUps.get(q.follows).push(q);
  }
  // Under one choice, in the form's order: their order in the form's slots.
  const slotOrder = new Map(Object.keys(slotSpec).map((n, i) => [n, i]));
  for (const list of followUps.values()) list.sort((a, b) => (slotOrder.get(a.id) ?? Infinity) - (slotOrder.get(b.id) ?? Infinity));

  // Sections ----------------------------------------------------------------
  const sections = [];
  const placed = new Set();
  const autoName = (prefix) => {
    let i = 1;
    while (items.has(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  };
  const place = (q, section) => {
    if (placed.has(q.id)) { warn(`Question "${q.id}" is placed in more than one section; only the first counts.`, { table: 'items', name: q.id, field: 'section' }); return false; }
    if (q.follows) { warn(`Question "${q.id}" follows "${q.follows}", so it is shown there, not in section "${section.id}".`, { table: 'items', name: q.id, field: 'section' }); return false; }
    placed.add(q.id);
    q.sectionId = section.id;
    return true;
  };
  // An omitted question keeps its place in its section but isn't shown.
  const putQuestion = (section, q) => {
    if (bool(slotSpec[q.id]?.omit)) section.omittedCount = (section.omittedCount ?? 0) + 1;
    else section.items.push({ kind: 'question', id: q.id });
  };
  const addSection = (s, parent) => {
    const id = s?.name || autoName('section_');
    // A section for a slot group, titled as the group in the schema's own
    // language, shows the group's translation in the language picked.
    const g = locale ? groupOf(s) : null;
    const rawGroupTitle = g ? rawSchema.slots?.[g]?.title || g : null;
    const translate = g && (!s?.title || s.title === g || s.title === rawGroupTitle);
    const section = {
      id,
      parentId: parent?.id ?? null,
      title: translate ? groupLabel(g) : s?.title ?? '',
      description: translate && !s?.description ? schema.slots?.[g]?.description ?? '' : s?.description ?? '',
      type: code(s?.section_type) || 'questionnaire',
      partsAsPages: bool(s?.parts_as_pages),
      // A Submit button at the section's end: true for "Submit", or a label.
      submitButton: s?.submit_button === undefined || s?.submit_button === false || s?.submit_button === '' ? null
        : s.submit_button === true || String(s.submit_button).toLowerCase() === 'true' ? 'Submit' : String(s.submit_button),
      initially: code(s?.initially) || 'visible',
      items: [], // { kind: 'question'|'text'|'reference', id }
      children: [],
    };
    if (!claim(id, 'section', section)) return null;
    sections.push(section);
    for (const it of s?.items ?? []) {
      if (typeof it === 'string') {
        // A bare name: a question
        const q = qById.get(it);
        if (q) { if (place(q, section)) putQuestion(section, q); } else warn(`Section "${id}" lists "${it}", which is not a slot of ${clsName}.`, { table: 'sections', name: id, field: 'name' });
      } else if (it?.slot) {
        const q = qById.get(it.slot);
        if (q) { if (place(q, section)) putQuestion(section, q); } else warn(`Section "${id}" lists slot "${it.slot}", which is not a slot of ${clsName}.`, { table: 'sections', name: id, field: 'name' });
      } else if (it?.slot_group) {
        const group = questions.filter((q) => q.slotGroup === it.slot_group && !placed.has(q.id) && !q.follows);
        if (!group.length) warn(`Section "${id}" lists slot group "${it.slot_group}", which has no slots left to place.`, { table: 'sections', name: id, field: 'name' });
        for (const q of group) if (place(q, section)) putQuestion(section, q);
      } else if (it?.text !== undefined) {
        const tid = it.name || autoName(`${id}_text_`);
        if (claim(tid, 'text', { id: tid, kind: 'text', title: it.title ?? '', text: it.text, sectionId: id, help: list(it.help), initially: code(it.initially) || 'visible' })) section.items.push({ kind: 'text', id: tid });
      } else if (it?.reference) {
        const r = it.reference;
        const tid = r.id || it.name || autoName(`${id}_ref_`);
        if (claim(tid, 'text', { id: tid, kind: 'reference', name: r.name ?? '', description: r.description ?? '', see_also: r.see_also ?? '', sectionId: id, initially: code(r.initially) || 'visible' })) section.items.push({ kind: 'reference', id: tid });
      } else if (it?.section) {
        const child = addSection(it.section, section);
        if (child) section.children.push(child);
      } else warn(`Section "${id}" has an item that is not a slot, slot_group, text, reference or section.`, { table: 'sections', name: id, field: 'name' });
    }
    for (const k of s?.sections ?? []) {
      const child = addSection(k, section);
      if (child) section.children.push(child);
    }
    // Every question in it omitted, and nothing else: the section is left off too.
    if (!section.items.length && (section.omittedCount || section.children.length) && section.children.every((c) => c.allOmitted)
      && (section.omittedCount || section.children.some((c) => c.allOmitted))) {
      section.allOmitted = true;
      section.initially = 'hidden';
    }
    return section;
  };

  let topSections = [];
  if (Array.isArray(spec.sections) && spec.sections.length) {
    topSections = spec.sections.map((s) => addSection(s, null)).filter(Boolean);
    const loose = questions.filter((q) => !placed.has(q.id) && !q.follows && !bool(slotSpec[q.id]?.omit));
    if (loose.length && spec.unplaced !== 'omit') {
      const s = addSection({ name: autoName('more_questions_'), title: spec.unplaced_title ?? 'More questions' }, null);
      for (const q of loose) if (place(q, s)) s.items.push({ kind: 'question', id: q.id });
      topSections.push(s);
    }
  } else {
    // No sections given: one section per slot_group, in order of first use.
    const groups = new Map();
    for (const q of questions) {
      if (q.follows) continue;
      const g = q.slotGroup || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(q);
    }
    for (const [g, qs] of groups) {
      const title = g ? groupLabel(g) : (groups.size > 1 ? 'Other' : (cls.title || clsName));
      const s = addSection({ name: items.has(g) || !g ? autoName('section_') : g, title, description: g ? schema.slots?.[g]?.description ?? '' : (groups.size === 1 ? cls.description ?? '' : '') }, null);
      for (const q of qs) if (place(q, s)) s.items.push({ kind: 'question', id: q.id });
      topSections.push(s);
    }
  }

  // Rules --------------------------------------------------------------------
  const rules = [];
  (spec.rules ?? []).forEach((r, i) => {
    const id = r?.name || `rule_${i + 1}`;
    const rule = {
      id,
      match: code(r?.match) || 'all',
      triggers: list(r?.triggers).map(String),
      // preconditions (LinkML-style), or an older when / match list
      conditions: isObj(r?.preconditions)
        ? [alternativesToNode(preconditionsToAlternatives(r.preconditions))]
        : list(r?.when).map((c) => parseCondition(c)).filter(Boolean),
      actions: [...parseActions(r?.then, 'then', id, warn), ...parseActions(r?.else, 'else', id, warn)],
    };
    if (claim(id, 'rule', rule)) rules.push(rule);
  });
  const kindOf = (id) => items.get(id)?.kind;
  // An omitted question (and its choices and Finished response button) is
  // kept but not on the form, so what refers to it is pointed out.
  const omittedQuestion = (id) => {
    const s = String(id ?? '');
    const eq = s.indexOf('=');
    const q = s.startsWith('finished:') ? s.slice('finished:'.length) : eq > 0 ? s.slice(0, eq) : s;
    return items.get(q)?.kind === 'question' && bool(slotSpec[q]?.omit) ? q : null;
  };
  const ref = (owner, id, kinds, where) => {
    const k = kindOf(id);
    const at = where ? { ...where, ref: id } : undefined;
    const omitted = k && omittedQuestion(id);
    if (omitted) warn(`${owner} refers to "${id}", but question "${omitted}" is omitted from the form.`, at);
    if (!k && omittedChoices.has(String(id))) warn(`${owner} refers to "${id}", but that choice is omitted from the form.`, at);
    else if (!k) warn(`${owner} refers to "${id}", which is not in the form.`, at);
    else if (kinds && !kinds.includes(k)) warn(`${owner} refers to ${k} "${id}", but expects a ${kinds.join(' or ')}.`, at);
    return !!k && (!kinds || kinds.includes(k));
  };
  for (const rule of rules) {
    for (const c of rule.conditions.flatMap((x) => [...conditionLeaves(x)])) {
      // "age=18" on a question without a menu: an equals test.
      const eq = c.subject.indexOf('=');
      if (!kindOf(c.subject) && eq > 0 && kindOf(c.subject.slice(0, eq)) === 'question') {
        c.value = c.subject.slice(eq + 1);
        c.subject = c.subject.slice(0, eq);
        c.operator = c.operator === 'is_false' ? 'not_equals' : 'equals';
      }
      if (!ref(`Rule "${rule.id}" condition`, c.subject, null, { table: 'rules', name: rule.id, field: 'question' })) c.unknown = true;
      if (!OPERATORS.has(c.operator)) warn(`Rule "${rule.id}" has an unknown operator "${c.operator}".`, { table: 'rules', name: rule.id, field: 'test' });
    }
    // Show on a message: the message, in its own style.
    for (const a of [...rule.actions]) {
      if (a.action !== 'show' && a.action !== 'hide') continue;
      const msgs = a.targets.filter((t) => kindOf(t) === 'message');
      if (!msgs.length) continue;
      a.targets = a.targets.filter((t) => kindOf(t) !== 'message');
      if (a.action === 'hide') { warn(`Rule "${rule.id}" hides message${msgs.length > 1 ? 's' : ''} ${msgs.join(', ')}; messages can only be shown.`, { table: 'rules', name: rule.id, field: 'hide', ref: msgs[0] }); continue; }
      for (const m of msgs) rule.actions.push({ branch: a.branch, action: items.get(m).row.style, targets: [m] });
    }
    for (const a of rule.actions) {
      const expect = MESSAGE_ACTIONS.has(a.action) ? ['message']
        : a.action === 'set' || a.action === 'clear' ? ['choice']
          : ['section', 'question', 'choice', 'text', 'button'];
      a.targets = a.targets.filter((t) => ref(`Rule "${rule.id}" ${a.action}`, t, expect, { table: 'rules', name: rule.id, field: MESSAGE_ACTIONS.has(a.action) ? 'show' : a.action }));
    }
    for (const t of rule.triggers) ref(`Rule "${rule.id}" trigger`, t, null, { table: 'rules', name: rule.id, field: 'triggers' });
  }
  for (const q of questions) for (const m of q.help) ref(`Question "${q.id}" help`, m, ['message'], { table: 'items', name: q.id, field: 'help' });
  for (const c of choices) for (const m of c.help) ref(`Value "${c.id}" help`, m, ['message'], { table: 'values', name: c.id, field: 'help' });

  const statusIds = list(spec.status).map(String).filter((id) => ref('Form status', id, ['choice']));

  const row = (id) => items.get(id)?.row;
  return {
    schema,
    className: clsName,
    variation: variation ?? null,
    locale: locale ?? null,
    form: {
      name: variation || clsName,
      title: spec.title ?? cls.title ?? clsName,
      description: spec.description ?? '',
      version: spec.version ?? schema.version ?? '',
      schemaName: schema.name ?? '',
      randomizeQuestions: bool(spec.randomize_questions),
      randomizeChoices: bool(spec.randomize_choices),
      // Typed answers that also take a menu value (a missing-value code):
      // the box and a pulldown of the menu on one line.
      menuBesideInput: bool(spec.menu_beside_input),
      // A "?" on each question with guidance (its slot's comments).
      showGuidance: bool(spec.show_guidance),
      missingValuesApart: missingApart,
      choicesAs,
    },
    items,
    kindOf,
    row,
    sections,
    topSections,
    questions,
    choices,
    messages,
    rules,
    statusIds,
    followUps: (choiceId) => followUps.get(choiceId) ?? [],
    questionOf: (id) => {
      const r = row(id);
      return r?.question ?? null;
    },
    /** The item that contains an item: a value's question, a question's section or followed value, a section's parent. */
    parentOf: (id) => {
      const r = row(id);
      switch (kindOf(id)) {
        case 'choice': return r.question;
        case 'button': return r.question;
        case 'question': return r.follows || r.sectionId;
        case 'text': return r.sectionId;
        case 'section': return r.parentId;
        default: return null;
      }
    },
    problems,
  };
}

function pickWidget(q, choicesAs = 'chips_or_menu') {
  if (['chips', 'list', 'menu'].includes(q.widget)) return q.widget;
  if (choicesAs === 'list' || choicesAs === 'menu') return choicesAs;
  if (fitsOneRow(q.choices)) return 'chips';
  if (choicesAs === 'chips_or_list') return 'list';
  // A pulldown can't show a value's help button or hint, so those menus are listed.
  if (q.choices.some((c) => c.help.length || c.description)) return 'list';
  return 'menu';
}

/** A missing-value menu, by its name: NullValueMenu, null_value_list, MissingValues ... */
export function isMissingEnum(name) {
  return /null[\s_-]*value|missing/i.test(String(name ?? ''));
}

/** How a typed answer's own menu (a missing-value code) shows: chips, list or menu. */

function pickExtraWidget(q, choicesAs = 'chips_or_menu') {
  if (choicesAs === 'list' || choicesAs === 'menu') return choicesAs;
  if (fitsOneRow(q.choices)) return 'chips';
  return choicesAs === 'chips_or_list' ? 'list' : 'menu';
}

/** Rule actions: a list of { show: [ids] } maps, or of { action, targets }. */
function parseActions(v, branch, ruleId, warn) {
  const out = [];
  for (const a of Array.isArray(v) ? v : v ? [v] : []) {
    if (!isObj(a)) { warn(`Rule "${ruleId}" has an action that is not a map.`, { table: 'rules', name: ruleId, field: 'name' }); continue; }
    if (a.action) {
      const action = code(a.action);
      if (!ACTIONS.has(action)) { warn(`Rule "${ruleId}" has an unknown action "${a.action}".`, { table: 'rules', name: ruleId, field: 'name' }); continue; }
      out.push({ branch, action, targets: list(a.targets).map(String) });
      continue;
    }
    for (const [k, targets] of Object.entries(a)) {
      const action = code(k);
      if (!ACTIONS.has(action)) { warn(`Rule "${ruleId}" has an unknown action "${k}".`, { table: 'rules', name: ruleId, field: 'name' }); continue; }
      out.push({ branch, action, targets: list(targets).map(String) });
    }
  }
  return out;
}
