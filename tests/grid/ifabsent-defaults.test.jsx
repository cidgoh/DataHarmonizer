import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import DataHarmonizer from '../../lib/DataHarmonizer.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

// Columns: name, status (ifabsent "string(draft)"), count (ifabsent "int(0)")
function setup(rows) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const dh = Object.create(DataHarmonizer.prototype);
  dh.slots = [{ name: 'name' }, { name: 'status', ifabsent: 'string(draft)' }, { name: 'count', ifabsent: 'int(0)' }];
  act(() => {
    dh.hot = new HotShim(root, {
      rowIndexing: 'visual',
      minSpareRows: 1,
      columns: [{ data: 0 }, { data: 1 }, { data: 2 }],
      data: rows,
    });
  });
  dh._addIfAbsentDefaultsHooks();
  // What the grid does on a second click and Enter: begin editing, then commit.
  const edit = (row, col, value) => {
    act(() => dh.hot.runHooks('afterBeginEditing', row, col));
    if (value !== undefined) act(() => dh.hot.setDataAtCell(row, col, value, 'edit'));
  };
  return { dh, hot: dh.hot, edit };
}
const sourceRow = (hot, p) => [0, 1, 2].map((c) => hot.getSourceDataAtCell(p, c));

describe('ifabsent defaults on the first value in an empty row', () => {
  it('fills the other empty cells once the value is committed', () => {
    const { hot, edit } = setup([['a', 'final', '3']]);
    edit(1, 0, 'b');
    expect(sourceRow(hot, 1)).toEqual(['b', 'draft', '0']);
    expect(sourceRow(hot, 0)).toEqual(['a', 'final', '3']);
  });

  it('fills the right row when a sorted view moves it on commit', () => {
    const { hot, edit } = setup([['b', 'final', '1'], ['c', 'final', '2']]);
    act(() => hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'asc' }));
    const spare = hot.countRows() - 1;
    const p = hot.toPhysicalRow(spare);
    edit(spare, 0, 'a');
    expect(hot.toVisualRow(p)).toBe(0); // the new row sorted to the top
    expect(sourceRow(hot, p)).toEqual(['a', 'draft', '0']);
    expect(sourceRow(hot, 0)).toEqual(['b', 'final', '1']);
    expect(sourceRow(hot, 1)).toEqual(['c', 'final', '2']);
  });

  it('does nothing after Escape, even when another row is edited later', () => {
    const { hot, edit } = setup([['a', '', '']]);
    edit(1, 0); // editor opened on the empty row, then Escape
    edit(0, 0, 'a2'); // a row that is not empty
    expect(sourceRow(hot, 0)).toEqual(['a2', null, null]); // not filled: the row was not empty
    expect(sourceRow(hot, 1)).toEqual([null, null, null]);
    act(() => hot.setDataAtCell(1, 1, 'x', 'edit')); // a later paste into the empty row
    expect(sourceRow(hot, 1)).toEqual([null, 'x', null]);
  });

  it('keeps a value the user typed and fills only empty cells', () => {
    const { hot, edit } = setup([]);
    edit(0, 2, '5');
    expect(sourceRow(hot, 0)).toEqual([null, 'draft', '5']);
  });
});
