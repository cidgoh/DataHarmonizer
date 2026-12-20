// A form variation (one entry of extensions.forms) as the tables Schema
// Editor's Form tab edits, and back:
//
//   sections  one row per section, parents first
//   items     the questions, text blocks and references of each section in
//             order, follow-up questions under the question they follow,
//             then the class's slots no section places
//   values    one row per menu value of the enumerations the class uses
//   messages  one row per help or document message
//   rules     one row per rule; conditions and actions written as text
//
// tablesToVariation() keeps every setting the tables don't show (status,
// locales, a slot's exclusive_values and so on) from the variation it is given.

import { OPERATORS, list } from './model.js';

const ITEM_SLOT_KEYS = ['prompt', 'widget', 'follows', 'initially', 'finish_button', 'help', 'required', 'placeholder', 'omit'];
const VALUE_KEYS = ['label', 'description', 'exclusive', 'initially', 'selected', 'help'];
export const DELIM = '|';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const truthy = (v) => v === true || (typeof v === 'string' && ['true', 'yes', '1'].includes(v.trim().toLowerCase()));
const joined = (v) => list(v).map(String).join(DELIM);
const split = (v) => (blank(v) ? [] : Array.isArray(v) ? v.map(String) : String(v).split(DELIM).map((x) => x.trim()).filter(Boolean));

/** The class's slots in rank order, from induced attributes. */
function classSlots(schema, className) {
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  return Object.keys(attrs)
    .map((n, i) => [n, i])
    .sort(([a, i], [b, j]) => {
      const x = Number(attrs[a].rank ?? Infinity);
      const y = Number(attrs[b].rank ?? Infinity);
      return x === y ? i - j : x - y;
    })
    .map(([n]) => n);
}

/** Enumerations a slot draws its menu from. */
function slotEnums(schema, slot) {
  const out = [];
  for (const r of [slot?.range, ...(slot?.any_of ?? []).map((x) => x?.range), ...(slot?.exactly_one_of ?? []).map((x) => x?.range)]) {
    if (r && schema?.enums?.[r] && !out.includes(r)) out.push(r);
  }
  return out;
}

/** "slot=value" names of every menu value of the class, for follows and rule menus. */
export function choiceNames(schema, className) {
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const out = [];
  for (const name of classSlots(schema, className)) {
    for (const en of slotEnums(schema, attrs[name])) {
      for (const [key, pv] of Object.entries(schema.enums[en].permissible_values ?? {})) out.push(`${name}=${pv?.text ?? key}`);
    }
  }
  return out;
}

// ---- conditions and actions as text ----------------------------------------

/** A rule condition as one line: "slot=value", "not rule", "age less_than 18". */
export function conditionText(c) {
  if (!isObj(c)) return String(c ?? '').trim();
  const op = String(c.operator ?? 'is_true').trim();
  if (op === 'is_true' || !op) return String(c.subject);
  if (op === 'is_false') return `not ${c.subject}`;
  return `${c.subject} ${op} ${c.value ?? ''}`.trim();
}

/** The reverse of conditionText(). */
export function parseConditionText(t) {
  const s = String(t ?? '').trim();
  const m = s.match(/^(\S+)\s+([a-z_]+)(?:\s+([\s\S]*))?$/);
  if (m && OPERATORS.has(m[2]) && m[2] !== 'is_true' && m[2] !== 'is_false') return { subject: m[1], operator: m[2], value: m[3] ?? '' };
  return s;
}

/** Rule actions as lines "show: a, b". */
export function actionsText(actions) {
  const out = [];
  for (const a of Array.isArray(actions) ? actions : actions ? [actions] : []) {
    if (!isObj(a)) continue;
    if (a.action) out.push(`${a.action}: ${list(a.targets).join(', ')}`);
    else for (const [k, v] of Object.entries(a)) out.push(`${k}: ${list(v).join(', ')}`);
  }
  return out;
}

/** The reverse of actionsText(). */
export function parseActionsText(lines) {
  const out = [];
  for (const line of split(lines)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const action = line.slice(0, i).trim();
    const targets = line.slice(i + 1).split(',').map((x) => x.trim()).filter(Boolean);
    if (action) out.push({ [action]: targets });
  }
  return out;
}

// ---- variation -> tables ------------------------------------------------------

