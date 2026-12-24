// Checks a form answer with DataHarmonizer's own Validator, so a form and the
// DataHarmonizer grid accept the same values: number and date formats,
// minimum_value / maximum_value, pattern, and menu values.

import Validator from '../Validator';
import { MULTIVALUED_DELIMITER } from '../utils/fields';
import { describeStructuredPattern, isCasePattern, uiText } from '../utils/structuredPattern';

export const DATE_FORMATS = {
  dateFormat: 'yyyy-MM-dd',
  datetimeFormat: 'yyyy-MM-dd hh:mm aa',
  timeFormat: 'hh:mm aa',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "start/end" as [start, end] ('' where missing). */
export function splitRange(v) {
  const s = String(v ?? '');
  const i = s.indexOf('/');
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)];
}

function friendly(msg, q, lang = null) {
  if (!msg) return msg;
  if (/less than minimum/i.test(msg)) return `The lowest allowed value is ${q.minimum}.`;
  if (/greater than maximum/i.test(msg)) return `The highest allowed value is ${q.maximum}.`;
  if (/does not match structured pattern/i.test(msg)) {
    if (!isCasePattern(q.slot)) return 'This doesn\'t match the expected form.';
    const words = describeStructuredPattern(q.slot, lang);
    return uiText('form-pattern-not-fit', lang, { rule: `${words.charAt(0).toLowerCase()}${words.slice(1)}` });
  }
  if (/does not match pattern/i.test(msg)) return 'This doesn\'t match the expected form.';
  if (/xsd:integer/i.test(msg)) return 'Enter a whole number.';
  if (/xsd:(decimal|float|double)/i.test(msg)) return 'Enter a number.';
  if (/xsd:dateTime/i.test(msg)) return `Enter a date and time as ${DATE_FORMATS.datetimeFormat}.`;
  if (/xsd:date/i.test(msg)) return `Enter a date as ${DATE_FORMATS.dateFormat}.`;
  if (/xsd:time/i.test(msg)) return `Enter a time as ${DATE_FORMATS.timeFormat}.`;
  if (/not allowed/i.test(msg)) return 'This value is not in the picklist.';
  if (/too few/i.test(msg)) return `Give at least ${q.slot.minimum_cardinality} entries.`;
  if (/too many/i.test(msg)) return `Give at most ${q.slot.maximum_cardinality} entries.`;
  return msg;
}

/**
 * A checker for one form model: check(question, value) gives a message, or
 * undefined when the value is fine. Empty values pass (required questions are
 * counted separately, since they only matter while shown).
 */
export function makeChecker(model) {
  // The form's language: the one picked, else the schema's own.
  const lang = model.locale || model.schema?.in_language || null;
  let validator = null;
  try {
    validator = new Validator(model.schema, MULTIVALUED_DELIMITER, DATE_FORMATS);
    validator.useTargetClass(model.className);
  } catch (e) {
    console.warn('Form: DataHarmonizer validator not available', e);
    validator = null;
  }
  const cache = new Map();
  const slotCheck = (q) => {
    if (!validator) return null;
    if (!cache.has(q.id)) {
      let fn = null;
      try {
        fn = validator.getValidatorForSlot(q.id);
      } catch (e) {
        fn = null;
      }
      cache.set(q.id, fn);
    }
    return cache.get(q.id);
  };
  return (q, value) => {
    const blank = value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);
    if (blank) return undefined;
    if (q.kind === 'daterange') {
      const [a, b] = splitRange(value);
      if (!a || !b) return 'Give both a start and an end date.';
      if (!ISO_DATE.test(a) || !ISO_DATE.test(b)) return `Enter both dates as ${DATE_FORMATS.dateFormat}.`;
      if (a > b) return 'The start date is after the end date.';
      if (q.minimum !== undefined && q.minimum !== null && a < String(q.minimum)) return `The earliest allowed date is ${q.minimum}.`;
      if (q.maximum !== undefined && q.maximum !== null && b > String(q.maximum)) return `The latest allowed date is ${q.maximum}.`;
      return undefined;
    }
    const fn = slotCheck(q);
    if (!fn) return undefined;
    const text = Array.isArray(value) ? value.join(MULTIVALUED_DELIMITER) : String(value);
    try {
      return friendly(fn(text), q, lang) || undefined;
    } catch (e) {
      return undefined;
    }
  };
}
