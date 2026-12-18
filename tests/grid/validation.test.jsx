import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import { makeColumn } from '../../lib/grid/columns.js';
import { makeValidator, validateRows } from '../../grid-prototype/demo/validator.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const nullMenu = [{ _id: 'Missing', label: 'Missing' }, { _id: 'Not Applicable', label: 'Not Applicable' }];
const slots = [
  { name: 'id', datatype: 'xsd:token', required: true },
  { name: 'details', datatype: 'xsd:token', sources: ['NullValueMenu'] }, // any_of: string or NullValueMenu
  { name: 'specimen', datatype: null, sources: ['SpecimenMenu', 'NullValueMenu'] }, // menus only
  { name: 'collected', datatype: 'xsd:date', sources: ['NullValueMenu'], required: true },
  { name: 'count', datatype: 'xsd:integer', sources: ['NullValueMenu'] },
];
const columns = [
  makeColumn({ name: 'id' }, 0),
  makeColumn({ name: 'details', source: nullMenu }, 1),
  makeColumn({ name: 'specimen', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }, ...nullMenu] }, 2),
  makeColumn({ name: 'collected', type: 'dh.date', source: nullMenu }, 3, { dateFormat: 'yyyy-MM-dd' }),
  makeColumn({ name: 'count', source: nullMenu }, 4),
];

describe('Outside validator', () => {
  const check = makeValidator(slots, columns);

  it('accepts free text or a null value in a string-or-NullValueMenu slot', () => {
    expect(check(['s1', 'sampled at a clinic', 'GENEPIO:1', '2024-03-01', '3'])).toEqual({});
    expect(check(['s1', 'Missing', 'Missing', 'Not Applicable', 'Missing'])).toEqual({});
  });

  it('accepts an integer where a decimal is expected', () => {
    const dec = makeValidator([{ name: 'ct', datatype: 'xsd:decimal', sources: ['NullValueMenu'] }], [makeColumn({ name: 'ct', source: nullMenu }, 0)]);
    for (const v of ['45', 45, '-3', '+7', '45.5', '.5', '45.', ' 12 ', 'Missing']) expect(dec([v])).toEqual({});
    for (const v of ['4,5', '0x1A', 'Infinity', '1e3', 'abc']) expect(dec([v])[0]).toBe('Expected a number, or a menu value');
  });

  it('rejects text not in a menu-only slot, and a wrong form where a datatype applies', () => {
    const e = check(['s1', 'x', 'throat', '01/03/2024', 'three']);
    expect(e[2]).toBe('Not in menu: throat');
    expect(e[3]).toMatch(/Expected yyyy-MM-dd, or a menu value/);
    expect(e[4]).toMatch(/Expected an integer, or a menu value/);
    expect(e[1]).toBeUndefined();
  });

  it('marks empty required fields', () => {
    expect(check(['', null, null, '', null])).toEqual({ 0: 'This field is required', 3: 'This field is required' });
  });
});

describe('Validating shown rows or all records, stepping like search', () => {
  const data = [
    ['s1', null, 'oops', '2024-01-01', null],
    ['s2', null, 'GENEPIO:1', 'bad', null],
    ['s3', null, 'GENEPIO:1', '2024-01-01', null],
    ['s4', null, 'nope', '2024-01-01', null],
  ];
  const make = () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, {
        columns: [{ name: 'id' }, { name: 'details', source: nullMenu }, { name: 'specimen', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }, ...nullMenu] }, { name: 'collected', type: 'dh.date', source: nullMenu, flatpickrConfig: { dateFormat: 'yyyy-MM-dd' } }, { name: 'count', source: nullMenu }],
        data: data.map((r) => [...r]),
      });
    });
    return hot;
  };

  it('reads only the shown rows, or every record', () => {
    const hot = make();
    const check = makeValidator(slots, hot.model.columns);
    act(() => hot.getPlugin('hiddenRows').hideRows([1, 3]));
    expect(hot.rowsIn('shown')).toEqual([0, 2]);
    expect(hot.rowsIn('all')).toEqual([0, 1, 2, 3]);
    const shown = validateRows(hot.rowsIn('shown'), (r) => hot.getDataAtRow(r), check);
    expect(Object.keys(shown.invalid).map(Number)).toEqual([0]);
    const all = validateRows(hot.rowsIn('all'), (r) => hot.getDataAtRow(r), check);
    expect(all.cells.map((c) => [c.row, c.col])).toEqual([[0, 2], [1, 3], [3, 2]]);
  });

  it('steps to a problem in a hidden row by showing that row first', () => {
    const hot = make();
    const check = makeValidator(slots, hot.model.columns);
    act(() => hot.getPlugin('hiddenRows').hideRows([1, 3]));
    const { cells } = validateRows(hot.rowsIn('all'), (r) => hot.getDataAtRow(r), check);
    // Shown scope: only the problem in a shown row.
    expect(hot.model.cellOrder(cells).map((c) => c.row)).toEqual([0]);
    let hit;
    act(() => (hit = hot.stepThrough(cells, 1, { scope: 'all' })));
    expect([hit.row, hit.col, hit.index, hit.total]).toEqual([0, 2, 0, 3]);
    act(() => (hit = hot.stepThrough(cells, 1, { scope: 'all' })));
    expect([hit.row, hit.col]).toEqual([1, 3]);
    expect(hot.getPlugin('hiddenRows').isHidden(1)).toBe(false); // revealed
    expect(hot.getPlugin('hiddenRows').isHidden(3)).toBe(true);
    expect(hot.getSelectedLast().slice(0, 2)).toEqual([1, 3]);
    act(() => (hit = hot.stepThrough(cells, -1, { scope: 'all' })));
    expect([hit.row, hit.col]).toEqual([0, 2]);
  });

  it('puts hidden rows where they would sit in a sorted view', () => {
    const hot = make();
    act(() => hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'desc' }));
    act(() => hot.getPlugin('hiddenRows').hideRows([2]));
    const list = [0, 1, 2, 3].map((row) => ({ row, col: 0 }));
    expect(hot.model.cellOrder(list, { scope: 'all' }).map((c) => c.row)).toEqual([3, 2, 1, 0]);
    expect(hot.model.cellOrder(list).map((c) => c.row)).toEqual([3, 1, 0]);
  });
});