export function variationToTables(variation = {}, schema = {}, className = variation.class) {
  const v = variation ?? {};
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const slotSpec = v.slots ?? {};
  const sections = [];
  const items = [];
  const placed = new Set();

  const questionRow = (name, section) => {
    const o = slotSpec[name] ?? {};
    placed.add(name);
    return {
      section,
      kind: 'question',
      name,
      title: attrs[name]?.title ?? '',
      content: o.prompt ?? '',
      widget: o.widget ?? '',
      follows: o.follows ?? '',
      initially: o.initially ?? '',
      finish_button: o.finish_button === true ? 'Finished response' : o.finish_button ? String(o.finish_button) : '',
      help: joined(o.help),
      required: truthy(o.required),
      placeholder: o.placeholder ?? '',
      see_also: '',
      omit: truthy(o.omit),
    };
  };
  // Follow-ups go right after the question they follow.
  const followers = new Map();
  for (const [name, o] of Object.entries(slotSpec)) {
    if (!o?.follows) continue;
    const parent = String(o.follows).split('=')[0];
    if (!followers.has(parent)) followers.set(parent, []);
    followers.get(parent).push(name);
  }
  const addQuestion = (name, section, depth = 0) => {
    if (placed.has(name) || depth > 20) return;
    items.push(questionRow(name, section));
    for (const f of followers.get(name) ?? []) addQuestion(f, section, depth + 1);
  };

  const walk = (s, parent) => {
    if (!isObj(s)) return;
    const name = s.name ?? `section_${sections.length + 1}`;
    sections.push({
      name,
      parent: parent ?? '',
      title: s.title ?? '',
      section_type: s.section_type ?? '',
      initially: s.initially ?? '',
      parts_as_pages: truthy(s.parts_as_pages),
      submit_button: s.submit_button === true ? 'Submit' : s.submit_button ? String(s.submit_button) : '',
      content: s.description ?? '',
    });
    const childSections = [];
    for (const it of s.items ?? []) {
      if (typeof it === 'string') addQuestion(it, name);
      else if (it?.slot) addQuestion(it.slot, name);
      else if (it?.slot_group) {
        for (const n of classSlots(schema, className)) if (attrs[n]?.slot_group === it.slot_group && !slotSpec[n]?.follows) addQuestion(n, name);
      } else if (it?.text !== undefined) {
        items.push({
          section: name, kind: 'text', name: it.name ?? '', title: it.title ?? '', content: it.text ?? '',
          widget: '', follows: '', initially: it.initially ?? '', finish_button: '', help: joined(it.help),
          required: false, placeholder: '', see_also: '', omit: false,
        });
      } else if (it?.reference) {
        const r = it.reference;
        items.push({
          section: name, kind: 'reference', name: r.id ?? it.name ?? '', title: r.name ?? '', content: r.description ?? '',
          widget: '', follows: '', initially: r.initially ?? '', finish_button: '', help: '',
          required: false, placeholder: '', see_also: r.see_also ?? '', omit: false,
        });
      } else if (it?.section) childSections.push(it.section);
    }
    for (const k of [...childSections, ...(s.sections ?? [])]) walk(k, name);
  };
  for (const s of v.sections ?? []) walk(s, null);
  // Slots no section places (follow-ups are placed under their question).
  for (const n of classSlots(schema, className)) if (!placed.has(n) && !slotSpec[n]?.follows) addQuestion(n, '');
  for (const n of Object.keys(slotSpec)) if (!placed.has(n) && attrs[n]) addQuestion(n, '');

  // Question choices (menu values)
  const values = [];
  const seen = new Set();
  const enumSpec = v.enums ?? {};
  for (const n of classSlots(schema, className)) {
    for (const en of slotEnums(schema, attrs[n])) {
      if (seen.has(en)) continue;
      seen.add(en);
      for (const [key, pv] of Object.entries(schema.enums[en].permissible_values ?? {})) {
        const o = enumSpec[en]?.permissible_values?.[key] ?? {};
        values.push({
          enum: en,
          value: String(pv?.text ?? key),
          title: pv?.title ?? '',
          label: o.label ?? '',
          description: o.description ?? '',
          exclusive: truthy(o.exclusive),
          initially: o.initially ?? '',
          selected: truthy(o.selected),
          help: joined(o.help),
          ordered: truthy(enumSpec[en]?.ordered),
          _key: key,
        });
      }
    }
  }

  const messages = Object.entries(v.messages ?? {}).map(([id, m]) => ({
    id, type: m?.type ?? 'help', title: m?.title ?? '', content: m?.description ?? '',
  }));

  const rules = (v.rules ?? []).map((r, i) => ({
    name: r?.name ?? `rule_${i + 1}`,
    description: r?.description ?? '',
    match: r?.match ?? 'all',
    when: list(r?.when).map(conditionText).join(DELIM),
    then: actionsText(r?.then).join(DELIM),
    else: actionsText(r?.else).join(DELIM),
    triggers: joined(r?.triggers),
  }));

  return { sections, items, values, messages, rules };
}

