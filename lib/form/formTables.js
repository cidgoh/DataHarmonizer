// A form variation (one entry of extensions.forms) as the tables Schema
// Editor's Form tab edits, and back:
//
//   sections  one row per section, parents first
//   items     the questions, text blocks and references of each section in
//             order, follow-up questions under the question they follow,
//             then the class's slots no section places
//   values    one row per menu value of the enumerations the class uses
//   messages  one row per help or document message
//   rules     one row per condition: a rule's first row has its name and
//             actions; rows under it with a blank name are more conditions
//             (all must hold); a row named "or" starts an alternative
//
// tablesToVariation() keeps every setting the tables don't show (status,
// locales, a slot's exclusive_values and so on) from the variation it is given.

import { list } from './model.js';
import {
  TESTS, preconditionsToAlternatives, legacyToAlternatives, negateAlternatives, alternativesToPreconditions,
} from './conditions.js';

export const RULE_ACTIONS = ['set', 'clear', 'show', 'hide', 'enable', 'disable'];
const MESSAGE_STYLES = ['advice', 'alert', 'info', 'document'];
const defaultStyle = (type) => (type === 'document' ? 'document' : 'info');

const ITEM_SLOT_KEYS = ['prompt', 'description', 'widget', 'follows', 'initially', 'finish_button', 'help', 'required', 'placeholder', 'rows', 'cols', 'omit'];
// A menu value's "selected" (picked when the form opens) belongs to each
// question, in slots.<slot>.values.<value>.selected, since one menu can serve
// several questions (country of birth, country of residence ...). The
// Questions table shows it as the question's Selected at start.
const VALUE_KEYS = ['label', 'description', 'exclusive', 'initially', 'help'];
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

// ---- rule conditions ------------------------------------------------------------

/**
 * What a name in a rule condition is: 'question' (a slot of the class),
 * 'rule', 'button' (finished:slot), 'section' or 'text', or null.
 */
export function nameKinds(variation, schema, className) {
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const kinds = new Map();
  for (const r of variation?.rules ?? []) if (r?.name) kinds.set(String(r.name), 'rule');
  const walk = (sec) => {
    if (!isObj(sec)) return;
    if (sec.name) kinds.set(String(sec.name), 'section');
    for (const it of sec.items ?? []) {
      if (isObj(it?.text) && it.text.name) kinds.set(String(it.text.name), 'text');
      if (isObj(it?.reference) && it.reference.id) kinds.set(String(it.reference.id), 'text');
      if (isObj(it?.section)) walk(it.section);
    }
    for (const c of sec.sections ?? []) walk(c);
  };
  for (const sec of variation?.sections ?? []) walk(sec);
  return (n) => {
    const name = String(n ?? '');
    if (attrs[name]) return 'question';
    if (name.startsWith('finished:')) return 'button';
    return kinds.get(name) ?? null;
  };
}

/** The tests the Rules table offers for a condition on this name. */
export function testsFor(kind, slot, schema) {
  if (kind === 'question') {
    const tests = slot && !slotEnums(schema, slot).length ? TESTS.typed : TESTS.question;
    return slot?.multivalued ? [...tests, ...TESTS.multivalued] : tests;
  }
  return TESTS[kind] ?? [...TESTS.question, ...TESTS.rule];
}


// ---- variation -> tables ------------------------------------------------------

