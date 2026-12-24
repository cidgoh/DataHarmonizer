// A form's own translations: the text a form adds to a schema (its title,
// section titles, question wording, menu labels, messages ...) in other
// languages, kept in the variation's `locales.<language>` part:
//
//   locales:
//     fr:
//       title: ...                      the form's title
//       description: <p>html</p>
//       parts:                          sections, text blocks and references, by name
//         introduction: {title: ..., description: <p>html</p>, submit_button: ...}
//         intro_note: {title: ..., text: <p>html</p>}
//         s515: {name: ..., description: <p>html</p>}      a reference
//       slots:
//         accused_name: {prompt: <p>html</p>, description: ..., placeholder: ..., finish_button: ...,
//                        values: {yes: {label: <p>html</p>, description: <p>html</p>}}}
//       enums:
//         YesNoMenu: {permissible_values: {yes: {label: ..., description: ...}}}
//       messages:
//         m_relationship: {title: ..., description: <p>html</p>}
//
// Sections are a list in the form itself, so their translations are kept by
// name (`parts`) and laid over the sections by name; the rest is laid over
// the form as it stands (slots, enums and messages are keyed by name).
// The Schema Builder's Translations tab lists these entries (Forms) and
// writes what is typed there into this part.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

/** The sections of a form, nested ones included, each with the list it came from. */
function* walkSections(sections) {
  for (const s of sections ?? []) {
    if (!isObj(s)) continue;
    yield s;
    yield* walkSections(s.sections);
    for (const it of s.items ?? []) if (isObj(it?.section)) yield* walkSections([it.section]);
  }
}

/** A text block's or reference's name (the id rules use), or '' when it has none. */
const itemName = (it) => (it?.reference ? it.reference.id || it.name || '' : it?.name || '');

/** The form with its locale part laid over it (see the top of this file). */
export function applyFormLocale(form, part) {
  if (!isObj(part)) return form;
  const { parts, ...rest } = part;
  let out = deepMerge(form, rest);
  if (!isObj(parts) || !Array.isArray(out.sections)) return out;
  const lay = (sections) => (sections ?? []).map((s) => {
    if (!isObj(s)) return s;
    const t = isObj(parts[s.name]) ? parts[s.name] : null;
    const next = { ...s, ...(t ? pick(t, ['title', 'description', 'submit_button']) : {}) };
    if (Array.isArray(s.sections)) next.sections = lay(s.sections);
    if (Array.isArray(s.items)) {
      next.items = s.items.map((it) => {
        if (isObj(it?.section)) return { ...it, section: lay([it.section])[0] };
        const name = itemName(it);
        const p = name && isObj(parts[name]) ? parts[name] : null;
        if (!p) return it;
        if (it.reference) return { ...it, reference: { ...it.reference, ...pick(p, ['name', 'description']) } };
        if (it.text !== undefined) return { ...it, ...pick(p, ['title', 'text']) };
        return it;
      });
    }
    return next;
  });
  out = { ...out, sections: lay(out.sections) };
  return out;
}

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') out[k] = o[k];
  return out;
}

const text = (v) => (typeof v === 'string' ? v : '');

/**
 * The form's own text that can be translated, as entries of
 *   { kind, key, field, base, html, path }
 * where kind says what it belongs to ('form', 'section', 'text block',
 * 'reference', 'question', 'menu value', 'message'), key names it, path is
 * where its translation sits in a locale part (an array of keys), and html
 * says whether the text is html. Text the schema already carries (a slot's
 * title, a permissible value's title) is the schema's own to translate.
 */
