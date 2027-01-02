// A form's answers as data of the schema: one record of the form's class,
// keyed by slot name, with menu values as the enumeration's permissible
// values, numbers and booleans typed, and multivalued slots as lists.
//
// Saved in DataHarmonizer's JSON data format, so the same file opens in
// DataHarmonizer on the schema's template:
//   { schema: <schema id>, version, in_language,
//     container: { <Container attribute for the class>: [ record ] },
//     form: { name, title, version, seed, saved | submitted } }
// The container value is an instance of the schema's Container class. The
// form object says how the answers were presented, for form.html to show
// them the same way again (DataHarmonizer ignores it).
//
// Opening accepts that format, a bare Container object, or a single record,
// as JSON or YAML.

import YAML from 'yaml';
import { answerValues, evaluate } from './engine.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const INTEGER = /^[-+]?\d+$/;
const DECIMAL = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** A typed answer as the slot's datatype: numbers and booleans as such, menu values as text. */
function typed(q, v) {
  if (q.choices.some((c) => c.value === v)) {
    if (q.datatype === 'boolean' && (v === 'true' || v === 'false')) return v === 'true';
    return v;
  }
  const s = String(v).trim();
  if (q.datatype === 'integer' && INTEGER.test(s)) return Number(s);
  if (q.datatype === 'decimal' && DECIMAL.test(s)) return Number(s);
  return v;
}

/** The answers as one record of the form's class. */
export function answersRecord(model, state, responses) {
  const record = {};
  for (const q of model.questions) {
    const vals = answerValues(model, state, responses, q.id).map((v) => typed(q, v));
    if (!vals.length) continue;
    record[q.id] = q.multivalued ? vals : vals[0];
  }
  return record;
}

/** The schema's Container attribute that lists the class's records (DataHarmonizer's name if none). */
export function containerAttribute(schema, className) {
  const container = Object.values(schema?.classes ?? {}).find((c) => c?.tree_root === true || c?.name === 'Container');
  for (const [name, a] of Object.entries(container?.attributes ?? {})) {
    if (a?.range === className) return name;
  }
  return `${className}Data`;
}

/**
 * The answers in DataHarmonizer's JSON data format, with the form's
 * presentation. presentation: { seed (only when the form shuffles: the same
 * seed gives the same order), submitted (true for a submit) }.
 */
export function answersData(model, state, responses, presentation = {}) {
  const schema = model.schema ?? {};
  const form = {
    name: model.form.name,
    title: model.form.title,
    version: model.form.version ?? '',
  };
  if (Number.isInteger(presentation.seed)) form.seed = presentation.seed;
  // When the file was saved is the data's, as DataHarmonizer stamps it; a submit also says so in form.
  const now = new Date().toISOString();
  if (presentation.submitted) form.submitted = now;
  return {
    schema: schema.id ?? '',
    version: schema.version ?? 0,
    in_language: model.locale || schema.in_language || 'en',
    saved: now,
    container: { [containerAttribute(schema, model.className)]: [answersRecord(model, state, responses)] },
    form,
  };
}

/**
 * Responses from saved data (text of a .json or .yaml file). Returns
 * { responses, notes, form }, where notes say what was left out and form is
 * the saved form object, if any. Throws when the data is for another schema
 * or form, or holds no record of the form's class.
 */
export function responsesFromData(model, text) {
  let data;
  try {
    data = YAML.parse(text);
  } catch (e) {
    throw new Error(`it isn't JSON or YAML (${e.message})`);
  }
  if (!isObj(data)) throw new Error('it holds no answers');
  const schema = model.schema ?? {};
  const notes = [];

  // Answers saved by earlier versions of this page.
  if (isObj(data.entered) || (isObj(data.answers) && data.form)) {
    if (data.form && data.form !== model.form.name) throw new Error(`these answers are for form "${data.form}"`);
    return { responses: { values: { ...(data.entered ?? data.answers) } }, notes, form: { seed: data.presentation?.seed } };
  }

  const form = isObj(data.form) ? data.form : null;
  if (form?.name && form.name !== model.form.name) throw new Error(`these answers are for form "${form.name}"`);
  let records = null;
  const fromContainer = (c) => {
    const attr = containerAttribute(schema, model.className);
    const list = c[attr] ?? Object.values(c).find((v) => Array.isArray(v) && v.some(isObj));
    return Array.isArray(list) ? list.filter(isObj) : null;
  };
  if (isObj(data.container)) {
    if (data.schema && schema.id && data.schema !== schema.id) throw new Error(`it is data of schema ${data.schema}, not ${schema.id}`);
    records = fromContainer(data.container);
  } else if (Object.values(data).some((v) => Array.isArray(v) && v.some(isObj)) && !model.questions.some((q) => q.id in data)) {
    records = fromContainer(data);
  } else records = [data];
  if (!records?.length) throw new Error(`it holds no ${model.className} record`);
  if (records.length > 1) notes.push(`The file holds ${records.length} records; the first one was opened.`);
  const record = records[0];

  const values = {};
  const qs = new Map(model.questions.map((q) => [q.id, q]));
  const unknown = [];
  for (const [k, v] of Object.entries(record)) {
    const q = qs.get(k);
    if (!q) {
      unknown.push(k);
      continue;
    }
    if (v === null || v === undefined || v === '') continue;
    let list = (Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'boolean' ? String(x) : isObj(x) ? JSON.stringify(x) : String(x)));
    // TRUE / FALSE, as spreadsheets and DataHarmonizer tables often write them.
    if (q.datatype === 'boolean') list = list.map((x) => (/^(true|false)$/i.test(x) ? x.toLowerCase() : x));
    values[k] = q.multivalued ? list : list[0];
  }
  if (unknown.length) notes.push(`Not on this form, so left out: ${unknown.join(', ')}.`);
  return { responses: { values: withoutRuleValues(model, values) }, notes, form };
}

/**
 * Saved data holds the values that rules set too. Opened as typed or picked
 * answers they would stay when the rules no longer apply, so leave out each
 * menu value that a rule sets and that the rules still set without it.
 */
function withoutRuleValues(model, values) {
  const settable = new Set();
  for (const r of model.rules ?? []) for (const a of r.actions ?? []) if (a.action === 'set') for (const t of a.targets ?? []) settable.add(t);
  if (!settable.size) return values;
  const drop = (vals, ids) => {
    const out = { ...vals };
    for (const id of ids) {
      const i = id.indexOf('=');
      const qid = id.slice(0, i);
      const v = id.slice(i + 1);
      if (!(qid in out)) continue;
      if (Array.isArray(out[qid])) {
        out[qid] = out[qid].filter((x) => x !== v);
        if (!out[qid].length) delete out[qid];
      } else if (out[qid] === v) delete out[qid];
    }
    return out;
  };
  const picked = [...settable].filter((id) => {
    const i = id.indexOf('=');
    const cur = values[id.slice(0, i)];
    return Array.isArray(cur) ? cur.includes(id.slice(i + 1)) : cur === id.slice(i + 1);
  });
  if (!picked.length) return values;
  const trial = drop(values, picked);
  const state = evaluate(model, { values: trial });
  // Keep the values the rules don't set on their own: the respondent picked them.
  return drop(values, picked.filter((id) => state.selected.has(id)));
}