// ---- tables -> variation ------------------------------------------------------

function setOrDelete(obj, key, value) {
  if (blank(value) || value === false) delete obj[key];
  else obj[key] = value;
}

export function tablesToVariation(tables, base = {}) {
  const out = { ...base };
  const t = tables ?? {};

  // Sections, as a tree in row order
  const byName = new Map();
  const top = [];
  for (const r of t.sections ?? []) {
    if (blank(r.name)) continue;
    const s = { name: String(r.name) };
    setOrDelete(s, 'title', r.title);
    if (r.section_type && r.section_type !== 'questionnaire') s.section_type = r.section_type;
    setOrDelete(s, 'description', r.content);
    if (r.initially && r.initially !== 'visible') s.initially = r.initially;
    if (truthy(r.parts_as_pages)) s.parts_as_pages = true;
    const sb = String(r.submit_button ?? '').trim();
    if (sb) s.submit_button = sb === 'Submit' || sb.toLowerCase() === 'true' ? true : sb;
    byName.set(s.name, { s, parent: r.parent ? String(r.parent) : '' });
  }
  for (const [, { s, parent }] of byName) {
    const p = parent && parent !== s.name ? byName.get(parent) : null;
    if (p) (p.s.sections ??= []).push(s);
    else top.push(s);
  }

  // Items and question settings
  const slots = {};
  for (const [k, v] of Object.entries(base.slots ?? {})) slots[k] = { ...v };
  const seenSlots = new Set();
  for (const r of t.items ?? []) {
    if (blank(r.name) && r.kind === 'question') continue;
    const sec = r.section ? byName.get(String(r.section))?.s : null;
    if (r.kind === 'question') {
      const name = String(r.name);
      seenSlots.add(name);
      const o = slots[name] ?? {};
      setOrDelete(o, 'prompt', r.content);
      setOrDelete(o, 'widget', r.widget);
      setOrDelete(o, 'follows', r.follows);
      setOrDelete(o, 'initially', r.initially && r.initially !== 'visible' ? r.initially : '');
      const fb = String(r.finish_button ?? '').trim();
      setOrDelete(o, 'finish_button', fb === 'Finished response' ? true : fb);
      setOrDelete(o, 'help', split(r.help));
      setOrDelete(o, 'required', truthy(r.required));
      setOrDelete(o, 'placeholder', r.placeholder);
      setOrDelete(o, 'omit', truthy(r.omit));
      if (Object.keys(o).length) slots[name] = o;
      else delete slots[name];
      if (sec && !r.follows && !truthy(r.omit)) (sec.items ??= []).push(name);
    } else if (r.kind === 'text') {
      if (!sec) continue;
      const it = {};
      setOrDelete(it, 'name', r.name);
      setOrDelete(it, 'title', r.title);
      it.text = r.content ?? '';
      if (r.initially && r.initially !== 'visible') it.initially = r.initially;
      setOrDelete(it, 'help', split(r.help));
      (sec.items ??= []).push(it);
    } else if (r.kind === 'reference') {
      if (!sec) continue;
      const ref = {};
      setOrDelete(ref, 'name', r.title);
      setOrDelete(ref, 'description', r.content);
      setOrDelete(ref, 'see_also', r.see_also);
      if (r.initially && r.initially !== 'visible') ref.initially = r.initially;
      setOrDelete(ref, 'id', r.name);
      (sec.items ??= []).push({ reference: ref });
    }
  }
  // Slots dropped from the table lose the settings the table manages.
  for (const name of Object.keys(slots)) {
    if (seenSlots.has(name)) continue;
    for (const k of ITEM_SLOT_KEYS) delete slots[name][k];
    if (!Object.keys(slots[name]).length) delete slots[name];
  }

  // Menu value settings
  const enums = {};
  for (const [en, e] of Object.entries(base.enums ?? {})) enums[en] = { ...e, permissible_values: { ...(e?.permissible_values ?? {}) } };
  for (const r of t.values ?? []) {
    if (blank(r.enum)) continue;
    const key = r._key ?? r.value;
    const e = (enums[r.enum] ??= { permissible_values: {} });
    const o = { ...(e.permissible_values[key] ?? {}) };
    setOrDelete(o, 'label', r.label);
    setOrDelete(o, 'description', r.description);
    setOrDelete(o, 'exclusive', truthy(r.exclusive));
    setOrDelete(o, 'initially', r.initially && r.initially !== 'visible' ? r.initially : '');
    setOrDelete(o, 'selected', truthy(r.selected));
    setOrDelete(o, 'help', split(r.help));
    if (Object.keys(o).length) e.permissible_values[key] = o;
    else delete e.permissible_values[key];
  }
  // "ordered" belongs to the whole enumeration: set when any of its rows has it.
  const orderedEnums = new Map();
  for (const r of t.values ?? []) {
    if (blank(r.enum)) continue;
    orderedEnums.set(r.enum, (orderedEnums.get(r.enum) ?? false) || truthy(r.ordered));
  }
  for (const [en, on] of orderedEnums) {
    if (on) (enums[en] ??= { permissible_values: {} }).ordered = true;
    else if (enums[en]) delete enums[en].ordered;
  }
  for (const [en, e] of Object.entries(enums)) {
    if (!Object.keys(e.permissible_values ?? {}).length) {
      const rest = { ...e };
      delete rest.permissible_values;
      if (Object.keys(rest).length) enums[en] = rest;
      else delete enums[en];
    }
  }

  const messages = {};
  for (const r of t.messages ?? []) {
    if (blank(r.id)) continue;
    const m = { type: r.type || 'help' };
    setOrDelete(m, 'title', r.title);
    m.description = r.content ?? '';
    messages[String(r.id)] = m;
  }

  const rules = [];
  for (const r of t.rules ?? []) {
    if (blank(r.name) && blank(r.when) && blank(r.then)) continue;
    const rule = {};
    setOrDelete(rule, 'name', r.name);
    setOrDelete(rule, 'description', r.description);
    if (r.match && r.match !== 'all') rule.match = r.match;
    setOrDelete(rule, 'triggers', split(r.triggers));
    setOrDelete(rule, 'when', split(r.when).map(parseConditionText));
    setOrDelete(rule, 'then', parseActionsText(r.then));
    setOrDelete(rule, 'else', parseActionsText(r.else));
    rules.push(rule);
  }

  if (top.length) out.sections = top;
  else delete out.sections;
  for (const [k, v] of [['slots', slots], ['enums', enums], ['messages', messages]]) {
    if (Object.keys(v).length) out[k] = v;
    else delete out[k];
  }
  if (rules.length) out.rules = rules;
  else delete out.rules;
  return out;
}

