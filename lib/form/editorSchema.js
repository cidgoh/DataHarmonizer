// The Form tab's own schema (form_editor.schema.yaml): its classes are the
// tab's tables and its slots their columns, with each column's header (title),
// help (description), menu (enum or a menu the tab builds) and width.

import YAML from 'yaml';
import schemaText from './form_editor.schema.yaml?raw';

export const EDITOR_SCHEMA = YAML.parse(schemaText);

/** Which class each Form tab table (or panel) shows. */
export const TABLE_CLASS = {
  details: 'FormDetails',
  sections: 'FormSection',
  items: 'FormItem',
  values: 'QuestionChoice',
  rules: 'FormRule',
  messages: 'FormMessage',
};

const annotation = (slot, tag) => {
  const a = slot?.annotations?.[tag];
  return a && typeof a === 'object' ? a.value : a;
};

const cache = new Map();

/**
 * A class's fields, in column order:
 * { name, title, description, range, required, multivalued, width, menu,
 *   readonly, html, pattern, enumValues: [{ value, title, description }] | null }.
 */
export function editorFields(className, schema = EDITOR_SCHEMA) {
  if (schema === EDITOR_SCHEMA && cache.has(className)) return cache.get(className);
  const cls = schema.classes?.[className];
  if (!cls) return [];
  const fields = (cls.slots ?? []).map((name, i) => {
    const base = schema.slots?.[name] ?? {};
    const usage = cls.slot_usage?.[name] ?? {};
    const slot = { ...base, ...usage, annotations: { ...(base.annotations ?? {}), ...(usage.annotations ?? {}) } };
    const range = slot.range ?? schema.default_range ?? 'string';
    const en = schema.enums?.[range];
    return {
      name,
      title: slot.title ?? name,
      description: slot.description ?? '',
      range,
      rank: slot.rank ?? i + 1,
      required: slot.required === true,
      multivalued: slot.multivalued === true,
      width: Number(annotation(slot, 'column_width')) || undefined,
      menu: annotation(slot, 'menu') ?? null,
      readonly: annotation(slot, 'readonly') === true || annotation(slot, 'readonly') === 'true',
      html: range === 'Html',
      pattern: slot.pattern ?? null,
      minimum: slot.minimum_value ?? null,
      maximum: slot.maximum_value ?? null,
      enumValues: en
        ? Object.entries(en.permissible_values ?? {}).map(([key, pv]) => ({
          value: String(pv?.text ?? key), title: pv?.title ?? '', description: pv?.description ?? '',
        }))
        : null,
    };
  }).sort((a, b) => a.rank - b.rank);
  if (schema === EDITOR_SCHEMA) cache.set(className, fields);
  return fields;
}

/** A class's unique keys: lists of slot names whose values together are unique. */
export function editorUniqueKeys(className, schema = EDITOR_SCHEMA) {
  return Object.values(schema.classes?.[className]?.unique_keys ?? {}).map((k) => k.unique_key_slots ?? []).filter((x) => x.length);
}

/** The fields of a Form tab table, by its key (items, rules, ...). */
export const tableFields = (key) => editorFields(TABLE_CLASS[key]);

/** The unique keys of a Form tab table, by its key. */
export const tableUniqueKeys = (key) => editorUniqueKeys(TABLE_CLASS[key]);

/** A class's title and description. */
export function editorClass(className, schema = EDITOR_SCHEMA) {
  const cls = schema.classes?.[className] ?? {};
  return { title: cls.title ?? className, description: cls.description ?? '' };
}

let openHelp = null;

/** A small help box under `anchor` for one field: its title, description and menu values. */
export function showFieldHelp(anchor, field) {
  closeFieldHelp();
  if (!field) return null;
  const box = document.createElement('div');
  box.className = 'form-tab-help';
  box.setAttribute('role', 'dialog');
  const h = document.createElement('div');
  h.className = 'form-tab-help-title';
  h.textContent = field.title;
  box.appendChild(h);
  const p = document.createElement('p');
  p.textContent = field.description || 'No help yet.';
  box.appendChild(p);
  if (field.enumValues?.length) {
    const dl = document.createElement('dl');
    for (const v of field.enumValues) {
      const dt = document.createElement('dt');
      dt.textContent = v.title || v.value;
      const dd = document.createElement('dd');
      dd.textContent = v.description;
      dl.append(dt, dd);
    }
    box.appendChild(dl);
  }
  document.body.appendChild(box);
  const r = anchor?.getBoundingClientRect?.() ?? { left: 0, bottom: 0 };
  const width = Math.min(360, window.innerWidth - 16);
  box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
  box.style.top = `${r.bottom + 4}px`;
  box.style.width = `${width}px`;
  const onDown = (e) => { if (!box.contains(e.target)) closeFieldHelp(); };
  const onKey = (e) => { if (e.key === 'Escape') closeFieldHelp(); };
  setTimeout(() => document.addEventListener('mousedown', onDown), 0);
  document.addEventListener('keydown', onKey);
  openHelp = { box, onDown, onKey };
  return box;
}

export function closeFieldHelp() {
  if (!openHelp) return;
  openHelp.box.remove();
  document.removeEventListener('mousedown', openHelp.onDown);
  document.removeEventListener('keydown', openHelp.onKey);
  openHelp = null;
}
