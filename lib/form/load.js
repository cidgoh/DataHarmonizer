// Getting a schema into the form page, and putting one into an exported page.

import YAML from 'yaml';
import { processYamlSchema, induceAllClasses } from '../utils/schema_induction.js';

export const DATA_ELEMENT_ID = 'dh-form-data';
export const DEMO_KEY_PREFIX = 'dh_form_demo_';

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
    const induced = Object.values(schema.classes).some((c) => c.attributes && Object.keys(c.attributes).length);
    if (!induced) induceAllClasses(schema);
    return fillPermissibleValueText(schema);
  }
  const schema = processYamlSchema(t);
  if (!schema?.classes) throw new Error('this is not a LinkML schema (it has no classes)');
  return fillPermissibleValueText(schema);
}

/**
 * The page's form data: { schema, initial: { variation, className, locale, title } }.
 * Payload format: { yaml: "<schema.yaml text>", variation, className, locale, title }.
 */
export function readFormData(doc, location, storage) {
  let payload = null;
  const el = doc.getElementById(DATA_ELEMENT_ID);
  const text = el?.textContent?.trim();
  if (text) payload = JSON.parse(text);
  if (!payload) {
    const key = new URLSearchParams(location?.search ?? '').get('demo');
    const stored = key ? storage?.getItem(DEMO_KEY_PREFIX + key) : null;
    if (stored) payload = JSON.parse(stored);
  }
  if (!payload) return null;
  const schema = schemaFromText(payload.yaml ?? JSON.stringify(payload.schema ?? {}), payload.yaml ? 'schema.yaml' : 'schema.json');
  return {
    schema,
    initial: { variation: payload.variation ?? undefined, className: payload.className ?? null, locale: payload.locale ?? null, title: payload.title },
    key: 1,
  };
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

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export { YAML };