export function variationToTables(variation = {}, schema = {}, className = variation.class) {
  const v = variation ?? {};
  const attrs = schema?.classes?.[className]?.attributes ?? {};
  const slotSpec = v.slots ?? {};
  const sections = [];
  const items = [];
  const placed = new Set();

  // The values a question has picked when the form opens, or leaves off (its own settings).
  const ownValues = (name, flag) => {
    const own = slotSpec[name]?.values ?? {};
    const out = [];
    for (const en of slotEnums(schema, attrs[name])) {
      for (const [key, pv] of Object.entries(schema.enums[en].permissible_values ?? {})) {
        if (truthy(own[key]?.[flag])) out.push(String(pv?.text ?? key));
      }
    }
    return out.join(DELIM);
  };
  const questionRow = (name, section) => {
    const o = slotSpec[name] ?? {};
    placed.add(name);
    return {
      section,
      kind: 'question',
      name,
      title: attrs[name]?.title ?? '',
      content: o.prompt ?? '',
      description: o.description ?? '',
      widget: o.widget ?? '',
      // follows is stored as question=value; the table shows the two apart.
      follows: String(o.follows ?? '').split('=')[0],
      follows_value: String(o.follows ?? '').includes('=') ? String(o.follows).slice(String(o.follows).indexOf('=') + 1) : '',
      initially: o.initially ?? '',
      selected: ownValues(name, 'selected'),
      omit_choices: ownValues(name, 'omit'),
      finish_button: o.finish_button === true ? 'Finished response' : o.finish_button ? String(o.finish_button) : '',
      help: joined(o.help),
      // Whether the form requires an answer: its own setting, else the slot's.
      required: o.required !== undefined && o.required !== null && o.required !== '' ? truthy(o.required) : truthy(attrs[name]?.required),
      placeholder: o.placeholder ?? '',
      rows: o.rows ?? '',
      cols: o.cols ?? '',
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
          widget: '', follows: '', follows_value: '', initially: it.initially ?? '', selected: '', omit_choices: '', finish_button: '', help: joined(it.help),
          required: false, placeholder: '', rows: '', cols: '', description: '', see_also: '', omit: false,
        });
      } else if (it?.reference) {
        const r = it.reference;
        items.push({
          section: name, kind: 'reference', name: r.id ?? it.name ?? '', title: r.name ?? '', content: r.description ?? '',
          widget: '', follows: '', follows_value: '', initially: r.initially ?? '', selected: '', omit_choices: '', finish_button: '', help: '',
          required: false, placeholder: '', rows: '', cols: '', description: '', see_also: r.see_also ?? '', omit: false,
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
          help: joined(o.help),
          ordered: truthy(enumSpec[en]?.ordered),
          _key: key,
        });
      }
    }
  }

  // Rules: one row per condition, actions on the rule's first row.
  const kindOf = nameKinds(v, schema, className);
  const styleVotes = new Map(); // message -> Map(style -> count), from older advice/alert/info/document actions
  const notes = [];
  const actionCells = (acts) => {
    const out = Object.fromEntries(RULE_ACTIONS.map((k) => [k, []]));
    for (const a of Array.isArray(acts) ? acts : acts ? [acts] : []) {
      if (!isObj(a)) continue;
      const pairs = a.action ? [[a.action, a.targets]] : Object.entries(a);
      for (const [k, targets] of pairs) {
        const key = String(k).trim().toLowerCase();
        if (RULE_ACTIONS.includes(key)) out[key].push(...list(targets).map(String));
        else if (MESSAGE_STYLES.includes(key)) {
          for (const m of list(targets).map(String)) {
            out.show.push(m);
            if (!styleVotes.has(m)) styleVotes.set(m, new Map());
            styleVotes.get(m).set(key, (styleVotes.get(m).get(key) ?? 0) + 1);
          }
        }
      }
    }
    return out;
  };
  const rules = [];
  const addRule = (name, description, alts, acts, triggers) => {
    const cells = Object.fromEntries(RULE_ACTIONS.map((k) => [k, [...new Set(acts[k])].join(DELIM)]));
    const first = rules.length;
    alts.forEach((conj, k) => {
      const atoms = conj.length ? conj : [null];
      atoms.forEach((at, j) => rules.push({
        name: k === 0 && j === 0 ? name : j === 0 ? 'or' : '',
        description: '',
        question: at?.q ?? '',
        test: at?.test ?? '',
        values: (at?.values ?? []).join(DELIM),
        ...Object.fromEntries(RULE_ACTIONS.map((a) => [a, ''])),
        triggers: '',
      }));
    });
    Object.assign(rules[first], { description, ...cells, triggers });
  };
  (v.rules ?? []).forEach((r, i) => {
    const name = String(r?.name ?? `rule_${i + 1}`);
    const alts = isObj(r?.preconditions)
      ? preconditionsToAlternatives(r.preconditions, kindOf)
      : legacyToAlternatives(r?.when, String(r?.match ?? 'all'), kindOf);
    addRule(name, r?.description ?? '', alts, actionCells(r?.then), joined(r?.triggers));
    if (!blank(r?.else)) {
      addRule(`${name}_else`, `When ${name} does not hold`, negateAlternatives(alts), actionCells(r.else), joined(r?.triggers));
      notes.push(`Rule ${name}'s Else actions are now rule ${name}_else.`);
    }
  });

  const messages = Object.entries(v.messages ?? {}).map(([id, m]) => {
    const type = m?.type ?? 'help';
    let style = MESSAGE_STYLES.includes(m?.style) ? m.style : '';
    const votes = styleVotes.get(id);
    if (!style && votes) {
      style = [...votes.entries()].sort((x, y) => y[1] - x[1])[0][0];
      if (votes.size > 1) notes.push(`Message ${id} was shown as ${[...votes.keys()].join(' and ')}; it now shows as ${style} everywhere.`);
    }
    return { id, type, style: style || defaultStyle(type), title: m?.title ?? '', content: m?.description ?? '' };
  });

  const tables = { sections, items, values, messages, rules };
  Object.defineProperty(tables, 'notes', { value: notes, enumerable: false });
  return tables;
}

