import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import { matchCondition, makeColumn } from '../../lib/grid/columns.js';

// The column filter menu: off unless a column has `filter: true`; it reads and
// writes the filters plugin's conditions (Handsontable's filter_by_condition
// and filter_by_value).

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const host = [
  { _id: 'HUMAN', label: 'Homo sapiens' },
  { _id: 'PIG', label: 'Sus scrofa' },
  { _id: 'CHICKEN', label: 'Gallus gallus' },
];
const columns = [
  { name: 'id' },
  { name: 'host', type: 'key-value-list', source: host, filter: true },
  { name: 'tags', type: 'autocomplete', source: host, filter: true },
  { name: 'note', filter: true },
];
const rows = () => [
  ['a', 'HUMAN', 'PIG; CHICKEN', 'nasal swab'],
  ['b', 'PIG', 'PIG', 'Throat swab'],
  ['c', null, null, 'blood'],
  ['d', 'HUMAN', 'HUMAN', null],
];

function make(settings = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => {
    hot = new HotShim(root, { rowIndexing: 'visual', columns, data: rows(), ...settings });
  });
  return { hot, root };
}
const ids = (hot) => hot.getData().map((r) => r[0]);

describe('Filter conditions', () => {
  it('matches stored values and picklist labels, ignoring case', () => {
    const col = makeColumn(columns[1], 1);
    expect(matchCondition(col, 'HUMAN', 'eq', 'homo sapiens')).toBe(true);
    expect(matchCondition(col, 'HUMAN', 'contains', 'sap')).toBe(true);
    expect(matchCondition(col, 'HUMAN', 'begins_with', 'hum')).toBe(true);
    expect(matchCondition(col, 'HUMAN', 'not_contains', 'sus')).toBe(true);
    expect(matchCondition(col, null, 'empty')).toBe(true);
    expect(matchCondition(col, null, 'contains', 'x')).toBe(false);
    expect(matchCondition(col, null, 'by_value', [''])).toBe(true);
    const multi = makeColumn(columns[2], 2);
    expect(matchCondition(multi, 'PIG; CHICKEN', 'by_value', ['CHICKEN'])).toBe(true);
    expect(matchCondition(multi, 'PIG; CHICKEN', 'eq', 'gallus gallus')).toBe(true);
  });
});

describe('Column filter menu', () => {
  it('shows a filter button only on columns that turn it on', () => {
    const { root } = make();
    const heads = [...root.querySelectorAll('th.dhg-colhead')];
    expect(heads.map((th) => !!th.querySelector('.dhg-filter'))).toEqual([false, true, true, true]);
  });

  it('filters by condition and by value together, and lists values with labels', () => {
    const { hot } = make();
    const f = hot.getPlugin('filters');
    act(() => f.setColumnFilter(3, { op: 'contains', value: 'swab' }));
    expect(ids(hot)).toEqual(['a', 'b']);
    // The host list only counts rows the note filter keeps.
    expect(f.valueList(1)).toEqual([
      { key: 'HUMAN', label: 'Homo sapiens', count: 1 },
      { key: 'PIG', label: 'Sus scrofa', count: 1 },
    ]);
    act(() => f.setColumnFilter(1, { values: ['PIG'] }));
    expect(ids(hot)).toEqual(['b']);
    expect(f.getColumnFilter(1)).toEqual({ op: 'none', value: '', values: ['PIG'] });
    expect(f.isFiltered(1)).toBe(true);
    expect(f.exportConditions().map((c) => c.column)).toEqual([3, 1]);
    // Clearing in code clears the menu's conditions too.
    act(() => {
      f.clearConditions();
      f.filter();
    });
    expect(ids(hot)).toEqual(['a', 'b', 'c', 'd']);
    expect(f.isFiltered(1)).toBe(false);
  });

  it('lists each item of a multivalued cell and blanks', () => {
    const { hot } = make();
    const list = hot.getPlugin('filters').valueList(2);
    expect(list.map((it) => [it.key, it.count])).toEqual([
      ['CHICKEN', 1],
      ['HUMAN', 1],
      ['PIG', 2],
      ['', 1],
    ]);
  });

  it('keeps hidden rows apart from filtered rows', () => {
    const { hot } = make();
    act(() => hot.getPlugin('hiddenRows').hideRows([0]));
    act(() => hot.getPlugin('filters').setColumnFilter(3, { op: 'not_empty' }));
    expect(ids(hot)).toEqual(['a', 'b', 'c']);
    expect(hot.getPlugin('hiddenRows').getHiddenRows()).toEqual([0]);
  });

  it('applies the menu on OK: a condition and unticked values', () => {
    const { hot, root } = make();
    const btn = root.querySelectorAll('th.dhg-colhead')[1].querySelector('.dhg-filter');
    act(() => btn.click());
    const menu = document.querySelector('.dhg-filter-menu');
    expect(menu).toBeTruthy();
    const labels = [...menu.querySelectorAll('.dhg-filter-value span:first-of-type')].map((s) => s.textContent);
    expect(labels).toEqual(['Homo sapiens', 'Sus scrofa', '(Blank cells)']);
    // Untick "Sus scrofa" and the blank cells.
    const boxes = menu.querySelectorAll('.dhg-filter-value input');
    act(() => boxes[1].click());
    act(() => boxes[2].click());
    act(() => menu.querySelector('.dhg-filter-ok').click());
    expect(document.querySelector('.dhg-filter-menu')).toBeNull();
    expect(ids(hot)).toEqual(['a', 'd']);
    expect(btn.classList.contains('dhg-filtered')).toBe(true);

    // Reopen: the ticks show the filter; a condition replaces nothing else.
    act(() => btn.click());
    const menu2 = document.querySelector('.dhg-filter-menu');
    expect([...menu2.querySelectorAll('.dhg-filter-value input')].map((b) => b.checked)).toEqual([true, false, false]);
    const select = menu2.querySelector('.dhg-filter-op');
    act(() => {
      select.value = 'neq';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const input = menu2.querySelector('.dhg-filter-arg');
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(input, 'b');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => menu2.querySelector('.dhg-filter-ok').click());
    expect(hot.getPlugin('filters').getColumnFilter(1)).toEqual({ op: 'neq', value: 'b', values: ['HUMAN'] });
    expect(ids(hot)).toEqual(['a', 'd']);
  });

  it('Cancel leaves the filter as it was', () => {
    const { hot, root } = make();
    act(() => root.querySelectorAll('th.dhg-colhead')[3].querySelector('.dhg-filter').click());
    const menu = document.querySelector('.dhg-filter-menu');
    act(() => menu.querySelectorAll('.dhg-filter-value input')[0].click());
    act(() => menu.querySelector('.dhg-filter-cancel').click());
    expect(ids(hot)).toEqual(['a', 'b', 'c', 'd']);
    expect(hot.getPlugin('filters').isFiltered(3)).toBe(false);
  });

  it('a click on the filter button does not select the column or open help', () => {
    const { hot, root } = make();
    let help = 0;
    hot.addHook('beforeOnCellMouseDown', (e, coords) => {
      if (coords.row < 0) help++;
    });
    act(() => root.querySelectorAll('th.dhg-colhead')[1].querySelector('.dhg-filter').click());
    expect(help).toBe(0);
    expect(hot.getSelected()).toBeUndefined();
    act(() => document.querySelector('.dhg-filter-cancel').click());
  });
});
