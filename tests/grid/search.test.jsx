import { describe, it, expect, beforeAll } from 'vitest';
import { act } from 'react';
import HotShim from '../../lib/grid/HotShim.jsx';
import { GridModel } from '../../lib/grid/GridModel.js';
import { makeColumn } from '../../lib/grid/columns.js';
import { makeSimServer } from '../../grid-prototype/demo/simServer.js';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

const specimen = { name: 'specimen', type: 'key-value-list', source: [{ _id: 'GENEPIO:1', label: 'Nasal swab' }, { _id: 'GENEPIO:2', label: 'Throat swab' }, { _id: 'GENEPIO:3', label: 'Blood' }] };
const model = () =>
  new GridModel({
    columns: [makeColumn({ name: 'id' }, 0), makeColumn(specimen, 1), makeColumn({ name: 'note' }, 2)],
    data: [
      ['s1', 'GENEPIO:3', 'swab later'],
      ['s2', 'GENEPIO:1', null],
      ['s3', 'GENEPIO:2', null],
      ['s4', 'GENEPIO:3', null],
      ['s5', 'GENEPIO:1', 'nasal'],
    ],
  });
const cells = (list) => list.map((h) => [h.row, h.col]);

describe('Search on raw rows', () => {
  it('matches shown labels and stored values, hidden rows included, in record order', () => {
    const m = model();
    expect(cells(m.search('SWAB'))).toEqual([[0, 2], [1, 1], [2, 1], [4, 1]]);
    expect(cells(m.search('genepio:3'))).toEqual([[0, 1], [3, 1]]);
    m.hideRows([1]);
    expect(m.searchRows()).toEqual([0, 3]); // hidden record 1 is not part of this query
    m.search('swab');
    expect(m.searchRows()).toEqual([0, 1, 2, 4]);
    expect(cells(m.searchOrder())).toEqual([[0, 2], [2, 1], [4, 1]]); // what < > step through
  });

  it('steps in on-screen order after a sort, row-first or column-first, wrapping round', () => {
    const m = model();
    m.search('swab');
    m.setSort(1, -1); // Throat, Nasal, Nasal, Blood, Blood
    expect(cells(m.searchOrder())).toEqual([[2, 1], [1, 1], [4, 1], [0, 2]]);
    let at = m.searchStep(null, 1);
    expect([at.row, at.col, at.index, at.total]).toEqual([2, 1, 0, 4]);
    at = m.searchStep(at, 1);
    expect([at.row, at.col]).toEqual([1, 1]);
    at = m.searchStep({ row: 0, col: 2 }, 1);
    expect([at.row, at.col]).toEqual([2, 1]); // wraps to the top
    at = m.searchStep({ row: 2, col: 1 }, -1);
    expect([at.row, at.col]).toEqual([0, 2]); // wraps to the bottom
    at = m.searchStep({ row: 4, col: 0 }, -1); // from a cell that is not a match
    expect([at.row, at.col]).toEqual([1, 1]);
    expect(cells(m.searchOrder({ byColumn: true }))).toEqual([[2, 1], [1, 1], [4, 1], [0, 2]]);
    m.setSort(null);
    expect(cells(m.searchOrder({ byColumn: true }))).toEqual([[1, 1], [2, 1], [4, 1], [0, 2]]);
  });

  it('keeps results current after edits, undo, row removal and hidden columns', () => {
    const m = model();
    m.search('swab');
    m.setCells([[3, 1, 'GENEPIO:2'], [1, 1, 'GENEPIO:3']]);
    expect(cells(m.searchResults())).toEqual([[0, 2], [2, 1], [3, 1], [4, 1]]);
    m.undo();
    expect(cells(m.searchResults())).toEqual([[0, 2], [1, 1], [2, 1], [4, 1]]);
    m.removeRows([0]);
    expect(cells(m.searchResults())).toEqual([[0, 1], [1, 1], [3, 1]]);
    m.hideColumns([1]);
    expect(m.searchResults()).toEqual([]);
    m.showColumns([1]);
    expect(m.searchResults()).toHaveLength(3);
  });
});

describe('search plugin in the adapter', () => {
  it('highlights matches and next() selects them in screen order', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, { columns: [{ name: 'id' }, specimen, { name: 'note' }], data: model().rows.map((r) => [...r]) });
    });
    const search = hot.getPlugin('search');
    act(() => search.query('nasal'));
    expect(search.rows()).toEqual([1, 4]);
    expect(root.querySelectorAll('td.htSearchResult')).toHaveLength(3);
    act(() => hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'desc' }));
    let hit;
    act(() => (hit = search.next()));
    expect([hit.row, hit.col]).toEqual([4, 1]);
    act(() => (hit = search.next()));
    expect([hit.row, hit.col]).toEqual([4, 2]);
    expect(hot.getSelectedLast()).toEqual([4, 2, 4, 2]);
    act(() => (hit = search.next()));
    expect([hit.row, hit.col]).toEqual([1, 1]);
    act(() => (hit = search.previous()));
    expect([hit.row, hit.col]).toEqual([4, 2]);
  });

  it('asks the server in paged mode and stops at the limit', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    let hot;
    act(() => {
      hot = new HotShim(root, { columns: [{ name: 'id' }, specimen], data: [], height: 600 });
    });
    const server = makeSimServer({ columns: hot.model.columns, slots: [], total: 20000, latency: 0 });
    await act(async () => {
      await hot.setDataSource(server, { pageSize: 50, maxPages: 4 });
    });
    let list;
    await act(async () => {
      list = await hot.getPlugin('search').query('SIM-001999');
    });
    expect(list.map((h) => h.row)).toEqual([...Array(10).keys()].map((i) => 19989 + i));
    expect(hot.model.searchCapped).toBe(false);
    await act(async () => {
      list = await hot.model.search('swab', { limit: 100 });
    });
    expect(list).toHaveLength(100);
    expect(hot.model.searchCapped).toBe(true);
    await act(async () => {
      await hot.getPlugin('columnSorting').sort({ column: 0, sortOrder: 'desc' });
      await new Promise((r) => setTimeout(r, 5));
    });
    await act(async () => {
      list = await hot.model.search('SIM-001999');
    });
    expect(list.map((h) => h.row)).toEqual([...Array(10).keys()].map((i) => 1 + i)); // positions follow the server's order
  });
});