/** The rules table's rows grouped by rule: [{ start, end, rows }]. */
export function ruleGroups(rows) {
  const out = [];
  (rows ?? []).forEach((r, i) => {
    const name = String(r?.name ?? '').trim();
    if ((name && name.toLowerCase() !== 'or') || !out.length) out.push({ start: i, end: i, rows: [r] });
    else {
      const g = out[out.length - 1];
      g.end = i;
      g.rows.push(r);
    }
  });
  return out;
}


// ---- tables -> variation ------------------------------------------------------

function setOrDelete(obj, key, value) {
  if (blank(value) || value === false) delete obj[key];
  else obj[key] = value;
}

export function tablesToVariation(tables, base = {}, schema = null, className = base?.class) {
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
  // Embedded questions are listed under their choice in slots' key order (below).
  const embeddedOrder = [];
  for (const r of t.items ?? []) {
    if (blank(r.name) && r.kind === 'question') continue;
    const sec = r.section ? byName.get(String(r.section))?.s : null;
    if (r.kind === 'question') {
      const name = String(r.name);
      seenSlots.add(name);
      const o = slots[name] ?? {};
      setOrDelete(o, 'prompt', r.content);
      setOrDelete(o, 'widget', r.widget);
      const fq = String(r.follows ?? '').trim();
      const fv = String(r.follows_value ?? '').trim();
      setOrDelete(o, 'follows', fq && fv ? `${fq}=${fv}` : fq);
      setOrDelete(o, 'initially', r.initially && r.initially !== 'visible' ? r.initially : '');
      const fb = String(r.finish_button ?? '').trim();
      setOrDelete(o, 'finish_button', fb === 'Finished response' ? true : fb);
      setOrDelete(o, 'help', split(r.help));
      // Kept only where the form differs from the slot: true for an optional
      // field, false for one the schema requires.
      {
        const slotReq = truthy(schema?.classes?.[className]?.attributes?.[name]?.required);
        const want = truthy(r.required);
        if (schema && want === slotReq) delete o.required;
        else if (schema) o.required = want;
        else setOrDelete(o, 'required', want);
      }
      setOrDelete(o, 'placeholder', r.placeholder);
      setOrDelete(o, 'description', r.description);
      // Box size: whole numbers of 1 or more; anything else is left for the checks to flag.
      for (const k of ['rows', 'cols']) {
        const n = Number(r[k]);
        setOrDelete(o, k, blank(r[k]) ? '' : Number.isInteger(n) && n > 0 ? n : r[k]);
      }
      setOrDelete(o, 'omit', truthy(r.omit));
      // Selected at start and Omitted choices: this question's own, by menu value key.
      if (schema) {
        const want = new Set(split(r.selected));
        const off = new Set(split(r.omit_choices));
        const vals = { ...(isObj(o.values) ? o.values : {}) };
        for (const en of slotEnums(schema, schema?.classes?.[className]?.attributes?.[name])) {
          for (const [key, pv] of Object.entries(schema.enums[en].permissible_values ?? {})) {
            const ov = { ...(isObj(vals[key]) ? vals[key] : {}) };
            if (want.has(String(pv?.text ?? key))) ov.selected = true;
            else delete ov.selected;
            if (off.has(String(pv?.text ?? key))) ov.omit = true;
            else delete ov.omit;
            if (Object.keys(ov).length) vals[key] = ov;
            else delete vals[key];
          }
        }
        if (Object.keys(vals).length) o.values = vals;
        else delete o.values;
      }
      if (Object.keys(o).length) slots[name] = o;
      else delete slots[name];
      // An omitted question keeps its place, so it stays in its section on the Form tab.
      if (sec && !r.follows) (sec.items ??= []).push(name);
      else if (r.follows) embeddedOrder.push(name);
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
  // Embedded questions show under their choice in the order of their keys in
  // slots, so put theirs in the table's row order (the others keep theirs).
  if (embeddedOrder.length) {
    const ordered = {};
    for (const n of embeddedOrder) if (n in slots) ordered[n] = slots[n];
    for (const [n, o] of Object.entries(slots)) if (!(n in ordered)) ordered[n] = o;
    for (const n of Object.keys(slots)) delete slots[n];
    Object.assign(slots, ordered);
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
    if (r.style && MESSAGE_STYLES.includes(r.style) && r.style !== defaultStyle(m.type)) m.style = r.style;
    setOrDelete(m, 'title', r.title);
    m.description = r.content ?? '';
    messages[String(r.id)] = m;
  }

  const attrs = schema?.classes?.[className]?.attributes ?? null;
  const isSlot = (n) => (attrs ? !!attrs[n] : !String(n).startsWith('finished:'));
  const isMultivalued = (n) => !!attrs?.[n]?.multivalued;
  const rules = [];
  for (const g of ruleGroups(t.rules)) {
    const head = g.rows[0];
    const name = String(head.name ?? '').trim();
    const alts = [[]];
    const acts = Object.fromEntries(RULE_ACTIONS.map((k) => [k, []]));
    const triggers = [];
    g.rows.forEach((r, i) => {
      if (i > 0 && String(r.name ?? '').trim().toLowerCase() === 'or') alts.push([]);
      if (!blank(r.question)) alts[alts.length - 1].push({ q: String(r.question).trim(), test: String(r.test || 'equals').trim(), values: split(r.values) });
      for (const k of RULE_ACTIONS) acts[k].push(...split(r[k]));
      triggers.push(...split(r.triggers));
    });
    const pre = alternativesToPreconditions(alts, isSlot, isMultivalued);
    const then = RULE_ACTIONS.filter((k) => acts[k].length).map((k) => ({ [k]: [...new Set(acts[k])] }));
    if (!name && !pre && !then.length) continue;
    const rule = {};
    setOrDelete(rule, 'name', name.toLowerCase() === 'or' ? '' : name);
    setOrDelete(rule, 'description', head.description);
    if (pre) rule.preconditions = pre;
    setOrDelete(rule, 'then', then);
    setOrDelete(rule, 'triggers', [...new Set(triggers)]);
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

/** The names a rule mentions: condition subjects and values, action targets and triggers. */
export function ruleNames(rows) {
  const out = new Set();
  for (const r of rows ?? []) {
    if (!blank(r?.question)) {
      const q = String(r.question).trim();
      out.add(q);
      for (const v of split(r.values)) out.add(`${q}=${v}`);
    }
    for (const k of [...RULE_ACTIONS, 'triggers']) for (const t of split(r?.[k])) out.add(t);
  }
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
  // In the slot's own order: its range enumerations in turn, each in its values' order.
  for (const en of enums) {
    (tables.values ?? []).forEach((r, i) => {
      if (r.enum !== en) return;
      out.values.add(i);
      for (const m of split(r.help)) msgIds.add(m);
    });
  }
  const allMessages = new Set((tables.messages ?? []).map((m) => String(m.id)));
  const mine = (n) => n === name || (isQuestion && (n.startsWith(`${name}=`) || n === `finished:${name}`));
  for (const g of ruleGroups(tables.rules)) {
    if (![...ruleNames(g.rows)].some(mine)) continue;
    for (let i = g.start; i <= g.end; i++) out.rules.add(i);
    for (const r of g.rows) for (const t of split(r.show)) if (allMessages.has(t)) msgIds.add(t);
  }
  (tables.messages ?? []).forEach((m, i) => { if (msgIds.has(String(m.id))) out.messages.add(i); });
  return out;
}

export { ITEM_SLOT_KEYS, VALUE_KEYS };
