// Getting a schema into the form page (web/form.html, built to web/dist/form.html):
//
//   form.html                       the schema embedded in the page (a page
//                                   saved with "Save as one page"), else the
//                                   page asks for a schema file
//   form.html?schema=bail_options   a template folder: its schema.yaml, from
//     &form=bail_options            dist-schemas/bail_options_schema.yaml.js
//     &class=X&lang=fr              (a script, so this works from disk too)
//     &menu=form_a,form_b           only these forms; with several and no
//                                   &form=, the respondent picks one
//   form.html?schema=path/x.yaml    a schema file by address (served pages only)
//   form.html?from=schema-builder   Schema Builder's "Demo form" hands the
//                                   schema over by window message
//
// The payload: { yaml: "<schema.yaml text>", variation, className, locale, title }.

import YAML from 'yaml';
import { processYamlSchema, induceAllClasses } from '../utils/schema_induction.js';

export const DATA_ELEMENT_ID = 'dh-form-data';
export const FORM_READY = 'dh-form-ready';
export const FORM_PAYLOAD = 'dh-form-payload';
// The visual form editor, as the Form tab's Visual view (form_editor.html in
// a frame), sends each edit back with { type: FORM_EDITOR_CHANGE, name, form }.
export const FORM_EDITOR_CHANGE = 'dh-form-editor-change';
// There the Form tab's bar holds the editor's own controls: the editor sends
// { type: FORM_EDITOR_STATE, state: { canUndo, canRedo, problems,
// problemsOpen } } as they change, and the bar sends back
// { type: FORM_EDITOR_COMMAND, cmd: 'undo' | 'redo' | 'problems' }.
// There the editor is always in Edit mode with every part shown (faded where
// the rules hide it at the start): Demo form is how the form is tried.
export const FORM_EDITOR_STATE = 'dh-form-editor-state';
// Editing one grid row as a form (lib/utils/formRowDialog.js): the payload
// has rowEdit: true and the row's record; the page answers with
// { type: FORM_ROW_SAVE, record, fields, start } (start: the record as the
// form first read it) or { type: FORM_ROW_CANCEL }.
export const FORM_ROW_SAVE = 'dh-form-row-save';
export const FORM_ROW_CANCEL = 'dh-form-row-cancel';
export const FORM_EDITOR_COMMAND = 'dh-form-editor-command';

/** The page that handed this one its schema: the window that opened it, else the page it is framed in. */
export const handingPage = (win = window) => win.opener || (win.parent && win.parent !== win ? win.parent : null);

/**
 * Each permissible value's text, where a schema leaves it to the value's key
 * (as Schema Editor's YAML does). DataHarmonizer's Validator compares answers
 * with pv.text, so without it every menu answer reads as not on the menu.
 */
export function fillPermissibleValueText(schema) {
  for (const e of Object.values(schema?.enums ?? {})) {
    for (const [key, pv] of Object.entries(e?.permissible_values ?? {})) {
      if (pv === null || typeof pv !== 'object') e.permissible_values[key] = { text: key };
      else if (pv.text === undefined || pv.text === null || pv.text === '') pv.text = key;
    }
  }
  return schema;
}

/** A schema with induced class attributes, from YAML or JSON text. */
export function schemaFromText(text, name = '') {
  const t = String(text ?? '').trim();
  if (!t) throw new Error('the file is empty');
  if (/\.json$/i.test(name) || t.startsWith('{')) {
    const schema = JSON.parse(t);
    if (!schema.classes) throw new Error('this is not a LinkML schema (it has no classes)');
    // Induced when every class that lists slots has its attributes (a
    // Container's own attributes alone don't count).
    const induced = Object.values(schema.classes).every(
      (c) => !(c?.slots?.length || (c?.slot_usage && Object.keys(c.slot_usage).length))
        || (c.attributes && Object.keys(c.attributes).length));
    if (!induced) induceAllClasses(schema);
    return fillPermissibleValueText(schema);
  }
  const schema = processYamlSchema(t);
  if (!schema?.classes) throw new Error('this is not a LinkML schema (it has no classes)');
  return fillPermissibleValueText(schema);
}

/** A loaded payload as { schema, text, initial, key }. */
export function fromPayload(payload) {
  // A schema object as DataHarmonizer holds it (attributes already induced)
  // is read as JSON, so it isn't induced again.
  const asJson = !payload.yaml && payload.schema && typeof payload.schema === 'object';
  const text = asJson ? null : (payload.yaml ?? (payload.schema ? YAML.stringify(payload.schema) : ''));
  return {
    schema: asJson ? schemaFromText(JSON.stringify(payload.schema), 'schema.json') : schemaFromText(text, 'schema.yaml'),
    text,
    initial: {
      // A row edit draws the class's plain form (no form layout).
      variation: payload.rowEdit ? null : (payload.variation ?? undefined),
      ...(payload.rowEdit ? { rowEdit: true, record: payload.record ?? {} } : {}),
      className: payload.className ?? null,
      locale: payload.locale ?? null,
      title: payload.title,
      ...(Array.isArray(payload.menu) && payload.menu.length ? { menu: payload.menu.map(String) } : {}),
    },
    key: Date.now(),
  };
}

