import {
  Datatypes,
  parseJsonSchemaDate,
  parseJsonDate,
  datatypeIsDateOrTime,
} from './datatypes.js';

// Internal delimiter used in HOT cell strings to separate multiple values.
// '|' is chosen because it cannot appear unencoded in URLs (%7C is required)
// and is very rare in scientific text, making it safe as an internal separator.
// _saveDelimiter on each DH instance records the delimiter to use in output
// files (';' for default schemas, '|' for schemas that declare list_delimiter: '|').
//
// HOT 16.1 upgrade note: PR #11773 (https://github.com/handsontable/handsontable/pull/11773)
// adds native array support to cell data for multivalued columns via valueGetter/valueSetter.
// When upgrading, MULTIVALUED_DELIMITER can be removed and each multivalued column can store
// its values as a native JS array in the HOT dataset instead of a '|'-delimited string.
// The load normalisation in Toolbar.js and the split/join in Validator.js / KeyValueEditor.js
// would also be replaced by HOT's own array serialisation path.
export const MULTIVALUED_DELIMITER = '|';

function _escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Short display label for a slot's LinkML `unit` (UnitOfMeasure): symbol,
 * else ucum_code, else abbreviation.  A plain string unit is
 * used as-is.  Returns '' when the slot has no unit.  HTML-escaped.
 * See https://linkml.io/linkml-model/latest/docs/UnitOfMeasure/
 * @param {Object} slot
 * @return {String}
 */
export function getUnitLabel(slot) {
  const unit = slot?.unit;
  if (!unit) return '';
  const label = typeof unit === 'string'
    ? unit
    : unit.symbol || unit.ucum_code || unit.abbreviation || '';
  return label ? _escapeHtml(label) : '';
}

/**
 * Fuller description of a slot's unit for help text: the header label, plus
 * the UCUM code (if different) and descriptive_name when given, e.g.
 * "mmol/L" or "°C (UCUM: Cel) — degree Celsius".  HTML-escaped.
 * @param {Object} slot
 * @return {String}
 */
export function getUnitDescription(slot) {
  const label = getUnitLabel(slot);
  if (!label) return '';
  const unit = slot.unit;
  let text = label;
  if (typeof unit === 'object') {
    if (unit.ucum_code && _escapeHtml(unit.ucum_code) !== label) {
      text += ` (UCUM: ${_escapeHtml(unit.ucum_code)})`;
    }
    if (unit.descriptive_name) text += ` — ${_escapeHtml(unit.descriptive_name)}`;
  }
  return text;
}

/**
 * Modify a string to match specified case.
 * @param {String} val String to modify.
 * @param {String} capitalize Case to modify string to; one of `'UPPER'`,
 *     `'lower'` or `'Title'`.
 * @return {String} String with modified case.
 */
export function changeCase(val, field) {
  switch (field.structured_pattern.syntax) {
    case '{lower_case}':
      val = val.toLowerCase();
      break;
    case '{UPPER_CASE}':
      val = val.toUpperCase();
      break;
    case '{Title_Case}':
      val = val
        .split(' ')
        .map((w) => w[0].toUpperCase() + w.substr(1).toLowerCase())
        .join(' ');
      break;
  }
  return val;
}

export function dataObjectToArray(dataObject, dh, options = {}) { //by_name = false, 
  const {
    serializedDateFormat,
    dateFormat,
    datetimeFormat,
    timeFormat,
  } = {
    serializedDateFormat: 'DATE_OBJECT',
    dateFormat: 'yyyy-MM-dd',
    datetimeFormat: 'yyyy-MM-dd HH:mm',
    timeFormat: 'HH:mm',
    ...options,
  };
  const datatypes = new Datatypes({ dateFormat, datetimeFormat, timeFormat});
  const dataArray = Array(dh.slot_names.length).fill('');

  const parseDateString = (dateString, datatype) => {
    if (serializedDateFormat === 'DATE_OBJECT') {
      return parseJsonDate(dateString);
    }
    if (serializedDateFormat === 'INPUT_FORMAT') {
      return datatypes.parse(dateString, datatype);
    }
    if (serializedDateFormat === 'JSON_SCHEMA_FORMAT') {
      return parseJsonSchemaDate(dateString, datatype);
    }
  };
  const getStringifiedValue = (originalValue, datatype) => {
    if (datatypeIsDateOrTime(datatype) && typeof originalValue === 'string') {
      const parsed = parseDateString(originalValue, datatype);
      if (!isNaN(parsed)) {
        originalValue = parsed;
      }
    }
    return datatypes.stringify(originalValue, datatype);
  };

  for (const [slot_name, value] of Object.entries(dataObject)) {
    if (dh.slot_names.includes(slot_name)) {
      const column = dh.slot_name_to_column[slot_name];
      const slot = dh.slots[column];
      if (slot.multivalued && Array.isArray(value)) {
        dataArray[column] = formatMultivaluedValue(
          value.map((v) => getStringifiedValue(v, slot.datatype))
        );
      } else {
        dataArray[column] = getStringifiedValue(value, slot.datatype);
      }
    }
    else {
      console.warn('Could not map data object key ' + slot_name);
    }
  }

  return dataArray;
}

/**
 * Parse a formatted string representing a multivalued value and return an
 * array of the individual values.
 *
 * @param {String} value String-formatted multivalued value.
 * @return {Array<String>} Array of individual string values.
 */
export function parseMultivaluedValue(value) {
  if (!value) {
    return [];
  }
  // trim the delimiter and the resulting tokens to be flexible about what
  // this function accepts
  return value
    .split(MULTIVALUED_DELIMITER.trim())
    .map((v) => v.trim())
    .filter((v) => !!v);
}

/**
 * Format a string array of multivalued values into a single string representation.
 *
 * @param {Array<Any>} values Array of individual values.
 * @return {String} String-formatted multivalued value.
 */
export function formatMultivaluedValue(values) {
  if (!values) {
    return '';
  }

  return values
    .filter((v) => !!v)
    .map((v) => (typeof v === 'string' ? v.trim() : String(v)))
    .join(MULTIVALUED_DELIMITER);
}

/**
 * Returns { minimum_value, maximum_value } for a slot, checking the top-level
 * slot definition first (backward-compat), then falling back to the any_of
 * entry whose range is a numeric schema type.
 */
export function getNumericConstraints(slotDef, schema) {
  if (slotDef.minimum_value != null || slotDef.maximum_value != null) {
    return { minimum_value: slotDef.minimum_value, maximum_value: slotDef.maximum_value };
  }
  for (const entry of slotDef.any_of ?? []) {
    if (schema.types?.[entry.range] && (entry.minimum_value != null || entry.maximum_value != null)) {
      return { minimum_value: entry.minimum_value, maximum_value: entry.maximum_value };
    }
  }
  return {};
}
