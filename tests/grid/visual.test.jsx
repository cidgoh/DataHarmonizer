import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';

// rowIndexing: 'visual' follows Handsontable's row numbering, which
// DataHarmonizer 2 and Schema Builder are written against.

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const columns = [{ name: 'id' }, { name: 'name' }, { name: 'rank' }];
const rows = () => [
  ['a', 'Cherry', 3],
  ['b', 'Apple', 1],
  ['c', 'Banana', 2],
];

function make(settings = {}) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => {
    hot = new HotShim(root, { rowIndexing: 'visual', columns, data: rows(), ...settings });
  });
  return hot;
}

describe('Visual rows, as in Handsontable', () => {
  it('reads visual rows after a sort and physical rows from the source', () => {
    const hot = make();
    act(() => hot.getPlugin('multiColumnSorting').sort({ column: 1, sortOrder: 'asc' }));
    expect(hot.getDataAtCell(0, 1)).toBe('Apple');
    expect(hot.getSourceDataAtCell(0, 1)).toBe('Cherry');
    expect(hot.toPhysicalRow(0)).toBe(1);
    expect(hot.toVisualRow(0)).toBe(2);
    expect(hot.getData().map((r) => r[0])).toEqual(['b', 'c', 'a']);
    expect(hot.getPlugin('multiColumnSorting').getSortConfig()).toEqual([{ column: 1, sortOrder: 'asc' }]);
  });

  it('sorts by several columns with a compare function factory', () => {
    const hot = make({
      data: [
        ['x', 'B', 2],
        ['y', 'A', 2],
        ['z', 'C', 1],
      ],
      multiColumnSorting: {
        compareFunctionFactory: (order) => (a, b) =>
          (order === 'asc' ? 1 : -1) * (typeof a === 'number' ? a - b : String(a).localeCompare(String(b))),
      },
    });
    act(() =>
      hot.getPlugin('multiColumnSorting').sort([
        { column: 2, sortOrder: 'asc' },
        { column: 1, sortOrder: 'asc' },
      ])
    );
    expect(hot.getData().map((r) => r[0])).toEqual(['z', 'y', 'x']);
  });

  it('keeps visual numbers for hidden rows and drops filtered rows from them', () => {
    const hot = make();
    act(() => hot.getPlugin('hiddenRows').hideRows([1]));
    expect(hot.countRows()).toBe(3);
    expect(hot.getPlugin('hiddenRows').getHiddenRows()).toEqual([1]);
    expect(hot.getDataAtCell(2, 0)).toBe('c');

    const filters = hot.getPlugin('filters');
    act(() => {
      filters.clearConditions();
      filters.addCondition(0, 'eq', ['###NO_ROW_MATCH###']);
      filters.filter();
    });
    expect(hot.countRows()).toBe(0);
    expect(hot.countSourceRows()).toBe(3);
    expect(hot.toVisualRow(0)).toBe(null);
    act(() => {
      filters.clearConditions();
      filters.filter();
    });
    expect(hot.countRows()).toBe(3);
    // Hidden rows were left as they were.
    expect(hot.getPlugin('hiddenRows').getHiddenRows()).toEqual([1]);
  });

  it('gives change hooks visual rows, and writes what beforeChange leaves', () => {
    const hot = make();
    act(() => hot.getPlugin('multiColumnSorting').sort({ column: 1, sortOrder: 'asc' }));
    const seen = [];
    hot.addHook('beforeChange', (changes) => {
      seen.push(['before', changes[0][0]]);
      changes[0][3] = changes[0][3].toUpperCase();
    });
    hot.addHook('afterChange', (changes, source) => seen.push(['after', changes[0][0], source]));
    act(() => hot.setDataAtCell(0, 1, 'apricot'));
    expect(seen).toEqual([
      ['before', 0],
      ['after', 0, 'edit'],
    ]);
    // Visual row 0 was physical row 1 (Apple).
    expect(hot.getSourceDataAtCell(1, 1)).toBe('APRICOT');
  });

  it('selects and reports visual rows', () => {
    const hot = make();
    act(() => hot.getPlugin('multiColumnSorting').sort({ column: 1, sortOrder: 'desc' }));
    const got = [];
    hot.addHook('afterSelection', (r, c) => got.push([r, c]));
    act(() => hot.selectCell(0, 1));
    expect(hot.getSelected()).toEqual([[0, 1, 0, 1]]);
    expect(got).toEqual([[0, 1]]);
    expect(hot.selection.focus.row).toBe(0); // Cherry is physical row 0 and first when descending
  });

  it('calls cells() with physical rows and merges stored cell meta', () => {
    const calls = [];
    const hot = make({
      cells(row, col) {
        calls.push(row);
        return row === 1 && col === 1 ? { readOnly: true, className: 'tabFieldTd' } : {};
      },
    });
    act(() => hot.getPlugin('multiColumnSorting').sort({ column: 1, sortOrder: 'asc' }));
    const meta = hot.getCellMeta(0, 1); // visual 0 = physical 1
    expect(meta.readOnly).toBe(true);
    expect(meta.className).toBe('tabFieldTd');
    expect(calls).toContain(1);
    hot.setCellMeta(0, 0, 'locales', { fr: {} });
    expect(hot.getCellMeta(0, 0).locales).toEqual({ fr: {} });
    expect(hot._isReadOnly(1, 1)).toBe(true);
    expect(hot._isReadOnly(0, 1)).toBe(false);
  });

  it('moves rows by hand and reports it with visual rows', () => {
    const hot = make();
    const events = [];
    hot.addHook('beforeRowMove', (moved, finalIndex) => events.push(['before', moved, finalIndex]));
    hot.addHook('afterRowMove', (moved, finalIndex, drop, possible, changed) => events.push(['after', moved, finalIndex, changed]));
    act(() => hot.getPlugin('manualRowMove').moveRow(2, 0));
    expect(hot.getData().map((r) => r[0])).toEqual(['c', 'a', 'b']);
    expect(events).toEqual([
      ['before', [2], 0],
      ['after', [2], 0, true],
    ]);
    hot.addHook('beforeRowMove', () => false);
    act(() => hot.getPlugin('manualRowMove').moveRow(0, 2));
    expect(hot.getData().map((r) => r[0])).toEqual(['c', 'a', 'b']);
  });

  it('removes visual rows and gives the row hooks index, amount and physical rows', () => {
    const hot = make();
    act(() => hot.getPlugin('multiColumnSorting').sort({ column: 1, sortOrder: 'asc' }));
    let got = null;
    hot.addHook('afterRemoveRow', (index, amount, physicalRows) => (got = [index, amount, physicalRows]));
    act(() => hot.alter('remove_row', 0, 1)); // Apple, physical 1
    expect(got).toEqual([0, 1, [1]]);
    expect(hot.getSourceData().map((r) => r[1])).toEqual(['Cherry', 'Banana']);
  });

  it('works on object rows through column data props', () => {
    const data = [
      { key: 'k1', fr: 'un' },
      { key: 'k2', fr: null },
    ];
    const hot = make({ columns: [{ data: 'key', readOnly: true }, { data: 'fr' }], data });
    expect(hot.getDataAtCell(1, 0)).toBe('k2');
    expect(hot.propToCol('fr')).toBe(1);
    let prop = null;
    hot.addHook('afterChange', (changes) => (prop = changes[0][1]));
    act(() => hot.setDataAtCell(1, 1, 'deux'));
    expect(data[1].fr).toBe('deux');
    expect(prop).toBe('fr');
    expect(hot.getSourceDataAtRow(1)).toBe(data[1]);
  });

  it('builds the object-form context menu with separators, hidden and disabled items', () => {
    const hot = make({
      contextMenu: {
        items: {
          remove_row: {},
          hsep1: '---------',
          secret: { name: 'Secret', hidden: () => true },
          later: { name: () => 'Later', disabled: () => true },
        },
      },
    });
    const items = hot.contextMenuItems();
    expect(items.map((i) => (i.separator ? '-' : i.name))).toEqual(['Remove row(s)', '-', 'Later']);
    expect(items[2].disabled).toBe(true);
  });

  it('notices a key hook that stops the event', () => {
    const hot = make();
    hot.addHook('beforeKeyDown', (e) => {
      if (e.key === 'n') e.stopImmediatePropagation();
    });
    expect(hot._runEventHook('beforeKeyDown', new KeyboardEvent('keydown', { key: 'n' }))).toBe(true);
    expect(hot._runEventHook('beforeKeyDown', new KeyboardEvent('keydown', { key: 'x' }))).toBe(false);
  });

  it('runs beforeRender before drawing and stores tick-box values', () => {
    let n = 0;
    const hot = make({ columns: [{ name: 'id' }, { name: 'ok', type: 'checkbox', checkedTemplate: true, uncheckedTemplate: false }] });
    hot.addHook('beforeRender', () => n++);
    act(() => hot.render());
    expect(n).toBeGreaterThan(0);
    const box = hot.rootElement.querySelector('td[data-c="1"] input[type="checkbox"]');
    expect(box).not.toBeNull();
    act(() => box.click());
    expect(hot.getSourceDataAtCell(0, 1)).toBe(true);
  });
});
