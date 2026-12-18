import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import DataHarmonizer from '../../lib/DataHarmonizer.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

function schemaTab(rows) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  let hot;
  act(() => (hot = new HotShim(root, { rowIndexing: 'visual', columns: [{ data: 0 }], data: rows })));
  // Just what getLocales() reads from a Schema Builder Schema tab.
  return { hot, template_name: 'Schema', schema: { name: 'DH_LinkML' }, current_selection: [0] };
}

describe('Schema locales kept as cell meta', () => {
  it('keeps a locale added to a schema that had none', () => {
    const dh = schemaTab([['b'], ['a']]);
    DataHarmonizer.prototype.getLocales.call(dh).fr = {};
    expect(DataHarmonizer.prototype.getLocales.call(dh)).toEqual({ fr: {} });
    expect(dh.hot.getCellMeta(0, 0).locales).toEqual({ fr: {} });
  });

  it('follows its schema row through a sort and a hidden row', () => {
    const dh = schemaTab([['b'], ['a'], ['c']]);
    act(() => dh.hot.setCellMeta(0, 0, 'locales', { fr: {} }));
    act(() => dh.hot.getPlugin('multiColumnSorting').sort({ column: 0, sortOrder: 'asc' }));
    expect(dh.hot.getCellMeta(1, 0).locales).toEqual({ fr: {} }); // 'b' is now second
    expect(dh.hot.getCellMeta(0, 0).locales).toBeUndefined();
    act(() => dh.hot.getPlugin('hiddenRows').hideRows([0]));
    expect(dh.hot.getCellMeta(1, 0).locales).toEqual({ fr: {} });
  });
});