// ---- what relates to one item --------------------------------------------------

/** The names a rule row mentions: condition subjects, action targets and triggers. */
export function ruleNames(row) {
  const out = new Set();
  for (const c of split(row?.when)) {
    const p = parseConditionText(String(c).replace(/^(not\s+|!\s*)/i, ''));
    out.add(typeof p === 'string' ? p : p.subject);
  }
  for (const a of [...parseActionsText(row?.then), ...parseActionsText(row?.else)]) for (const t of Object.values(a)[0]) out.add(t);
  for (const t of split(row?.triggers)) out.add(t);
  return out;
}

/**
 * The rows of the Question choices, Rules and Messages tables that relate to one
 * row of the Questions and text table (or the Sections table): its menu's
 * values, rules that test or act on it or its values, and the messages it,
 * its values and those rules use. Returns { values, rules, messages } as sets
 * of row indexes.
 */
export function related(tables, schema, className, item) {
  const out = { values: new Set(), rules: new Set(), messages: new Set() };
  if (!item?.name) return out;
  const name = String(item.name);
  const isQuestion = !item.kind || item.kind === 'question';
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const enums = isQuestion && item.kind ? slotEnums(schema, attrs[name]) : [];
  const msgIds = new Set(split(item.help));
  (tables.values ?? []).forEach((r, i) => {
    if (enums.includes(r.enum)) {
      out.values.add(i);
      for (const m of split(r.help)) msgIds.add(m);
    }
  });
  const mine = (n) => n === name || (isQuestion && (n.startsWith(`${name}=`) || n === `finished:${name}`));
  (tables.rules ?? []).forEach((r, i) => {
    const names = ruleNames(r);
    if ([...names].some(mine)) {
      out.rules.add(i);
      for (const a of [...parseActionsText(r.then), ...parseActionsText(r.else)]) {
        const [action, targets] = Object.entries(a)[0];
        if (['advice', 'alert', 'info', 'document'].includes(action)) for (const t of targets) msgIds.add(t);
      }
    }
  });
  (tables.messages ?? []).forEach((m, i) => { if (msgIds.has(String(m.id))) out.messages.add(i); });
  return out;
}

export { ITEM_SLOT_KEYS, VALUE_KEYS };