export function formTextEntries(form) {
  const out = [];
  // group: the title of the section the text sits in (a section's: its parent's).
  let group = '';
  const add = (kind, key, field, base, html, path) => {
    if (text(base).trim()) out.push({ kind, key, field, base: text(base), html, path, group });
  };
  if (!isObj(form)) return out;
  // Which section holds each section, question, text block and reference.
  const sectionOf = new Map();
  const parentOf = new Map();
  const label = (s) => text(s.title) || s.name || '';
  const mark = (sections, parent) => {
    for (const s of sections ?? []) {
      if (!isObj(s)) continue;
      if (s.name) parentOf.set(s.name, parent);
      for (const it of s.items ?? []) {
        if (isObj(it?.section)) mark([it.section], label(s));
        else if (typeof it === 'string') sectionOf.set(it, label(s));
        else if (itemName(it)) sectionOf.set(itemName(it), label(s));
      }
      mark(s.sections, label(s));
    }
  };
  mark(form.sections, '');
  // An embedded question sits where the question it follows sits.
  const slotGroup = (slot, depth = 0) => {
    if (sectionOf.has(slot) || depth > 20) return sectionOf.get(slot) ?? '';
    const f = String(form.slots?.[slot]?.follows ?? '').split('=')[0];
    return f ? slotGroup(f, depth + 1) : '';
  };
  add('form', '', 'title', form.title, false, ['title']);
  add('form', '', 'description', form.description, true, ['description']);
  for (const s of walkSections(form.sections)) {
    if (!s.name) continue;
    group = parentOf.get(s.name) ?? '';
    add('section', s.name, 'title', s.title, false, ['parts', s.name, 'title']);
    add('section', s.name, 'description', s.description, true, ['parts', s.name, 'description']);
    if (typeof s.submit_button === 'string' && !['true', 'false'].includes(s.submit_button.toLowerCase())) {
      add('section', s.name, 'submit_button', s.submit_button, false, ['parts', s.name, 'submit_button']);
    }
    group = label(s);
    for (const it of s.items ?? []) {
      const name = itemName(it);
      if (!name) continue;
      if (it.reference) {
        add('reference', name, 'name', it.reference.name, false, ['parts', name, 'name']);
        add('reference', name, 'description', it.reference.description, true, ['parts', name, 'description']);
      } else if (it.text !== undefined) {
        add('text block', name, 'title', it.title, false, ['parts', name, 'title']);
        add('text block', name, 'text', it.text, true, ['parts', name, 'text']);
      }
    }
  }
  for (const [slot, o] of Object.entries(form.slots ?? {})) {
    if (!isObj(o)) continue;
    group = slotGroup(slot);
    add('question', slot, 'prompt', o.prompt, true, ['slots', slot, 'prompt']);
    add('question', slot, 'description', o.description, true, ['slots', slot, 'description']);
    add('question', slot, 'placeholder', o.placeholder, false, ['slots', slot, 'placeholder']);
    if (typeof o.finish_button === 'string' && !['true', 'false'].includes(o.finish_button.toLowerCase())) {
      add('question', slot, 'finish_button', o.finish_button, false, ['slots', slot, 'finish_button']);
    }
    for (const [v, vo] of Object.entries(o.values ?? {})) {
      if (!isObj(vo)) continue;
      add('menu value', `${slot}=${v}`, 'label', vo.label, true, ['slots', slot, 'values', v, 'label']);
      add('menu value', `${slot}=${v}`, 'description', vo.description, true, ['slots', slot, 'values', v, 'description']);
    }
  }
  group = '';
  for (const [en, e] of Object.entries(form.enums ?? {})) {
    for (const [v, vo] of Object.entries(e?.permissible_values ?? {})) {
      if (!isObj(vo)) continue;
      add('menu value', `${en}.${v}`, 'label', vo.label, true, ['enums', en, 'permissible_values', v, 'label']);
      add('menu value', `${en}.${v}`, 'description', vo.description, true, ['enums', en, 'permissible_values', v, 'description']);
    }
  }
  for (const [id, m] of Object.entries(form.messages ?? {})) {
    if (!isObj(m)) continue;
    add('message', id, 'title', m.title, false, ['messages', id, 'title']);
    add('message', id, 'description', m.description, true, ['messages', id, 'description']);
  }
  return out;
}

/** The value at a path in a locale part, or ''. */
export function getAtPath(part, path) {
  let o = part;
  for (const k of path) {
    if (!isObj(o)) return '';
    o = o[k];
  }
  return typeof o === 'string' ? o : '';
}

/**
 * Sets (or, with an empty value, removes) the text at a path in a form's
 * locale part, making the objects on the way and removing those left empty.
 * Returns the form's locales object.
 */
