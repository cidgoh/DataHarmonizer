import { splitMulti, parseDate } from '../../lib/grid/columns.js';

/*
 * A small stand-in for DataHarmonizer's Validator. It lives outside the grid,
 * as DataHarmonizer's does: it reads values for the rows it is given and
 * returns invalid cells keyed by physical (record) row. The grid only renders
 * the marks and steps through them (HotShim.stepThrough).
 *
 * A slot whose range is any_of [a datatype, a menu] (for example a string or
 * NullValueMenu's "Missing") accepts a value that fits either one, as
 * DataHarmonizer's anyOfValidators do. Only a slot whose ranges are all menus
 * rejects text that is not in a menu.
 */

const STRINGISH = new Set(['xsd:token', 'xsd:string', 'string', 'xsd:anyURI', 'Provenance']);
const DATE_KINDS = new Set(['date', 'datetime', 'time']);
// XML Schema lexical forms (no hex, no "Infinity", which Number() would take)
const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const FLOAT = /^([+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?|[+-]?INF|NaN)$/;

/** Checks one value against the slot's datatype; returns a message or null. */
function datatypeProblem(slot, column, v) {
  const t = slot.datatype;
  if (DATE_KINDS.has(column.editor) && column.format) return parseDate(v, column.format) ? null : `Expected ${column.format}`;
  const n = String(v).trim();
  if (t === 'xsd:integer' || t === 'xsd:int' || t === 'xsd:nonNegativeInteger') return INTEGER.test(n) ? null : 'Expected an integer';
  // An integer is a decimal too: 45 passes as well as 45.5, .5 and 45.
  if (t === 'xsd:decimal') return DECIMAL.test(n) ? null : 'Expected a number';
  if (t === 'xsd:float' || t === 'xsd:double') return FLOAT.test(n) ? null : 'Expected a number';
  return null; // strings and other types: any text
}

/**
 * makeValidator(slots, columns) -> validateRow(values) returning {col: message}.
 * slots: DataHarmonizer slots (datatype, sources, required); columns: grid columns.
 */
export function makeValidator(slots, columns) {
  return (values) => {
    const out = {};
    slots.forEach((slot, c) => {
      const column = columns[c] || {};
      const v = values[c];
      if (v === null || v === undefined || v === '') {
        if (slot.required) out[c] = 'This field is required';
        return;
      }
      const menu = column.optionById;
      const parts = column.editor === 'multi' ? splitMulti(v) : [String(v)];
      const bad = [];
      for (const x of parts) {
        if (menu?.has(x)) continue; // a menu value is always fine
        if (!slot.datatype) {
          if (menu) bad.push(`Not in menu: ${x}`);
          continue;
        }
        const p = datatypeProblem(slot, column, x);
        if (p) bad.push(menu ? `${p}, or a menu value` : p);
      }
      if (bad.length) out[c] = bad.join('; ');
    });
    return out;
  };
}

/**
 * Validate the given physical rows. getRow(r) returns that row's values.
 * Returns { invalid: {row: {col: message}}, cells: [{row, col, message}] }.
 */
export function validateRows(rows, getRow, validateRow) {
  const invalid = {};
  const cells = [];
  for (const r of rows) {
    const errs = validateRow(getRow(r));
    for (const c in errs) {
      (invalid[r] ||= {})[c] = errs[c];
      cells.push({ row: r, col: Number(c), message: errs[c] });
    }
  }
  return { invalid, cells };
}
