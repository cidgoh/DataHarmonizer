// Checks the Form tab's tables and points each problem at a cell.
//
// Two kinds of problem:
//   - cell checks driven by the Form tab's own schema (form_editor.schema.yaml):
//     a required column left empty, a value that doesn't match the column's
//     pattern, or a value that isn't on the column's menu;
//   - the form engine's own checks (buildFormModel's problems), such as a rule
//     that points at a name the form doesn't have, placed on the cell that
//     holds that name.
//
// A problem: { table, index, field, text, level, ref }, where index is the
// row's position in tables[table] (none for the Form details panel), or
// index null when the problem can't be placed on a row.

import { tableFields, tableUniqueKeys } from './editorSchema.js';
import { DELIM, ruleGroups } from './formTables.js';

const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const split = (v) => (blank(v) ? [] : Array.isArray(v) ? v.map(String) : String(v).split(DELIM).map((x) => x.trim()).filter(Boolean));
const isEmptyRow = (r) => !r || !Object.entries(r).some(([k, x]) => !k.startsWith('_') && x !== '' && x !== null && x !== undefined && x !== false);

/** The Form tab tables, in the order problems are listed and stepped through. */
export const TABLE_ORDER = ['details', 'items', 'sections', 'values', 'rules', 'messages'];

/**
 * Cell checks for every row of every table.
 *   tables     the Form tab's tables (variationToTables)
 *   details    the form's own settings, as the Form details panel shows them
 *   allowed    (table, row, field) -> the values the cell's menu offers (an
 *              array or Set), or null when the cell takes any value
 */
export function checkCells(tables, details, allowed) {
  const out = [];
  const check = (table, row, index) => {
    for (const f of tableFields(table)) {
      if (f.readonly) continue;
      const value = row[f.name];
      if (f.range === 'boolean') continue;
      if (blank(value)) {
        if (f.required && !(table === 'rules' && f.name === 'name')) {
          out.push({ table, index, field: f.name, level: 'error', empty: true, text: `${f.title} is required.` });
        }
        continue;
      }
      const values = f.multivalued ? split(value) : [String(value)];
      if (f.pattern) {
        const re = new RegExp(f.pattern);
        for (const v of values) {
          if (re.test(v)) continue;
          // An id pattern (no spaces) or a whitespace-minimized one (single spaces between words).
          const why = re.test('a b') ? 'it should have no spaces at either end and only single spaces between words'
            : 'it should start with a letter or "_" and have no spaces';
          out.push({ table, index, field: f.name, level: 'error', ref: v, text: `"${v}" isn't a valid ${f.title.toLowerCase()}: ${why}.` });
        }
      }
      let menu = allowed?.(table, row, f);
      if (!menu && f.enumValues) menu = f.enumValues.map((x) => x.value);
      if (!menu) continue;
      const ok = menu instanceof Set ? menu : new Set(menu);
      for (const v of values) {
        if (!ok.has(v)) out.push({ table, index, field: f.name, level: 'error', ref: v, text: `"${v}" is not on the ${f.title} menu.` });
      }
    }
  };
  // Unique keys (form_editor.schema.yaml): a later row that repeats a key is flagged.
  const unique = (table, rows) => {
    for (const slots of tableUniqueKeys(table)) {
      const seen = new Map();
      rows.forEach((row, index) => {
        if (isEmptyRow(row)) return;
        const vals = slots.map((x) => String(row[x] ?? '').trim());
        if (vals.some((v) => !v)) return;
        if (table === 'rules' && vals[0].toLowerCase() === 'or') return;
        const k = vals.join('\u0000');
        if (seen.has(k)) {
          const field = slots[slots.length - 1];
          const title = tableFields(table).find((f) => f.name === field)?.title ?? field;
          out.push({ table, index, field, level: 'error', ref: vals[vals.length - 1], text: `${title} "${vals.join(' ')}" is used again here (first in row ${seen.get(k) + 1}); it must be unique.` });
        } else seen.set(k, index);
      });
    }
  };
  if (details) check('details', details, null);
  for (const table of TABLE_ORDER.slice(1)) {
    (tables?.[table] ?? []).forEach((row, index) => {
      if (!isEmptyRow(row)) check(table, row, index);
    });
    unique(table, tables?.[table] ?? []);
  }
  return out;
}

/**
 * Place the form engine's problems on table rows.
 *   problems   buildFormModel(...).problems
 *   tables     the Form tab's tables
 *   enumOf     question name -> the enumeration its menu comes from
 */
export function placeModelProblems(problems, tables, enumOf = () => null) {
  return (problems ?? []).map((p) => {
    const w = p.where;
    const base = { level: p.level ?? 'warning', text: p.text, table: w?.table ?? null, index: null, field: w?.field ?? null, ref: w?.ref ?? null };
    if (!w?.table) return base;
    if (w.table === 'details') return base;
    const rows = tables?.[w.table] ?? [];
    const has = (r, field, ref) => split(r?.[field]).includes(ref);
    let index = -1;
    if (w.table === 'rules') {
      const g = ruleGroups(rows).find((x) => String(x.rows[0].name ?? '').trim() === w.name);
      if (g) {
        const at = w.ref ? g.rows.findIndex((r) => has(r, w.field, w.ref)) : -1;
        index = g.start + Math.max(0, at);
      }
    } else if (w.table === 'values') {
      const eq = String(w.name ?? '').indexOf('=');
      const q = eq > 0 ? w.name.slice(0, eq) : '';
      const v = eq > 0 ? w.name.slice(eq + 1) : w.name;
      const e = enumOf(q);
      index = rows.findIndex((r) => String(r.value) === v && (!e || r.enum === e));
    } else {
      const key = w.table === 'messages' ? 'id' : 'name';
      const matches = rows.map((r, i) => (String(r?.[key] ?? '') === w.name ? i : -1)).filter((i) => i >= 0);
      // A name used twice: point at the second use.
      index = matches.length > 1 && p.level === 'error' ? matches[1] : matches[0] ?? -1;
    }
    return index >= 0 ? { ...base, index } : { ...base, field: null };
  });
}

/**
 * Every problem, placed and in table order, with one problem per cell value:
 * the form engine's wording wins over a cell check of the same value.
 */
export function mergeProblems(cellProblems, modelProblems) {
  const key = (p) => `${p.table}|${p.index}|${p.field}|${p.ref ?? ''}`;
  const seen = new Set(modelProblems.filter((p) => p.ref).map(key));
  const all = [...modelProblems, ...cellProblems.filter((p) => !seen.has(key(p)))];
  const rank = (p) => (p.table ? TABLE_ORDER.indexOf(p.table) : TABLE_ORDER.length);
  const col = (p) => {
    const i = p.table ? tableFields(p.table).findIndex((f) => f.name === p.field) : -1;
    return i < 0 ? 0 : i;
  };
  return all
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || (a.p.index ?? -1) - (b.p.index ?? -1) || col(a.p) - col(b.p) || a.i - b.i)
    .map(({ p }) => p);
}
