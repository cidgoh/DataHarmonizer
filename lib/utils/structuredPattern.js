import TRANSLATIONS from '../../web/translations/translations.json';

// LinkML structured_pattern support, shared by DataHarmonizer's Validator and
// the form. A structured_pattern's syntax may name schema settings in braces,
// e.g. "{UPPER_CASE}", which stand for the setting's regular expression when
// interpolated is true. Unless partial_match is true the whole value must match.

const SETTING_REF = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** The regular expression text of a schema setting (plain or {setting_value} form). */
function settingText(schema, name) {
  const s = schema?.settings?.[name];
  if (s === undefined || s === null) return undefined;
  if (typeof s === 'object') return s.setting_value ?? s.value;
  return String(s);
}

/**
 * A RegExp for a slot's structured_pattern, or null when it has none, names a
 * setting the schema lacks, or doesn't compile.
 */
export function structuredPatternRegExp(schema, slot) {
  const sp = slot?.structured_pattern;
  const syntax = sp?.syntax;
  if (!syntax) return null;
  let text = syntax;
  if (sp.interpolated) {
    let missing = false;
    text = syntax.replace(SETTING_REF, (whole, name) => {
      const v = settingText(schema, name);
      if (v === undefined) missing = true;
      return v === undefined ? whole : `(?:${v})`;
    });
    if (missing) return null;
  }
  if (!sp.partial_match) text = `^(?:${text})$`;
  try {
    return new RegExp(text);
  } catch (e) {
    return null;
  }
}

// The interface's own words, from web/translations/translations.json.
const CASE_KEYS = {
  UPPER_CASE: 'form-use-upper-case',
  lower_case: 'form-use-lower-case',
  Title_Case: 'form-use-title-case',
};

/**
 * A line of DataHarmonizer's interface in a language (such as "fr" or
 * "fr-CA", which falls back to "fr"), else in English; {{name}} is filled
 * from vars.
 */
export function uiText(key, lang, vars = {}) {
  const t = TRANSLATIONS[key] ?? {};
  // A schema's in_language may be a list: its first.
  const l = String((Array.isArray(lang) ? lang[0] : lang) ?? '');
  const text = t[l] ?? t[l.split(/[-_]/)[0]] ?? t.en ?? key;
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, k) => (vars[k] ?? whole));
}

/**
 * The language of the words the app's own controls show (a picklist's
 * "(clear)", a form's "or"): set by DataHarmonizer's language menu and by a
 * form's language. Empty means English.
 */
let uiLang = null;
export function setUiLanguage(lang) {
  uiLang = lang || null;
}
/** A control's words from translations.json, in the current language (see setUiLanguage). */
export function tr(key, vars = {}) {
  return uiText(key, uiLang, vars);
}

/** The single setting a syntax consists of, e.g. "UPPER_CASE" for "{UPPER_CASE}". */
export function soleSetting(slot) {
  const m = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(slot?.structured_pattern?.syntax ?? '');
  return m ? m[1] : null;
}

/** Everyday words for a structured_pattern, e.g. "Use upper case.", in a language when given. */
export function describeStructuredPattern(slot, lang = null) {
  const syntax = slot?.structured_pattern?.syntax;
  if (!syntax) return '';
  const sole = soleSetting(slot);
  if (sole && CASE_KEYS[sole]) return uiText(CASE_KEYS[sole], lang);
  return `Format: ${syntax}`;
}

/** Whether a structured_pattern is one of the case patterns describeStructuredPattern words. */
export const isCasePattern = (slot) => !!CASE_KEYS[soleSetting(slot)];

/** Text changed to fit a pure case pattern ({UPPER_CASE} or {lower_case}), else unchanged. */
export function fitCase(slot, text) {
  if (typeof text !== 'string') return text;
  const sole = soleSetting(slot);
  if (sole === 'UPPER_CASE') return text.toUpperCase();
  if (sole === 'lower_case') return text.toLowerCase();
  return text;
}