export function setFormTranslation(form, locale, path, value) {
  form.locales = isObj(form.locales) ? form.locales : {};
  const v = String(value ?? '').trim();
  if (v) {
    let o = (form.locales[locale] = isObj(form.locales[locale]) ? form.locales[locale] : {});
    for (const k of path.slice(0, -1)) o = (o[k] = isObj(o[k]) ? o[k] : {});
    o[path[path.length - 1]] = v;
  } else {
    const chain = [form.locales];
    let o = form.locales[locale];
    if (!isObj(o)) return form.locales;
    chain.push(o);
    for (const k of path.slice(0, -1)) {
      o = o?.[k];
      if (!isObj(o)) return form.locales;
      chain.push(o);
    }
    delete o[path[path.length - 1]];
    // Remove what is left empty, up to the language itself.
    const keys = [locale, ...path.slice(0, -1)];
    for (let i = chain.length - 1; i >= 1; i--) {
      if (Object.keys(chain[i]).length) break;
      delete chain[i - 1][keys[i - 1]];
    }
    if (!Object.keys(form.locales).length) delete form.locales;
  }
  return form.locales;
}

/**
 * The form's locales with a section, text block, reference or message
 * renamed `from` → `to`, so its translations follow it (a new object; the
 * form's locales when nothing changes).
 */
export function renameInLocales(locales, from, to) {
  if (!isObj(locales) || !from || !to || from === to) return locales;
  let changed = false;
  const out = {};
  for (const [l, part] of Object.entries(locales)) {
    if (!isObj(part)) { out[l] = part; continue; }
    const next = { ...part };
    for (const key of ['parts', 'messages']) {
      if (isObj(part[key]) && from in part[key] && !(to in part[key])) {
        next[key] = Object.fromEntries(Object.entries(part[key]).map(([k, v]) => [k === from ? to : k, v]));
        changed = true;
      }
    }
    out[l] = next;
  }
  return changed ? out : locales;
}

// The Translations tab's "Pivot by language" view gives each kind of text
// its own column. A schema's own text (classes, slots, menus) has Title,
// Description, Comments and Examples. A form's text has other kinds, so a
// form's rows show in these columns instead:
//   Title        the form's, a section's, a text block's or a message's title,
//                and a reference's name
//   Wording      what a person reads as the item itself: a question's wording,
//                a menu choice's label, a text block's text
//   Description  the explanation under a form, section, question, choice,
//                reference or message
//   Placeholder  the hint inside a question's empty answer box
//   Button       a section's submit button or a question's finish button
export const FORM_PIVOT_COLUMN = {
  title: 'title', name: 'title',
  prompt: 'wording', label: 'wording', text: 'wording',
  description: 'description',
  placeholder: 'placeholder',
  submit_button: 'button', finish_button: 'button',
};

/** The pivot column a form text's field shows in. */
export const formPivotColumn = (field) => FORM_PIVOT_COLUMN[field] ?? 'description';

export const SCHEMA_PIVOT_COLUMNS = ['title', 'description', 'comments', 'examples'];
export const FORM_PIVOT_COLUMNS = ['title', 'wording', 'description', 'placeholder', 'button'];
const PIVOT_ORDER = ['title', 'wording', 'description', 'comments', 'examples', 'placeholder', 'button'];

export const PIVOT_COLUMN_HEADERS = {
  title: 'Title', wording: 'Wording', description: 'Description', comments: 'Comments',
  examples: 'Examples', placeholder: 'Placeholder', button: 'Button',
};

/**
 * The pivot columns for the rows a view shows: the schema's four for schema
 * rows, the form's five for form rows (the Forms view always has the form's
 * five), and both, in one order, when a view (All) has both.
 */
export function pivotColumnsFor(rows, view) {
  const isForm = (r) => r?.schema_part === 'forms';
  const hasForm = view === 'forms' || (rows ?? []).some(isForm);
  const hasSchema = view !== 'forms' && ((rows ?? []).some((r) => !isForm(r)) || !hasForm);
  const want = new Set([...(hasSchema ? SCHEMA_PIVOT_COLUMNS : []), ...(hasForm ? FORM_PIVOT_COLUMNS : [])]);
  return PIVOT_ORDER.filter((c) => want.has(c));
}