/** The schema embedded in the page, or null. */
export function readFormData(doc) {
  const text = doc.getElementById(DATA_ELEMENT_ID)?.textContent?.trim();
  return text ? fromPayload(JSON.parse(text)) : null;
}

/** A template's schema.yaml text from its dist-schemas script (yaml first, then json). */
function loadTemplateScript(doc, win, folder) {
  const registry = (win.DH_SCHEMAS = win.DH_SCHEMAS || {});
  const tryKey = (key) => new Promise((resolve, reject) => {
    if (key in registry) { resolve(registry[key]); return; }
    const script = doc.createElement('script');
    script.src = `dist-schemas/${key.replace(/\//g, '_')}.js`;
    script.onload = () => (key in registry ? resolve(registry[key]) : reject(new Error(`no ${key}`)));
    script.onerror = () => { script.remove(); reject(new Error(`no ${key}`)); };
    doc.head.appendChild(script);
  });
  return tryKey(`${folder}/schema.yaml`)
    .then((t) => String(t))
    .catch(() => tryKey(`${folder}/schema.json`).then((o) => YAML.stringify(o)));
}

/**
 * The schema the page's address names (?schema=…&form=…&class=…&lang=…), or
 * null when it names none.
 */
export async function loadFromAddress(location, doc = document, win = window, fetchFn = win.fetch?.bind(win)) {
  const params = new URLSearchParams(location?.search ?? '');
  const ref = params.get('schema');
  if (!ref) return null;
  const menu = params.getAll('menu').flatMap((m) => m.split(',')).map((m) => m.trim()).filter(Boolean);
  const initial = { variation: params.get('form') ?? undefined, className: params.get('class'), locale: params.get('lang') };
  if (menu.length) initial.menu = menu;
  let text;
  if (/\.(ya?ml|json)$/i.test(ref) || ref.includes('/')) {
    if (location.protocol === 'file:') {
      throw new Error(`A page opened from disk can't read ${ref}. Use ?schema= with a template folder name, or open the schema file here.`);
    }
    const r = await fetchFn(ref);
    if (!r.ok) throw new Error(`Could not read ${ref} (${r.status}).`);
    text = await r.text();
    if (/\.json$/i.test(ref)) text = YAML.stringify(JSON.parse(text));
  } else {
    try {
      text = await loadTemplateScript(doc, win, ref);
    } catch {
      // The dev server has no dist-schemas: read the template itself.
      const r = location.protocol === 'file:' ? null : await fetchFn(`templates/${ref}/schema.yaml`).catch(() => null);
      if (!r?.ok) throw new Error(`There is no schema for "${ref}" beside this page (dist-schemas/${ref}_schema.yaml.js).`);
      text = await r.text();
    }
  }
  return { ...fromPayload({ yaml: text, ...initial }), initial };
}

/**
 * Schema Builder's handover: tell the window that opened this page that it is
 * ready, and wait for the payload it sends back. Only that window is heard.
 */
export function receiveFromOpener(win = window, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const opener = handingPage(win);
    if (!opener) { reject(new Error('This page was not opened from Schema Builder.')); return; }
    const timer = setTimeout(() => {
      win.removeEventListener('message', onMessage);
      reject(new Error('Schema Builder did not send a form.'));
    }, timeout);
    function onMessage(e) {
      if (e.source !== opener || e.data?.type !== FORM_PAYLOAD) return;
      clearTimeout(timer);
      win.removeEventListener('message', onMessage);
      try { resolve(fromPayload(e.data.payload)); } catch (err) { reject(err); }
    }
    win.addEventListener('message', onMessage);
    opener.postMessage({ type: FORM_READY }, '*');
  });
}

/** The form page's HTML with a payload put in its data element. */
export function embedFormData(pageHtml, payload) {
  // Inside <script>, "</" would end the element early.
  const json = JSON.stringify(payload).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\!--');
  const re = new RegExp(`(<script id="${DATA_ELEMENT_ID}" type="application/json">)[\\s\\S]*?(</script>)`);
  if (!re.test(pageHtml)) throw new Error('The form page has no data element.');
  let out = pageHtml.replace(re, (_, open, close) => `${open}${json}${close}`);
  if (payload.title) out = out.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(payload.title)}</title>`);
  return out;
}

/**
 * This page, saved as one file with the payload embedded: the page's own
 * inline app script and styles (built page only), or null on the dev server.
 */
export function onePageHtml(doc, payload) {
  const app = doc.querySelector('script[type="module"]:not([src])');
  if (!app || doc.querySelector('script[type="module"][src]')) return null;
  const styles = [...doc.querySelectorAll('head style')].map((el) => el.outerHTML).join('\n');
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Form</title>
${styles}
${app.outerHTML}
</head>
<body>
<div id="form-root"></div>
<script id="${DATA_ELEMENT_ID}" type="application/json"></script>
</body>
</html>
`;
  return embedFormData(page, payload);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export { YAML };
